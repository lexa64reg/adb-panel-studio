'use strict';
const fs = require('node:fs/promises');
const { createReadStream } = require('node:fs');
const { createHash } = require('node:crypto');
const path = require('node:path');
const { remotePath } = require('./parsers');
const { assertShellSuccess, quoteShell } = require('./adb');
const { pool } = require('./capabilities');

function safeName(name) {
  if (
    typeof name !== 'string' ||
    !name ||
    /[\0-\x1f<>:"/\\|?*]|[. ]$/.test(name) ||
    /^(con|nul|prn|aux|com[1-9]|lpt[1-9])(\.|$)/i.test(name)
  )
    throw new Error('Недопустимое имя файла.');
  return name;
}
function permittedDelete(target) {
  const clean = remotePath(target).replace(/\/$/, '');
  if (
    !/^\/(?:sdcard|storage\/emulated\/\d+|storage\/[A-Fa-f\d]{4}-[A-Fa-f\d]{4})\/.+/.test(clean) ||
    target.split('/').includes('..')
  )
    throw new Error('Удаление доступно только внутри пользовательского накопителя.');
  return clean;
}
function relativeName(base, file) {
  const prefix = base.replace(/\/$/, '') + '/';
  if (!file.startsWith(prefix)) throw new Error('Файл за пределами выбранной папки.');
  return file.slice(prefix.length).split('/').map(safeName).join('/');
}
async function hashLocal(filename) {
  const hash = createHash('sha256');
  for await (const data of createReadStream(filename)) hash.update(data);
  return hash.digest('hex');
}
async function hashRemote(client, serial, file) {
  const text = assertShellSuccess(await client.shell(serial, ['sha256sum', file], { timeoutMs: 180000 })).stdout;
  const digest = /^([\da-f]{64})\s/i.exec(text)?.[1];
  if (!digest) throw new Error('Устройство не поддерживает sha256sum.');
  return digest.toLowerCase();
}
async function localIndex(base) {
  const files = new Map();
  async function visit(root) {
    for (const e of await fs.readdir(root, { withFileTypes: true })) {
      if (e.isSymbolicLink()) throw new Error('Папка содержит символические ссылки. Выберите другую папку.');
      const file = path.join(root, safeName(e.name));
      if (e.isDirectory()) await visit(file);
      if (e.isFile()) files.set(path.relative(base, file).split(path.sep).join('/'), file);
    }
  }
  await visit(base);
  return files;
}
async function remoteList(client, serial, base) {
  const scan = await client.shell(serial, ['find', base, '-type', 'f', '-print0'], {
    timeoutMs: 90000,
    captureLimit: 16000000
  });
  if (scan.truncated) throw new Error('Слишком много файлов. Выберите подпапку.');
  return scan.stdout.split('\0').filter(Boolean);
}
async function compareFolders(client, serial, local, remote, signal) {
  const base = remotePath(remote);
  const links = await client.shell(serial, ['find', base, '-type', 'l', '-print0'], { timeoutMs: 90000 });
  if (links.stdout) throw new Error('В папке Android есть символические ссылки.');
  const a = await localIndex(local),
    b = new Map();
  for (const name of await remoteList(client, serial, base)) b.set(relativeName(base, name), name);
  const paths = [...new Set([...a.keys(), ...b.keys()])].sort();
  if (new Set(paths.map(s => s.toLowerCase())).size !== paths.length)
    throw new Error('Обнаружены совпадающие имена с разным регистром.');
  const rows = await pool(paths, 3, async name => {
    if (signal?.aborted) throw new Error('Сравнение отменено.');
    const pc = a.get(name),
      device = b.get(name);
    if (pc && device && (await hashLocal(pc)) === (await hashRemote(client, serial, device))) return;
    return {
      name,
      existsPC: !!pc,
      existsDevice: !!device,
      local: pc || path.join(local, ...name.split('/')),
      remote: device || path.posix.join(base, name)
    };
  });
  return rows.filter(Boolean);
}
function fileExtras(d) {
  const vscode = require('vscode');
  const { client, context, requireDevice, state, input, confirm, filesView, showText } = d;
  const pickFolder = async title =>
    (
      await vscode.window.showOpenDialog({ canSelectFiles: false, canSelectFolders: true, canSelectMany: false, title })
    )?.[0]?.fsPath;
  async function target(node) {
    const serial = await requireDevice();
    if (!serial) return;
    if (node?.serial && serial !== node.serial) throw new Error('Устройство изменилось.');
    const file = remotePath(node?.path || state.fileRoot);
    return { serial, file };
  }
  async function upload(node, paths) {
    const t = await target(node);
    if (!t || !paths.length) return;
    const dest = node && !node.directory ? path.posix.dirname(t.file) : t.file;
    for (const file of paths) {
      const info = await fs.lstat(file);
      if (!path.isAbsolute(file) || (!info.isFile() && !info.isDirectory()))
        throw new Error('Ожидаются локальные файлы и каталоги.');
    }
    if (
      !(await confirm(
        'Загрузить на ' +
          t.serial +
          ' в ' +
          dest +
          '?\n' +
          paths.join('\n') +
          '\nФайлы с совпадающими именами могут быть заменены.',
        'Загрузить'
      ))
    )
      return;
    await client.run(['push', ...paths, dest.replace(/\/$/, '') + '/'], { serial: t.serial, timeoutMs: 900000 });
    filesView.refresh();
  }
  const drop = {
    dropMimeTypes: ['text/uri-list'],
    dragMimeTypes: [],
    async handleDrop(node, data, token) {
      try {
        const list = await data.get('text/uri-list')?.asString();
        if (!list || token.isCancellationRequested) return;
        const paths = list
          .split(/\r?\n/)
          .filter(s => s && !s.startsWith('#'))
          .map(s => vscode.Uri.parse(s))
          .filter(u => u.scheme === 'file' && !u.authority)
          .map(u => u.fsPath);
        if (paths.length) await upload(node, paths);
      } catch (e) {
        vscode.window.showErrorMessage(e.message);
      }
    }
  };
  context.subscriptions.push(
    vscode.window.createTreeView('adbPanel.files', {
      treeDataProvider: filesView,
      dragAndDropController: drop,
      showCollapseAll: true
    })
  );
  async function fileTools(node) {
    const t = await target(node);
    if (!t) return;
    const { serial } = t;
    let file = t.file;
    if (!node?.path) {
      const name = await input('Путь Android к файлу или папке', file);
      if (!name) return;
      file = remotePath(name);
    }
    const dir =
      node?.directory ?? (await client.shell(serial, ['test', '-d', file], { allowFailure: true })).code === 0;
    const opts = [
      ['size', 'Размер'],
      ['rename', 'Переименовать'],
      ['copy', 'Копировать на Android'],
      ['delete', 'Удалить с устройства']
    ];
    if (!dir) opts.unshift(['preview', 'Предпросмотр'], ['hash', 'Сверить SHA-256 с файлом ПК']);
    const choice = await vscode.window.showQuickPick(
      opts.map(([id, label]) => ({ id, label })),
      { title: file }
    );
    if (!choice) return;
    const shell = async args => assertShellSuccess(await client.shell(serial, args, { timeoutMs: 300000 }));
    if (choice.id === 'size') return showText(file, (await shell(['du', '-sh', file])).text);
    if (choice.id === 'preview') {
      const ext = path.posix.extname(file).toLowerCase();
      if (['.png', '.jpg', '.jpeg', '.gif', '.webp', '.mp4', '.webm', '.mp3', '.wav', '.ogg'].includes(ext)) {
        const folder = path.join(context.globalStorageUri.fsPath, 'previews');
        await fs.mkdir(folder, { recursive: true });
        const dest = path.join(folder, 'preview-' + Date.now() + ext);
        await client.run(['pull', file, dest], { serial, timeoutMs: 300000 });
        const uri = vscode.Uri.file(dest);
        const listener = vscode.window.tabGroups.onDidChangeTabs(e => {
          if (e.closed.some(tab => tab.input?.uri?.fsPath === dest)) {
            listener.dispose();
            void fs.unlink(dest).catch(() => {});
          }
        });
        context.subscriptions.push(listener);
        return vscode.commands.executeCommand('vscode.open', uri, { preview: true });
      }
      const result = await shell(['head', '-c', '262144', file]);
      return showText(file + ' · первые 256 КиБ', result.stdout);
    }
    if (choice.id === 'hash') {
      const pc = (await vscode.window.showOpenDialog({ title: 'Файл для сравнения', canSelectMany: false }))?.[0];
      if (!pc) return;
      const a = await hashLocal(pc.fsPath),
        b = await hashRemote(client, serial, file);
      return showText('SHA-256 · ' + (a === b ? 'совпадает' : 'различается'), a + ' · ПК\n' + b + ' · Android');
    }
    if (choice.id === 'delete') {
      file = permittedDelete(file);
      if (
        !(await confirm(
          'Безвозвратно удалить ' + (dir ? 'каталог и его содержимое' : 'файл') + '?\n' + serial + '\n' + file,
          'Удалить'
        ))
      )
        return;
      if (
        dir &&
        (await input('Для удаления каталога введите его имя · ' + path.posix.basename(file))) !==
          path.posix.basename(file)
      )
        return;
      await shell(dir ? ['rm', '-r', '--', file] : ['rm', '--', file]);
    } else {
      const rename = choice.id === 'rename';
      const value = await input(
        rename ? 'Новое имя' : 'Полный путь назначения',
        rename ? path.posix.basename(file) : file + '.copy'
      );
      if (!value) return;
      const dest = rename ? path.posix.join(path.posix.dirname(file), safeName(value)) : remotePath(value);
      if (dest === file || (dir && dest.startsWith(file + '/'))) throw new Error('Неверный путь назначения.');
      const q = quoteShell(dest);
      assertShellSuccess(
        await client.rawShell(
          serial,
          'if [ -e ' +
            q +
            ' ] || [ -L ' +
            q +
            ' ]; then echo "Путь занят" >&2; exit 1; fi; ' +
            (rename ? 'mv ' : dir ? 'cp -R ' : 'cp ') +
            quoteShell(file) +
            ' ' +
            q,
          { timeoutMs: 600000 }
        )
      );
    }
    filesView.refresh();
  }
  async function fileSearch(node) {
    const t = await target(node);
    if (!t) return;
    const term = await input('Фрагмент имени в ' + t.file);
    if (!term) return;
    const result = (await remoteList(client, t.serial, t.file)).filter(f =>
      f.toLowerCase().includes(term.toLowerCase())
    );
    if (!result.length) return vscode.window.showInformationMessage('Нет совпадений.');
    const choice = await vscode.window.showQuickPick(result, { title: 'Найдено ' + result.length });
    if (choice) return fileTools({ serial: t.serial, path: choice, directory: false });
  }
  async function fileSync(node) {
    const t = await target(node);
    if (!t) return;
    const local = await pickFolder('Выберите папку ПК для сравнения с ' + t.file);
    if (!local) return;
    const rows = await vscode.window.withProgress(
      { location: vscode.ProgressLocation.Notification, cancellable: true, title: 'Сравнение SHA-256' },
      async (_, token) => {
        const ctrl = new AbortController();
        const reg = token.onCancellationRequested(() => ctrl.abort());
        try {
          return await compareFolders(client, t.serial, local, t.file, ctrl.signal);
        } finally {
          reg.dispose();
        }
      }
    );
    if (!rows.length) return vscode.window.showInformationMessage('Файлы в папках совпадают.');
    const mode = await vscode.window.showQuickPick(['Только отчёт', 'ПК → Android', 'Android → ПК'], {
      title: 'Различий · ' + rows.length + ' · удалений нет'
    });
    if (!mode) return;
    const desc = r => (!r.existsDevice ? 'только на ПК' : !r.existsPC ? 'только на Android' : 'замена');
    if (mode === 'Только отчёт') return showText('Сравнение папок', rows.map(r => desc(r) + ' · ' + r.name).join('\n'));
    const push = mode.startsWith('ПК');
    const chosen = await vscode.window.showQuickPick(
      rows.filter(r => (push ? r.existsPC : r.existsDevice)).map(r => ({ label: r.name, description: desc(r), r })),
      { title: mode + ' · выберите файлы', canPickMany: true }
    );
    if (
      !chosen?.length ||
      !(await confirm(
        mode +
          ' · ' +
          t.serial +
          '\n' +
          local +
          '\n' +
          t.file +
          '\nФайлов ' +
          chosen.length +
          ', замен ' +
          chosen.filter(c => c.description === 'замена').length,
        'Синхронизировать'
      ))
    )
      return;
    for (const { r } of chosen) {
      if (push) await client.shell(t.serial, ['mkdir', '-p', path.posix.dirname(r.remote)]);
      else await fs.mkdir(path.dirname(r.local), { recursive: true });
      await client.run(push ? ['push', r.local, r.remote] : ['pull', r.remote, r.local], {
        serial: t.serial,
        timeoutMs: 600000
      });
      if ((await hashLocal(r.local)) !== (await hashRemote(client, t.serial, r.remote)))
        throw new Error('Контрольная сумма различается · ' + r.name);
    }
    filesView.refresh();
    vscode.window.showInformationMessage('Файлы переданы и проверены · ' + chosen.length);
  }
  return {
    fileSearch,
    fileTools,
    fileSync,
    fileUploadFolder: async node => {
      const folder = await pickFolder('Папка для загрузки');
      if (folder) await upload(node, [folder]);
    }
  };
}
module.exports = { fileExtras, safeName, permittedDelete, relativeName, compareFolders, hashLocal };
