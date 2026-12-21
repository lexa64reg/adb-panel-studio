'use strict';
const vscode = require('vscode');
const fs = require('node:fs/promises');
const path = require('node:path');
const { entries } = require('./catalog');
const { assertShellSuccess } = require('./adb');
const { inspect, support } = require('./capabilities');
const { remoteTools } = require('./remote-ui');
const { observerTools } = require('./observe');
const { profileTools } = require('./profiles-ui');
const { homeArgs, checked } = require('./profiles');
const { fileExtras, safeName } = require('./files-plus');

function studioTools(d) {
  const {
    client,
    service,
    state,
    androidUser,
    requireDevice,
    showText,
    confirm,
    refreshDevices,
    loadApps,
    catalogView
  } = d;
  const pick = vscode.window.showQuickPick.bind(vscode.window);
  async function pickApp(serial, initial) {
    const user = await androidUser(serial);
    const apps = await service.apps(serial, user);
    if (initial?.package) {
      const found = apps.find(
        x => initial.serial === serial && initial.userId === user && x.package === initial.package
      );
      if (!found) throw new Error('Обновите список приложений.');
      return found;
    }
    return (
      await pick(
        apps.map(app => ({ label: app.package, description: app.system ? 'системное' : '', app })),
        { title: 'Пакет · ' + serial + ' · пользователь ' + user }
      )
    )?.app;
  }
  async function capabilities() {
    const serial = await requireDevice();
    if (!serial) return;
    const caps = await vscode.window.withProgress(
      {
        location: vscode.ProgressLocation.Notification,
        title: 'Проверяем команды чтения · ' + serial,
        cancellable: true
      },
      async (_, token) => {
        const ctrl = new AbortController(),
          reg = token.onCancellationRequested(() => ctrl.abort());
        try {
          return await inspect(client, serial, ctrl.signal);
        } finally {
          reg.dispose();
        }
      }
    );
    if (serial !== state.serial) return;
    state.caps = caps;
    catalogView.refresh();
    const rows = entries.map(e => [support(e, caps) || 'не проверялось', e.category, e.title].join('\t')).sort();
    return showText(
      'Возможности · ' + serial,
      [
        [caps.model, 'Android API ' + (caps.api || '—'), 'UID ' + (caps.uid || '—')].filter(Boolean).join(' · '),
        'Запускались только запросы чтения. Наличие службы не гарантирует права на её изменение.',
        rows.join('\n'),
        caps.features || ''
      ].join('\n\n')
    );
  }
  async function connectionReport() {
    await refreshDevices();
    const lines = ['ADB · ' + client.executable];
    for (const args of [['version'], ['server-status'], ['mdns', 'check'], ['devices', '-l']]) {
      try {
        lines.push((await client.run(args, { allowFailure: true, timeoutMs: 7000 })).text);
      } catch (e) {
        lines.push(e.message);
      }
    }
    if (!state.devices.length)
      lines.push(
        'Нет устройств. Проверьте кабель передачи данных, режим USB, драйвер и отладку. Для беспроводного подключения проверьте IP и порт.'
      );
    for (const x of state.devices)
      lines.push(
        x.serial +
          ' · ' +
          ({
            unauthorized: 'Подтвердите доверие к компьютеру на экране Android.',
            offline: 'Переподключите транспорт и разблокируйте устройство.',
            device: 'ADB готов.'
          }[x.state] || x.state)
      );
    return showText('Проверка подключения', lines.join('\n\n'));
  }
  async function apkExport(initial) {
    const serial = await requireDevice();
    if (!serial) return;
    const app = await pickApp(serial, initial);
    if (!app) return;
    const args = ['pm', 'path', '--user', String(app.userId), app.package];
    const files = checked(await client.shell(serial, args))
      .split(/\r?\n/)
      .filter(s => s.startsWith('package:/') && s.endsWith('.apk'))
      .map(s => s.slice(8));
    if (!files.length) throw new Error('Не удалось получить пути APK.');
    const folder = (
      await vscode.window.showOpenDialog({
        canSelectFolders: true,
        canSelectFiles: false,
        canSelectMany: false,
        title: 'Сохранить APK и его части'
      })
    )?.[0];
    if (!folder) return;
    const out = path.join(folder.fsPath, safeName(app.package) + '-' + Date.now());
    await fs.mkdir(out);
    for (const [i, name] of files.entries()) {
      await client.run(
        ['pull', name, path.join(out, String(i).padStart(3, '0') + '-' + safeName(path.posix.basename(name)))],
        { serial, timeoutMs: 300000 }
      );
    }
    vscode.window.showInformationMessage('Сохранено APK · ' + files.length + ' · ' + out);
  }
  async function packagesBulk() {
    const serial = await requireDevice();
    if (!serial) return;
    const user = await androidUser(serial);
    const op = await pick(['Включить', 'Отключить'], { title: 'Действие над приложениями' });
    if (!op) return;
    const enable = op === 'Включить';
    const rows = (await service.apps(serial, user))
      .filter(a => a.disabled === enable)
      .map(a => ({ label: a.package, description: a.system ? 'системное' : '' }));
    const selection = await pick(rows, { canPickMany: true, title: op + ' · пользователь ' + user });
    if (!selection?.length) return;
    if (
      !(await confirm(
        op +
          ' · ' +
          serial +
          ' · профиль ' +
          user +
          '\n' +
          selection.map(r => r.label).join('\n') +
          (enable ? '' : '\nОтключение системных компонентов может нарушить работу интерфейса.'),
        op
      ))
    )
      return;
    const results = [];
    for (const a of selection) {
      try {
        results.push(
          checked(
            await client.shell(serial, ['pm', enable ? 'enable' : 'disable-user', '--user', String(user), a.label])
          )
        );
      } catch (e) {
        results.push(a.label + ' · ' + e.message);
      }
    }
    if (serial === state.serial) await loadApps();
    return showText('Пакеты · ' + serial, results.join('\n'));
  }
  async function appPermission(initial) {
    const serial = await requireDevice();
    if (!serial) return;
    const app = await pickApp(serial, initial);
    if (!app) return;
    const info = checked(await client.shell(serial, ['dumpsys', 'package', app.package]));
    const lines = info.split(/\r?\n/).filter(s => s.includes('permission.'));
    const op = await pick(
      [
        { label: 'Объявленные разрешения и состояние', id: 'list' },
        { label: 'AppOps', id: 'ops' },
        { label: 'Выдать разрешение', id: 'grant' },
        { label: 'Отозвать разрешение', id: 'revoke' }
      ],
      { title: app.package + ' · профиль ' + app.userId }
    );
    if (!op) return;
    if (op.id === 'list') return showText(app.package, info);
    const user = ['--user', String(app.userId), app.package];
    if (op.id === 'ops')
      return showText(app.package, checked(await client.shell(serial, ['cmd', 'appops', 'get', ...user])));
    const perms = [...new Set(lines.flatMap(l => l.match(/[\w.]+\.permission\.[\w.]+/g) || []))].sort();
    if (!perms.length) throw new Error('Список разрешений недоступен.');
    const perm = await pick(perms, { title: 'Android проверит возможность изменения выбранного разрешения.' });
    if (!perm) return;
    if (!(await confirm([op.label, serial, app.package, 'Пользователь ' + app.userId, perm].join('\n'), 'Применить')))
      return;
    assertShellSuccess(await client.shell(serial, ['pm', op.id, ...user, perm]));
    return showText(
      'Запрос обработан · ' + app.package,
      checked(await client.shell(serial, ['dumpsys', 'package', app.package]))
        .split('\n')
        .filter(l => l.includes(perm))
        .join('\n')
    );
  }
  async function homePicker() {
    const serial = await requireDevice();
    if (!serial) return;
    const user = await androidUser(serial);
    const current = checked(await client.shell(serial, homeArgs(user)));
    const choices = checked(await client.shell(serial, homeArgs(user, true)))
      .split(/\r?\n/)
      .filter(s => /^[\w.]+\/[\w.$]+$/.test(s));
    if (!choices.length) throw new Error('Нет доступных HOME-активностей.');
    const selected = await pick(choices, { title: 'Домашнее приложение · пользователь ' + user, placeHolder: current });
    if (!selected || !(await confirm(serial + ' · профиль ' + user + '\n' + current + ' → ' + selected, 'Назначить')))
      return;
    checked(await client.shell(serial, ['cmd', 'package', 'set-home-activity', '--user', String(user), selected]));
    const actual = checked(await client.shell(serial, homeArgs(user)));
    if (!actual.split(/\r?\n/).some(l => l.startsWith(selected.split('/')[0] + '/')))
      throw new Error('Изменение не подтверждено. Текущий HOME · ' + actual);
    vscode.window.showInformationMessage('Домашнее приложение · ' + actual);
  }
  return {
    ...remoteTools(d),
    ...require('./monkey').monkeyTools({ ...d, pickApp }),
    ...observerTools({ ...d, pickApp }),
    ...profileTools(d),
    ...fileExtras(d),
    capabilities,
    connectionReport,
    apkExport,
    appPermission,
    packagesBulk,
    homePicker
  };
}
module.exports = { studioTools };
