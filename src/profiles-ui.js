'use strict';
const vscode = require('vscode');
const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { pool } = require('./capabilities');
const {
  fields,
  titles,
  safeRead,
  checked,
  snapshot,
  appVersions,
  profileSteps,
  label,
  validateStep,
  plan,
  runSteps
} = require('./profiles');
const { entries } = require('./catalog');
const pretty = value => JSON.stringify(value, null, 2) + '\n';
const json = { JSON: ['json'] };
const fixed = items =>
  items.map(s => ({ label: s.title, description: s.category, detail: s.args.join(' '), id: s.id }));
const chooseRead = () =>
  vscode.window.showQuickPick(fixed(entries.filter(safeRead)), {
    title: 'Команда чтения для активного профиля Android',
    matchOnDetail: true,
    matchOnDescription: true
  });
async function openJson(title, defaultUri) {
  const file = (await vscode.window.showOpenDialog({ title, filters: json, canSelectMany: false, defaultUri }))?.[0];
  if (!file) return;
  if ((await fs.stat(file.fsPath)).size > 16 * 1024 * 1024) throw new Error('Размер JSON превышает 16 МБ.');
  return { file, data: JSON.parse((await fs.readFile(file.fsPath, 'utf8')).replace(/^\ufeff/, '')) };
}
function profileTools(d) {
  const { client, context, requireDevice, state, input, confirm, defaultFile, showText, refreshDevices, devicesView } =
    d;
  const dir = path.join(context.globalStorageUri.fsPath, 'profiles');
  const lock = new Set();
  const select = async () => {
    await refreshDevices(true);
    const ready = state.devices.filter(x => x.state === 'device');
    if (!ready.length) throw new Error('Нет готовых устройств. Откройте проверку подключения.');
    const names = state.names;
    const groups = [...new Set(ready.map(x => names[x.serial]?.group).filter(Boolean))];
    const rows = [
      ...groups.map(group => ({ label: '$(layers) ' + group, description: 'Вся группа', group })),
      ...ready.map(x => ({
        label: names[x.serial]?.name || x.model || x.serial,
        description: x.serial,
        detail: names[x.serial]?.group,
        serial: x.serial
      }))
    ];
    const chosen = await vscode.window.showQuickPick(rows, {
      title: 'Выберите устройства или группы',
      canPickMany: true,
      matchOnDescription: true,
      matchOnDetail: true
    });
    return ready
      .filter(x =>
        chosen?.some(item => item.serial === x.serial || (item.group && item.group === names[x.serial]?.group))
      )
      .map(x => x.serial);
  };
  async function names() {
    const serial = await requireDevice();
    if (!serial) return;
    const prev = state.names[serial] || {};
    const record = {};
    for (const [k, text] of [
      ['name', 'Имя устройства'],
      ['group', 'Группа'],
      ['note', 'Заметка']
    ]) {
      const v = await input(text + ' · ' + serial, prev[k] || '');
      if (v === undefined) return;
      record[k] = v.trim();
    }
    state.names = { ...state.names, [serial]: record };
    await context.globalState.update('studioNames', state.names);
    devicesView.refresh();
  }
  async function backup(serial, user, signal) {
    await fs.mkdir(dir, { recursive: true });
    const result = await snapshot(d, serial, user, signal);
    const file = path.join(dir, Date.now() + '-' + crypto.randomBytes(5).toString('hex') + '.json');
    await fs.writeFile(file, pretty(result), { flag: 'wx', mode: 0o600 });
    return file;
  }
  async function save() {
    const serial = await requireDevice();
    if (!serial) return;
    const user = await d.androidUser(serial);
    const dest = await vscode.window.showSaveDialog({
      title: 'Профиль содержит приложения, адреса и идентификатор устройства',
      defaultUri: defaultFile('device-' + Date.now() + '.json'),
      filters: json
    });
    if (!dest) return;
    const data = await vscode.window.withProgress(
      { location: vscode.ProgressLocation.Notification, title: 'Снимок настроек · ' + serial },
      () => snapshot(d, serial, user)
    );
    await fs.writeFile(dest.fsPath, pretty(data), { mode: 0o600 });
    vscode.window.showInformationMessage(
      'Профиль сохранён · ' + dest.fsPath + (data.errors.length ? ' · недоступно полей ' + data.errors.length : '')
    );
  }
  async function compareProfiles() {
    const a = await openJson('Исходный профиль');
    if (!a) return;
    const b = await openJson('Второй профиль');
    if (!b) return;
    for (const x of [a, b]) profileSteps(x.data);
    await vscode.commands.executeCommand('vscode.diff', a.file, b.file, 'Сравнение профилей Android');
  }
  async function compareApps() {
    const serials = await select();
    if (!serials?.length) return;
    if (serials.length < 2) throw new Error('Отметьте минимум два устройства.');
    const results = await pool(serials, 2, async s => appVersions(client, s, await d.service.currentUser(s)));
    const packages = [...new Set(results.flatMap(Object.keys))].sort();
    const rows = packages
      .map(p => [p, ...results.map(r => r[p] || '—')])
      .filter(([, ...values]) => new Set(values).size > 1);
    await showText(
      'Различия приложений · versionCode',
      [['Пакет', ...serials], ...rows].map(r => r.join('\t')).join('\n') +
        (rows.length ? '' : '\nРазличий по доступным данным нет.')
    );
  }
  async function buildPlan() {
    const steps = [];
    while (steps.length < 80) {
      const picks = [
        { label: '$(save) Сохранить JSON', id: 'finish' },
        { label: '$(discard) Убрать последний шаг', id: 'undo' },
        ...Object.entries(titles).map(([id, label]) => ({ id, label }))
      ];
      if (!steps.length) picks.splice(0, 2);
      const next = await vscode.window.showQuickPick(picks, {
        title: 'Конструктор · шаг ' + (steps.length + 1),
        placeHolder: steps.slice(-3).map(label).join(' → ') || 'Добавьте проверку или снимок'
      });
      if (!next) return;
      if (next.id === 'finish') break;
      if (next.id === 'undo') {
        steps.pop();
        continue;
      }
      const s = { type: next.id };
      const read = async (k, title, def = '') => {
        s[k] = await input(title, def);
        return s[k] !== undefined;
      };
      if (s.type === 'setting') {
        const option = await vscode.window.showQuickPick(
          Object.entries(fields).map(([key, [, , label]]) => ({ label, description: key, key }))
        );
        if (!option) continue;
        s.key = option.key;
        if (!(await read('value', 'Значение ' + s.key + ' или null для сброса'))) continue;
      } else if (s.type === 'read') {
        const pick = await chooseRead();
        if (!pick) continue;
        s.id = pick.id;
      } else if (s.type === 'display') {
        if (!(await read('size', 'Ширинаxвысота, reset или пусто')) || !(await read('density', 'DPI, reset или пусто')))
          continue;
      } else if (['locale', 'zone', 'pause', 'home'].includes(s.type)) {
        if (
          !(await read(
            'value',
            titles[s.type],
            { locale: 'ru-RU', zone: 'Europe/Moscow', pause: '3', home: 'com.example.app/.HomeActivity' }[s.type]
          ))
        )
          continue;
        if (s.type === 'pause') s.value = Number(s.value);
      } else if (['permission', 'launch'].includes(s.type)) {
        if (!(await read('package', 'Идентификатор приложения'))) continue;
        if (s.type === 'permission' && !(await read('value', 'Разрешение', 'android.permission.CAMERA'))) continue;
      }
      try {
        steps.push(validateStep(s));
      } catch (e) {
        vscode.window.showWarningMessage(e.message);
      }
    }
    const file = await vscode.window.showSaveDialog({ defaultUri: defaultFile('android-plan.json'), filters: json });
    if (file) {
      await fs.writeFile(file.fsPath, pretty({ format: 'adb-device-plan/1', steps }));
      await vscode.window.showTextDocument(file);
    }
  }
  async function execute(steps, serials) {
    if (!serials?.length || !steps?.length) return;
    const safe = steps.map(validateStep);
    if (serials.some(s => lock.has(s))) throw new Error('На выбранном устройстве уже выполняется сценарий.');
    const options = {};
    if (safe.some(s => s.type === 'install')) {
      const files = await vscode.window.showOpenDialog({
        canSelectMany: true,
        filters: { APK: ['apk'] },
        title: 'Отдельные APK. Для частей одного приложения используйте установку Split APK.'
      });
      if (!files?.length) return;
      options.apks = files.map(f => f.fsPath);
    }
    if (safe.some(s => s.type === 'wifi')) {
      const ssid = await input('SSID для выбранных устройств');
      if (!ssid) return;
      const type = await vscode.window.showQuickPick(['wpa2', 'wpa3', 'open', 'owe'], { title: 'Защита Wi-Fi' });
      if (!type) return;
      const password = type.startsWith('wpa')
        ? await vscode.window.showInputBox({
            password: true,
            title: 'Пароль Wi-Fi только для текущего запуска',
            ignoreFocusOut: true
          })
        : '';
      if (password === undefined) return;
      options.wifi = { ssid, type, password };
    }
    const list = safe.map((s, i) => i + 1 + '. ' + label(s)).join('\n');
    const changes = safe.some(s => !['backup', 'check', 'read', 'wait', 'pause'].includes(s.type));
    const details = [
      serials.join('\n'),
      list,
      ...(options.apks || []),
      options.wifi ? 'Wi-Fi · ' + options.wifi.ssid : '',
      changes
        ? 'Действия относятся к активному профилю Android. Изменения могут сохраниться и прервать ADB. При ошибке предыдущие шаги не отменяются.'
        : ''
    ]
      .filter(Boolean)
      .join('\n\n');
    if (!(await confirm(details, 'Выполнить'))) return;
    if (serials.some(s => lock.has(s))) throw new Error('Устройство занято.');
    serials.forEach(s => lock.add(s));
    try {
      const results = await vscode.window.withProgress(
        { location: vscode.ProgressLocation.Notification, title: 'ADB Device Studio', cancellable: true },
        async (progress, token) => {
          const ctrl = new AbortController();
          const reg = token.onCancellationRequested(() => ctrl.abort());
          try {
            return await pool(serials, 3, s =>
              runSteps(d, s, safe, {
                ...options,
                signal: ctrl.signal,
                backup,
                progress: message => progress.report({ message })
              })
            );
          } finally {
            reg.dispose();
          }
        }
      );
      const report = pretty({ created: new Date().toISOString(), results });
      await showText(
        'Отчёт · успешно ' + results.filter(r => r.status === 'ok').length + ' из ' + results.length,
        report
      );
      const file = await vscode.window.showSaveDialog({
        title: 'Сохранить отчёт или отменить для просмотра без файла',
        defaultUri: defaultFile('adb-report-' + Date.now() + '.json'),
        filters: json
      });
      if (file) await fs.writeFile(file.fsPath, report, { mode: 0o600 });
      return results;
    } finally {
      serials.forEach(s => lock.delete(s));
      await refreshDevices();
    }
  }
  async function apply(many) {
    const p = await openJson('Выберите профиль Android');
    if (!p) return;
    const steps = profileSteps(p.data);
    const picked = await vscode.window.showQuickPick(
      steps.map(s => ({ label: label(s), step: s })),
      {
        title: 'Выберите настройки из ' + p.data.serial,
        canPickMany: true,
        placeHolder: 'Применятся только отмеченные параметры. Сначала сохранится текущий профиль.'
      }
    );
    if (!picked?.length) return;
    const serials = many ? await select() : [await requireDevice()].filter(Boolean);
    return execute([{ type: 'backup' }, ...picked.map(x => x.step)], serials);
  }
  async function batchCommand() {
    const choices = entries.filter(e => e.kind === 'shell' && (!e.risk || e.risk === 'input') && !e.custom);
    const pick = await vscode.window.showQuickPick(fixed(choices), {
      title: 'Запрос или действие ввода для группы',
      matchOnDescription: true,
      matchOnDetail: true
    });
    if (!pick) return;
    const entry = choices.find(e => e.id === pick.id);
    const args = await d.entryArguments(entry, 'SERIAL');
    if (!args) return;
    const serials = await select();
    if (!serials.length) return;
    if (
      !(await confirm(
        [entry.title, args.join(' '), 'Активный профиль каждого устройства', ...serials].join('\n'),
        'Выполнить'
      ))
    )
      return;
    const rows = await pool(serials, 3, async serial => {
      try {
        const user = entry.args.includes('{user}') ? await d.service.currentUser(serial) : null;
        const vector = args.map((a, i) => (entry.args[i] === '{user}' ? String(user) : a));
        const r = await client.shell(serial, vector, { allowFailure: true, captureLimit: 1024 * 1024 });
        const output = checked(r);
        return { serial, status: 'ok', output, truncated: r.truncated };
      } catch (e) {
        return { serial, status: 'error', error: e.message };
      }
    });
    await showText('Команда группы · ' + entry.title, pretty(rows));
  }
  return {
    snapshot: save,
    compareProfiles,
    applyProfile: () => apply(false),
    batchProfile: () => apply(true),
    deviceNames: names,
    compareApps,
    buildPlan,
    editPlan: async () => {
      const p = await openJson('Редактировать сценарий');
      if (p) await vscode.window.showTextDocument(p.file);
    },
    runPlan: async () => {
      const p = await openJson('Выберите сценарий');
      if (p) return execute(plan(p.data), await select());
    },
    batchCommand,
    batchApk: async () => execute([{ type: 'install' }], await select())
  };
}
module.exports = { profileTools };
