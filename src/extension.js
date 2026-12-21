'use strict';
const vscode = require('vscode');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { AdbClient, CancelledError, parseEndpoint, resolveAdb, renderCommand, quoteShell, assertShellSuccess } = require('./adb');
const { parseDevices, normalizeSnapshot, validateSize, validateDensity, remotePath, toCsv } = require('./parsers');
const { PanelService } = require('./panel');
const { SnapshotStore } = require('./store');
const { ResolutionSession, STAGES } = require('./resolution');
const { NetworkService } = require('./network');
const { networkHandlers } = require('./network-ui');
const { LocaleService, localeList } = require('./locale');
const { StudioView } = require('./views');
const { studioTools } = require('./studio');
const { support, inspect } = require('./capabilities');
const { localeHandlers } = require('./locale-ui');
const { accessNotice, accessFor, syntaxFor, catalogIssue, timeZone, verificationFor, readValue, describeValue } = require('./catalog-support');
const { entries, docs, validateCustomFile, interpolateArgs } = require('./catalog');
const { DevicesView, ActionsView, ResolutionView, NetworkView, AppsView, CatalogView, FilesView } = require('./views');
let live;

async function activate(context) {
  const output = vscode.window.createOutputChannel('ADB Device Studio');
  const log = line => output.appendLine(line);
  const configuration = () => vscode.workspace.getConfiguration('adbPanel');
  const defaultFile = name => vscode.Uri.file(path.join(os.homedir(), 'Downloads', name));
  const parseJson = text => JSON.parse(text.replace(/^\ufeff/, ''));
  const client = new AdbClient({ executable: resolveAdb(configuration().get('adbPath', 'adb')), timeoutMs: configuration().get('timeoutSeconds', 30) * 1000, onCommand: line => log('> ' + line) });
  const store = new SnapshotStore(context.globalStorageUri.fsPath);
  const service = new PanelService(client, store);
  const locales = new LocaleService(client, vscode.Uri.joinPath(context.extensionUri, 'assets', 'locale-helper.dex').fsPath);
  const network = new NetworkService(client, {
    helperPath: vscode.Uri.joinPath(context.extensionUri, 'assets', 'ethernet-helper.dex').fsPath,
    snapshotDirectory: path.join(context.globalStorageUri.fsPath, 'ethernet-snapshots')
  });
  const state = {
    names: context.globalState.get('studioNames',{}), caps: undefined,
    devices: [], serial: context.globalState.get('serial', ''), apps: [], appsLoaded: false,
    userId: null, preferredUser: null, appFilter: { text: '', kind: 'all' }, fileRoot: context.globalState.get('fileRoot', '/sdcard'),
    catalog: [...entries], favorites: context.globalState.get('favorites', []), revision: 0,
    shutdown: [], displayControllers: new Set(), displayTasks: new Set(), logcat: null, lastDeviceError: '', resolution: null, resolutionAbort: null
  };
  const devicesView = new DevicesView(state), actionsView = new ActionsView(), appsView = new AppsView(state), catalogView = new CatalogView(state);
  const recent = require('./recent').recentTools({ context, state, devicesView, connect, setSerial, confirm });
  const resolutionView = new ResolutionView(state);
  const networkView = new NetworkView();
  const filesView = new FilesView(state, service, error => log('Файлы: ' + error.message));
  const status = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 45);
  status.command = 'adbPanel.selectDevice';
  const appsTree = vscode.window.createTreeView('adbPanel.apps', { treeDataProvider: appsView, showCollapseAll: false });
  const catalogTree = vscode.window.createTreeView('adbPanel.catalog', { treeDataProvider: catalogView, showCollapseAll: true });
  catalogTree.message = accessNotice;
  context.subscriptions.push(catalogTree);
  const studioView = new StudioView();
  context.subscriptions.push(studioView);
  for (const [id, provider] of [['adbPanel.devices', devicesView], ['adbPanel.resolution', resolutionView], ['adbPanel.network', networkView], ['adbPanel.actions', actionsView], ['adbPanel.studio', studioView]]) {
    context.subscriptions.push(vscode.window.registerTreeDataProvider(id, provider));
  }
  context.subscriptions.push(output, status, appsTree, devicesView, actionsView, resolutionView, networkView, appsView, filesView, catalogView);

  function updateStatus() {
    const selected = state.devices.find(d => d.serial === state.serial && d.state === 'device');
    status.text = selected ? '$(plug) ADB: ' + (selected.model || selected.serial) : '$(debug-disconnect) ADB: подключить';
    status.tooltip = selected ? `${selected.serial}\nНажмите для выбора устройства` : 'Устройство не выбрано или не готово. Нажмите для подключения.';
    status.show();
    appsTree.message = state.appsLoaded ? `${state.serial} · Android user ${state.userId} · ${state.apps.length} пакетов` : undefined;
  }
  let detection;
  function autoDetect() {
    const serial=state.serial;
    if (!configuration().get('autoDetect',true) || !state.devices.some(d=>d.serial===serial&&d.state==='device')) return;
    if (state.caps?.serial===serial || detection?.serial===serial) return;
    detection?.ctrl.abort();
    const job={serial,ctrl:new AbortController()};
    detection=job;
    inspect(client,serial,job.ctrl.signal).then(result=>{
      if (job===detection && state.serial===serial && !state.caps) {
        state.caps=result; catalogView.refresh();
      }
    }).catch(()=>{}).finally(()=>{if(job===detection)detection=undefined;});
  }
  const stopDetection=()=>{detection?.ctrl.abort();detection=undefined;};
  context.subscriptions.push({dispose:stopDetection});
  async function setSerial(serial) {
    if (state.serial !== serial) {
      state.caps = undefined; catalogView.refresh();
      state.serial = serial; state.apps = []; state.appsLoaded = false; state.userId = null; state.preferredUser = null; state.revision++;
      await context.globalState.update('serial', serial); appsView.refresh(); filesView.refresh();
    }
    devicesView.refresh(); updateStatus(); autoDetect();
  }
  let refreshing;
  async function refreshDevices(showError = false) {
    if (refreshing) return refreshing;
    refreshing = (async () => {
      try {
        const result = await client.run(['devices', '-l'], { quiet: !showError });
        const previousReady = state.devices.some(d => d.serial === state.serial && d.state === 'device');
        const online = new Set(state.devices.filter(d => d.state === 'device').map(d => d.serial));
        state.devices = parseDevices(result.stdout);
        state.lastDeviceError = '';
        const ready = state.devices.filter(d => d.state === 'device');
        for (const device of ready) if (!online.has(device.serial)) await recent.track(device);
        if (!state.serial && ready.length === 1) await setSerial(ready[0].serial);
        const nowReady = state.devices.some(d => d.serial === state.serial && d.state === 'device');
        if (nowReady) autoDetect(); else stopDetection();
        if (!nowReady && state.caps) { state.caps = undefined; catalogView.refresh(); }
        if (previousReady !== nowReady) { filesView.refresh(); if (!nowReady) { state.apps = []; state.appsLoaded = false; state.revision++; appsView.refresh(); } }
        devicesView.refresh(); updateStatus();
        return state.devices;
      } catch (error) {
        stopDetection(); state.caps=undefined; catalogView.refresh();
        if (state.lastDeviceError !== error.message) log('Подключение: ' + error.message);
        state.lastDeviceError = error.message; state.devices = []; devicesView.refresh(); filesView.refresh(); updateStatus();
        if (showError) throw error;
        return [];
      } finally { refreshing = undefined; }
    })();
    return refreshing;
  }
  async function chooseDevice(device) {
    await refreshDevices(true);
    if (device?.serial) {
      const found = state.devices.find(d => d.serial === device.serial);
      if (found?.state === 'device') { await setSerial(found.serial); await recent.track(found); return found.serial; }
      const message = found?.state === 'unauthorized' ? 'Подтвердите RSA-разрешение отладки на экране Android-устройства.' : 'Устройство не готово. Проверьте кабель, сетевой порт и состояние отладки.';
      await vscode.window.showInformationMessage(message); return undefined;
    }
    const choices = state.devices.map(d => ({ label: (d.serial === state.serial ? '$(check) ' : '') + (d.model || d.serial), description: d.state + (d.model ? ' · ' + d.serial : ''), device: d }));
    if (state.recent.length) choices.push({ label: '$(history) Недавние подключения', action: 'adbPanel.recentConnections' });
    choices.push({ label: '$(plug) Подключить по IP', action: 'adbPanel.connect' }, { label: '$(key) Сопряжение по коду', action: 'adbPanel.pair' }, { label: '$(question) Помощь с подключением', action: 'adbPanel.connectionHelp' });
    const choice = await vscode.window.showQuickPick(choices, { title: 'ADB: устройство', placeHolder: 'USB и сеть — отдельные подключения одного устройства' });
    if (choice?.action) { await vscode.commands.executeCommand(choice.action); return undefined; }
    if (choice?.device) return chooseDevice(choice.device);
    return undefined;
  }
  async function requireDevice() {
    await refreshDevices(true);
    if (state.devices.some(d => d.serial === state.serial && d.state === 'device')) return state.serial;
    return chooseDevice();
  }
  async function androidUser(serial) { return state.preferredUser ?? await service.currentUser(serial); }
  async function showText(title, text, language = 'plaintext') {
    const document = await vscode.workspace.openTextDocument({ language, content: title + '\n' + '='.repeat(Math.min(title.length, 80)) + '\n\n' + text });
    await vscode.window.showTextDocument(document, { preview: true });
    return document;
  }
  function showResult(result) { output.show(true); log(result.text || '(команда выполнена без вывода)'); if (result.truncated) log('[Начало вывода обрезано: превышен лимит.]'); }
  async function confirm(message, verb = 'Выполнить') { return await vscode.window.showWarningMessage(message, { modal: true }, verb) === verb; }
  const input = (title, value = '', validateInput) => vscode.window.showInputBox({ title, value, ignoreFocusOut: true, validateInput });
  const validator = fn => value => { try { fn(value); return undefined; } catch (error) { return error.message; } };

  async function connect(saved) {
    const address = saved || await input('IP и порт подключения устройства', state.recent[0]?.address || '', validator(v => parseEndpoint(v, 5555)));
    if (address === undefined) return;
    const endpoint = parseEndpoint(address, 5555);
    const result = await client.run(['connect', endpoint]);
    showResult(result);
    let device;
    for (let i = 0; i < 4; i++) {
      if (i) await new Promise(resolve => setTimeout(resolve, 350));
      await refreshDevices(true);
      device = state.devices.find(d => d.serial === endpoint && d.state === 'device');
      if (device) break;
    }
    if (!device) throw new Error(result.text + '\nПроверьте, включена ли TCP-отладка и указан ли порт подключения.');
    await recent.track(device); await setSerial(endpoint);
    vscode.window.showInformationMessage('ADB: подключено ' + endpoint);
    return endpoint;
  }
  async function pair() {
    const address = await input('IP:порт СОПРЯЖЕНИЯ из окна с кодом', '', validator(v => parseEndpoint(v)));
    if (address === undefined) return;
    const code = await vscode.window.showInputBox({ title: 'Код сопряжения с экрана устройстве', password: true, ignoreFocusOut: true, validateInput: v => /^\d{6}$/.test(v) ? undefined : 'Обычно используется шестизначный код.' });
    if (code === undefined) return;
    const result = await client.run(['pair', parseEndpoint(address)], { input: code, timeoutMs: 60000 });
    showResult(result);
    if (!/successfully paired/i.test(result.text)) throw new Error(result.text || 'Сопряжение не подтверждено ADB.');
    if (await vscode.window.showInformationMessage('Сопряжение выполнено. Для соединения нужен порт из ОСНОВНОГО экрана беспроводной отладки.', 'Подключить') === 'Подключить') await connect();
    else await refreshDevices();
  }
  async function usbTcp() {
    await refreshDevices(true);
    const usb = state.devices.filter(d => d.state === 'device' && !d.network && !d.serial.startsWith('emulator-'));
    if (!usb.length) throw new Error('Сначала подключите устройство по USB и подтвердите отладку. Готовых USB-устройств нет.');
    const selected = usb.length === 1 ? usb[0] : (await vscode.window.showQuickPick(usb.map(d => ({ label: d.model || d.serial, device: d })), { title: 'Выберите USB-устройство' }))?.device;
    if (!selected) return;
    const addresses = await client.shell(selected.serial, ['ip', '-4', 'addr']); showResult(addresses);
    const result = await client.run(['tcpip', '5555'], { serial: selected.serial }); showResult(result);
    await refreshDevices();
    if (await vscode.window.showInformationMessage('Порт 5555 включён. Найдите IP устройства в журнале ADB и подключитесь к нему в доверенной локальной сети.', 'Подключить по IP') === 'Подключить по IP') await connect();
  }
  async function loadApps() {
    const serial = await requireDevice(); if (!serial) return;
    const revision = state.revision;
    const user = await androidUser(serial);
    const apps = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: 'ADB: загрузка приложений' }, () => service.apps(serial, user));
    if (state.serial !== serial || state.revision !== revision) return;
    state.apps = apps; state.userId = user; state.appsLoaded = true; appsView.refresh(); updateStatus();
    return apps;
  }
  async function selectUser() {
    const serial = await requireDevice(); if (!serial) return;
    const result = await client.shell(serial, ['pm', 'list', 'users']);
    const users = [...result.stdout.matchAll(/UserInfo\{(\d+):(.+?):[0-9a-fA-F]+\}/g)].map(m => ({ label: m[2], description: 'ID ' + m[1], userId: +m[1] }));
    const picked = await vscode.window.showQuickPick([{ label: 'Текущий пользователь Android', userId: null }, ...users], { title: 'Приложения: Android-пользователь' });
    if (!picked || serial !== state.serial) return;
    state.preferredUser = picked.userId; state.revision++; await loadApps();
  }
  async function installApk() {
    const serial = await requireDevice(); if (!serial) return;
    const files = await vscode.window.showOpenDialog({ canSelectMany: true, canSelectFiles: true, canSelectFolders: false, filters: { APK: ['apk'] }, title: 'Один APK или split APK одного приложения' });
    if (!files?.length) return;
    const result = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: 'ADB: установка APK', cancellable: true }, (_progress, token) => {
      const abort = new AbortController(); const registration = token.onCancellationRequested(() => abort.abort());
      return client.run([files.length === 1 ? 'install' : 'install-multiple', '-r', ...files.map(f => f.fsPath)], { serial, timeoutMs: 300000, signal: abort.signal }).finally(() => registration.dispose());
    });
    assertShellSuccess(result); showResult(result); if (state.serial === serial) await loadApps();
  }
  async function appActions(app) {
    const serial = await requireDevice(); if (!serial || !app?.package) return;
    if (app.serial !== serial || !state.apps.some(a => a.package === app.package && a.userId === app.userId)) throw new Error('Список приложений изменился. Обновите его и выберите приложение снова.');
    const choice = await vscode.window.showQuickPick([
      { label: '$(play) Запустить приложение', action: 'launch' }, { label: '$(list-selection) Выбрать launcher-активность', action: 'activity' },
      { label: '$(play) Monkey · запустить приложение', action: 'monkeyLaunch' },
      { label: '$(device-desktop) Monkey · запустить на Android TV', action: 'monkeyTv' },
      { label: '$(beaker) Monkey · тест приложения', action: 'monkeyTest' },
      { label: '$(terminal) Запустить по точному компоненту', action: 'component' }, { label: '$(info) Информация, версия, разрешения', action: 'info' },
      { label: '$(globe) Язык приложения', description: 'Android 13+', action: 'locale' },
      { label: '$(cloud-download) Экспорт APK и Split APK', action: 'apkExport' },
      { label: '$(shield) Разрешения и AppOps', action: 'appPermission' },
      { label: '$(history) Причины завершения процесса', action: 'exit-info' },
      { label: '$(trash) Очистить только кеш', action: 'cache-only' },
      { label: '$(debug-stop) Остановить приложение', action: 'stop' }, { label: '$(copy) Копировать имя пакета', action: 'copy' },
      { label: app.disabled ? '$(check) Включить приложение' : '$(circle-slash) Отключить приложение', action: app.disabled ? 'enable' : 'disable' },
      { label: '$(trash) Удалить для пользователя ' + app.userId, action: 'uninstall' }, { label: '$(clear-all) Очистить ВСЕ данные приложения', action: 'clear' }
    ], { title: app.package, placeHolder: `Android user ${app.userId} · ${app.system ? 'системное' : 'стороннее'}` });
    if (!choice) return;
    const p = app.package, u = String(app.userId);
    if (['apkExport','appPermission','monkeyLaunch','monkeyTv','monkeyTest'].includes(choice.action)) return handlers[choice.action](app);
    if (['exit-info','cache-only'].includes(choice.action)) return runEntry(entries.find(e=>e.args.includes(choice.action==='cache-only'?'--cache-only':'exit-info') && e.args.includes('{package}')),false,app);
    if (choice.action === 'locale') {
      const actions = entries.filter(e => e.id.startsWith('locale-app-')).map(entry => ({
        label: entry.title, detail: entry.description, entry
      }));
      const selected = await vscode.window.showQuickPick(actions, { title: p + ' · пользователь ' + u, placeHolder: 'Язык приложения · Android 13+' });
      if (selected) return runEntry(selected.entry, false, app);
      return;
    }
    if (choice.action === 'copy') return vscode.env.clipboard.writeText(p);
    if (choice.action === 'launch') return showResult(await service.launch(serial, app.userId, p));
    if (choice.action === 'activity') {
      const activities = await service.activities(serial, app.userId, p);
      if (!activities.length) throw new Error('Launcher-активности не найдены. Полный список компонентов смотрите в манифесте APK.');
      const picked = await vscode.window.showQuickPick(activities.map(a => ({ label: a.component, description: a.category, component: a.component })), { title: 'Запустить активность' });
      if (picked) showResult(await service.launch(serial, app.userId, p, picked.component));
      return;
    }
    if (choice.action === 'component') {
      const component = await input('Точный компонент; Android может запретить запуск внутренней Activity', p + '/.MainActivity', v => /^[A-Za-z0-9_.]+\/[A-Za-z0-9_.$]+$/.test(v) ? undefined : 'Формат: пакет/.Activity');
      if (component !== undefined) showResult(await service.launch(serial, app.userId, p, component));
      return;
    }
    if (choice.action === 'info') return showText(p, (await client.shell(serial, ['dumpsys', 'package', p])).text);
    const commands = {
      stop: ['am', 'force-stop', '--user', u, p], enable: ['pm', 'enable', '--user', u, p], disable: ['pm', 'disable-user', '--user', u, p],
      uninstall: ['pm', 'uninstall', '--user', u, p], clear: ['pm', 'clear', '--user', u, p]
    };
    if (choice.action === 'clear' && !await confirm(`Удалить ВСЕ локальные данные ${p} для пользователя ${u}?`, 'Очистить данные')) return;
    if (choice.action === 'uninstall' && !await confirm(`Удалить ${p} для пользователя ${u}? Данные приложения могут быть удалены.`, 'Удалить')) return;
    if (choice.action === 'disable' && app.system && !await confirm(`Отключить системный пакет ${p} для пользователя ${u}? Это может повлиять на интерфейс устройства.`, 'Отключить')) return;
    showResult(assertShellSuccess(await client.shell(serial, commands[choice.action])));
    if (choice.action !== 'stop' && state.serial === serial) await loadApps();
  }

  async function filterApps() {
    const choice = await vscode.window.showQuickPick([
      { label: 'Все приложения', kind: 'all' }, { label: 'Только сторонние', kind: 'thirdParty' },
      { label: 'Только системные', kind: 'system' }, { label: 'Только отключённые', kind: 'disabled' }
    ], { title: 'Фильтр приложений' });
    if (!choice) return;
    const text = await input('Поиск по имени пакета; пустая строка — все', state.appFilter.text);
    if (text === undefined) return;
    state.appFilter = { text, kind: choice.kind }; appsView.refresh();
  }
  async function exportApps() {
    const apps = await loadApps(); if (!apps) return;
    const target = await vscode.window.showSaveDialog({ title: 'Полный список установленных пакетов', defaultUri: defaultFile('adb-apps.csv'), filters: { CSV: ['csv'], JSON: ['json'] } });
    if (!target) return;
    const content = target.fsPath.toLowerCase().endsWith('.json') ? JSON.stringify(apps, null, 2) : toCsv(apps, ['package', 'apkPath', 'userId', 'system', 'disabled', 'serial']);
    await vscode.workspace.fs.writeFile(target, Buffer.from(content, 'utf8'));
    vscode.window.showInformationMessage(`Экспортировано ${apps.length} пакетов: ${target.fsPath}`);
  }
  async function displayInfo() {
    const serial = await requireDevice(); if (!serial) return;
    const snapshot = await service.displayState(serial);
    const result = await client.shell(serial, ['dumpsys', '-t', '10', 'display']);
    return showText('Экран ' + serial, JSON.stringify(snapshot, null, 2) + '\n\n' + result.text);
  }
  async function runDisplay(serial, options) {
    const abort = new AbortController(); state.displayControllers.add(abort);
    const task = vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: options.seconds ? `ADB: тест экрана, возврат через ${options.seconds} с` : 'ADB: изменение экрана', cancellable: true }, async (progress, token) => {
      const registration = token.onCancellationRequested(() => abort.abort());
      try {
        return await service.changeDisplay(serial, { ...options, signal: abort.signal,
          onApplied: ({ snapshotPath }) => { log('Снимок экрана: ' + snapshotPath); progress.report({ message: options.seconds ? 'Тест применён. Отмена вернёт прежние значения.' : 'Параметры применены.' }); },
          onRestored: () => { log('Прежние параметры экрана восстановлены: ' + serial); vscode.window.showInformationMessage('ADB: прежние размер и DPI восстановлены.'); }
        });
      } finally { registration.dispose(); }
    });
    state.displayTasks.add(task);
    try {
      const result = await task;
      if (!options.seconds) vscode.window.showInformationMessage('Параметры применены. В стандартном Android они сохраняются после перезагрузки.');
      return result;
    } finally { state.displayTasks.delete(task); state.displayControllers.delete(abort); }
  }
  async function displayChange() {
    const serial = await requireDevice(); if (!serial) return;
    const preset = await vscode.window.showQuickPick([
      { label: '4K UHD · 3840×2160 · DPI 320', size: '3840x2160', density: 320 },
      { label: '4K UHD · 3840×2160 · DPI 240', size: '3840x2160', density: 240 },
      { label: 'Full HD · 1920×1080 · DPI 160', size: '1920x1080', density: 160 },
      { label: 'Портрет 4K · 2160×3840 · DPI 320', size: '2160x3840', density: 320 },
      { label: 'Портрет Full HD · 1080×1920 · DPI 160', size: '1080x1920', density: 160 },
      { label: 'Изменить только DPI', custom: 'density' }, { label: 'Свой размер и DPI', custom: 'both' }
    ], { title: 'Экран 0: логический размер Android', placeHolder: 'Смена wm size сама по себе не поворачивает изображение и не гарантирует смену HDMI-режима' });
    if (!preset) return;
    let size = preset.size, density = preset.density;
    if (preset.custom) {
      const current = await service.displayState(serial);
      if (preset.custom === 'both') {
        size = await input('Размер ширинаxвысота; пусто — оставить', current.overrideSize || current.physicalSize, validator(validateSize));
        if (size === undefined) return;
      }
      const entered = await input('DPI; пусто — оставить', String(current.overrideDensity || current.physicalDensity), validator(validateDensity));
      if (entered === undefined) return; density = validateDensity(entered);
    }
    const mode = await vscode.window.showQuickPick([
      { label: 'Проверить 30 секунд и вернуть прежние значения', seconds: 30 },
      { label: 'Проверить 60 секунд и вернуть прежние значения', seconds: 60 },
      { label: 'Применить с сохранением', seconds: undefined }
    ], { title: 'Как применить параметры', placeHolder: 'Тест требует работающего VS Code, компьютера и ADB-соединения' });
    if (!mode) return;
    return runDisplay(serial, { size, density, seconds: mode.seconds });
  }
  async function displayReset() {
    const serial = await requireDevice(); if (!serial) return;
    return runDisplay(serial, { reset: true });
  }
  async function displayRestore(record) {
    let selected = record;
    if (!selected?.snapshot) {
      const serial = await requireDevice(); if (!serial) return;
      const available = (await store.list()).filter(r => r.snapshot.serial === serial);
      const picks = available.map(r => ({ label: new Date(r.snapshot.savedAt).toLocaleString(), description: `${r.snapshot.overrideSize || r.snapshot.physicalSize} · DPI ${r.snapshot.overrideDensity || r.snapshot.physicalDensity} · user ${r.snapshot.userId}`, record: r }));
      picks.push({ label: 'Выбрать файл снимка JSON…', import: true });
      const choice = await vscode.window.showQuickPick(picks, { title: 'Восстановить предыдущие size / density' });
      if (!choice) return;
      if (choice.import) {
        const files = await vscode.window.showOpenDialog({ canSelectMany: false, filters: { JSON: ['json'] } }); if (!files?.length) return;
        selected = { path: files[0].fsPath, snapshot: normalizeSnapshot(parseJson(await fs.readFile(files[0].fsPath, 'utf8'))) };
      } else selected = choice.record;
    }
    const serial = selected.snapshot.serial;
    await refreshDevices(true);
    if (!state.devices.some(d => d.serial === serial && d.state === 'device')) throw new Error('Подключите исходный транспорт снимка: ' + serial);
    await service.restore(serial, selected.snapshot);
    await store.clearPending(selected.path || selected.snapshotPath);
    vscode.window.showInformationMessage('Прежние размер и DPI восстановлены: ' + serial);
  }
  async function screenshot() {
    const serial = await requireDevice(); if (!serial) return;
    const target = await vscode.window.showSaveDialog({ title: 'Сохранить скриншот', defaultUri: defaultFile('adb-screen.png'), filters: { PNG: ['png'] } });
    if (!target) return;
    const remote = '/sdcard/adb-panel-' + crypto.randomBytes(8).toString('hex') + '.png';
    try {
      assertShellSuccess(await client.shell(serial, ['screencap', '-p', remote]));
      await client.run(['pull', remote, target.fsPath], { serial, timeoutMs: 120000 });
    } finally {
      try { await client.shell(serial, ['rm', '-f', remote], { allowFailure: true }); } catch (error) { log('Временный PNG: ' + error.message); }
    }
    await vscode.commands.executeCommand('vscode.open', target);
  }
  async function diagnostics() {
    const serial = await requireDevice(); if (!serial) return;
    const folders = await vscode.window.showOpenDialog({ canSelectFiles: false, canSelectFolders: true, canSelectMany: false, title: 'Папка для новой папки отчёта' });
    if (!folders?.length) return;
    const destination = path.join(folders[0].fsPath, 'adb-report-' + new Date().toISOString().replace(/[:.]/g, '-'));
    await fs.mkdir(destination, { recursive: false });
    const user = await androidUser(serial);
    const jobs = [
      ['properties', ['getprop']], ['wm-size', ['wm', 'size']], ['wm-density', ['wm', 'density']],
      ['settings-system', ['settings', '--user', String(user), 'list', 'system']], ['settings-secure', ['settings', '--user', String(user), 'list', 'secure']],
      ['settings-global', ['settings', 'list', 'global']], ['packages', ['pm', 'list', 'packages', '-f', '--user', String(user)]],
      ['addresses', ['ip', 'addr']], ['routes', ['ip', 'route']], ['kernel', ['uname', '-a']], ['cpu', ['cat', '/proc/cpuinfo']],
      ['memory', ['cat', '/proc/meminfo']], ['storage', ['df', '-h']], ['processes', ['ps', '-A']], ['logcat', ['logcat', '-d', '-v', 'threadtime', '-t', '1500']]
    ];
    for (const name of ['display', 'window', 'SurfaceFlinger', 'input', 'power', 'battery', 'thermalservice', 'meminfo', 'cpuinfo', 'wifi', 'ethernet', 'connectivity', 'audio', 'media.codec', 'webviewupdate', 'device_policy', 'hdmi_control']) jobs.push(['dumpsys-' + name, ['dumpsys', '-t', '10', name]]);
    const results = [];
    await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: 'ADB: сбор диагностики', cancellable: true }, async (progress, token) => {
      const abort = new AbortController(); const reg = token.onCancellationRequested(() => abort.abort());
      try {
        for (const [name, args] of jobs) {
          if (token.isCancellationRequested) break;
          progress.report({ message: name, increment: 100 / jobs.length });
          try {
            const result = await client.shell(serial, args, { timeoutMs: 30000, allowFailure: true, signal: abort.signal });
            await fs.writeFile(path.join(destination, name + '.txt'), result.text, 'utf8');
            results.push({ file: name + '.txt', exitCode: result.code, truncated: result.truncated, command: args.join(' ') });
          } catch (error) {
            await fs.writeFile(path.join(destination, name + '.txt'), error.message, 'utf8');
            results.push({ file: name + '.txt', exitCode: -1, command: args.join(' ') });
          }
        }
      } finally { reg.dispose(); }
    });
    await fs.writeFile(path.join(destination, 'meta.json'), JSON.stringify({ serial, userId: user, savedAt: new Date().toISOString(), commands: results, note: 'Некоторые службы возвращают текст ошибки с кодом 0. Отчёт может содержать персональные данные.' }, null, 2), 'utf8');
    log('Диагностика: ' + destination); vscode.window.showInformationMessage('Отчёт сохранён: ' + destination);
  }
  async function bugreport() {
    const serial = await requireDevice(); if (!serial) return;
    const target = await vscode.window.showSaveDialog({ title: 'Bugreport Android', defaultUri: defaultFile('adb-bugreport.zip'), filters: { ZIP: ['zip'] } });
    if (!target) return;
    await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: 'ADB: bugreport, это может занять несколько минут', cancellable: true }, async (_p, token) => {
      const abort = new AbortController(); const reg = token.onCancellationRequested(() => abort.abort());
      try { showResult(await client.run(['bugreport', target.fsPath], { serial, timeoutMs: 600000, signal: abort.signal })); } finally { reg.dispose(); }
    });
  }
  async function logcat() {
    const serial = await requireDevice(); if (!serial) return;
    stopLogcat();
    const channel = vscode.window.createOutputChannel('ADB logcat: ' + serial);
    const controller = new AbortController();
    const record = { controller, channel, serial };
    state.logcat = record; context.subscriptions.push(channel); channel.show(true);
    client.shell(serial, ['logcat', '-v', 'threadtime'], { timeoutMs: 0, signal: controller.signal, captureLimit: 65536, onChunk: text => channel.append(text) })
      .catch(error => { if (!(error instanceof CancelledError)) channel.appendLine('\n' + error.message); })
      .finally(() => { channel.appendLine('\n[logcat остановлен]'); if (state.logcat === record) state.logcat = null; });
  }
  function stopLogcat() { state.logcat?.controller.abort(); }
  async function shellCommand() {
    const serial = await requireDevice(); if (!serial) return;
    const command = await input('Команда shell выполняется НА УСТРОЙСТВЕ ANDROID', 'getprop ro.product.model');
    if (!command?.trim()) return;
    showResult(await client.rawShell(serial, command, { allowFailure: true }));
  }

  function customPath() { return configuration().get('customCommandsPath', '').trim() || path.join(context.globalStorageUri.fsPath, 'adb-panel-commands.json'); }
  async function reloadCustom() {
    try {
      let custom = [];
      try { custom = validateCustomFile(parseJson(await fs.readFile(customPath(), 'utf8'))); } catch (error) { if (error.code !== 'ENOENT') throw error; }
      state.catalog = [...entries, ...custom]; catalogView.refresh();
    } catch (error) { log('Мои команды: ' + error.message); vscode.window.showErrorMessage('Ошибка каталога своих команд: ' + error.message); }
  }
  async function ensureCustom() {
    const file = customPath(); await fs.mkdir(path.dirname(file), { recursive: true });
    try { await fs.writeFile(file, JSON.stringify({ commands: [{ id: 'proc-version', title: 'Версия ядра из /proc', category: 'Мои команды', description: 'Пример своей команды.', kind: 'shell', args: ['cat', '/proc/version'] }] }, null, 2), { encoding: 'utf8', flag: 'wx' }); }
    catch (error) { if (error.code !== 'EEXIST') throw error; }
    return file;
  }
  async function addCustom() {
    const title = await input('Название своей команды'); if (!title?.trim()) return;
    const command = await input('Shell-команда Android; сохранится как введена'); if (!command?.trim()) return;
    const file = await ensureCustom();
    const data = parseJson(await fs.readFile(file, 'utf8')); validateCustomFile(data);
    data.commands.push({ id: 'command-' + crypto.randomBytes(5).toString('hex'), title: title.trim(), category: 'Мои команды', description: command, kind: 'rawShell', command });
    validateCustomFile(data);
    await fs.writeFile(file, JSON.stringify(data, null, 2), 'utf8'); await reloadCustom();
  }
  async function editCustom() { const file = await ensureCustom(); await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(vscode.Uri.file(file))); }
  async function entryArguments(entry, serial, app) {
    const values = app ? { package: app.package, user: app.userId } : {};
    if (!app && entry.args?.some(a => a.includes('{user}'))) values.user = serial && serial !== 'SERIAL' ? await androidUser(serial) : 'current';
    for (const parameter of entry.parameters || []) {
      if (app && parameter.key === 'package') continue;
      const normalize = !entry.custom && (parameter.key === 'locales' ? localeList : parameter.key === 'zone' ? timeZone : undefined);
      const value = await input(parameter.label, parameter.default || '', normalize ? validator(normalize) : parameter.pattern ? v => new RegExp(parameter.pattern).test(v) ? undefined : 'Значение не соответствует формату.' : undefined);
      if (value === undefined) return undefined;
      values[parameter.key] = normalize ? normalize(value) : value;
      if (!entry.custom && (['port','pc'].includes(parameter.key) && +value > 65535 ||
          parameter.key === 'proxy' && +value.split(':').at(-1) > 65535)) throw new Error('Порт должен быть от 1 до 65535.');
    }
    return interpolateArgs(entry, values);
  }
  async function runEntry(entry, copy = false, app) {
    if (entry.kind === 'action') { if (copy) return; return vscode.commands.executeCommand(entry.action); }
    const serial = entry.kind === 'host' ? undefined : copy ? (state.devices.find(d => d.serial === state.serial && d.state === 'device')?.serial || 'SERIAL') : await requireDevice();
    if (entry.kind !== 'host' && !serial) return;
    if (app && (app.serial !== serial || !state.apps.some(a => a.package === app.package && a.userId === app.userId))) {
      throw new Error('Устройство или профиль изменились. Обновите список приложений.');
    }
    const args = await entryArguments(entry, serial, app); if (args === undefined) return;
    const adbArgs = entry.kind === 'rawShell' ? ['shell', entry.command] : entry.kind === 'shell' ? ['shell', args.map(quoteShell).join(' ')] : args;
    if (copy) { await vscode.env.clipboard.writeText(renderCommand(client.executable, [...(serial ? ['-s', serial] : []), ...adbArgs])); return; }
    if (args.includes('--cache-only') && !entry.custom) {
      const help = await client.shell(serial,['pm','help'],{quiet:true,allowFailure:true});
      if (!help.stdout.includes('--cache-only')) throw new Error('Устройство не объявило --cache-only. Полная очистка данных заблокирована.');
    }
    if ((entry.risk === 'destructive' || entry.risk === 'change' && !entry.verify) &&
      !await confirm([entry.title,serial,entry.description,args.join(' ')].filter(Boolean).join('\n'))) return;
    const check = verificationFor(entry, args);
    if (check) {
      const before = await readValue(client, serial, check);
      if (before === check.desired) {
        vscode.window.showInformationMessage('Значение уже установлено · ' + describeValue(before));
        return;
      }
      const summary = describeValue(before) + ' → ' + describeValue(check.desired);
      const target = check.app ? args[3] + ' · пользователь ' + args[5] : args[1] === '--user' ? 'пользователь ' + args[2] : 'всё устройство';
      if (!await confirm([entry.title, serial + ' · ' + target, summary, entry.description, accessFor(entry).hint].join('\n'), 'Применить')) return;
      log(serial + ' · ' + entry.id + ' · ' + summary);
    }
    if (configuration().get('showOutputOnRun', true)) output.show(true);
    log('\n' + entry.title + (serial ? ' · ' + serial : ''));
    const result = await client.run(adbArgs, { serial, allowFailure: true });
    let issue = catalogIssue(result);
    log(result.text || '(нет вывода)');
    if (result.truncated) log('[Начало вывода обрезано: превышен лимит.]');
    if (!issue && check) {
      try {
        const after = await readValue(client, serial, check);
        log('После записи · ' + describeValue(after));
        if (after !== check.desired) issue = 'Изменение не подтверждено. Сейчас на устройстве · ' + describeValue(after);
        else vscode.window.showInformationMessage('Значение проверено · ' + describeValue(after));
      } catch (error) {
        issue = 'Не удалось проверить результат. ' + error.message;
      }
    }
    if (issue) { log(issue); vscode.window.showWarningMessage(issue); }
    const history = context.globalState.get('history', []);
    await context.globalState.update('history', [{ id: entry.id, title: entry.title, serial, at: new Date().toISOString() }, ...history].slice(0, 50));
    if (entry.risk) await refreshDevices();
    return result;
  }
  async function catalogAction(entry) {
    if (!entry?.id) return;
    const favorite = state.favorites.includes(entry.id);
    const choice = await vscode.window.showQuickPick([
      { label: '$(play) Выполнить', action: 'run' }, { label: '$(book) Описание и синтаксис', action: 'details' },
      ...(entry.kind === 'action' ? [] : [{ label: '$(copy) Копировать готовую команду', action: 'copy' }]),
      { label: favorite ? '$(star-empty) Убрать из избранного' : '$(star-full) Добавить в избранное', action: 'favorite' }
    ], { title: entry.title, placeHolder: [support(entry,state.caps),accessFor(entry).label, entry.description].filter(Boolean).join(' · ') });
    if (!choice) return;
    if (choice.action === 'run') return runEntry(entry);
    if (choice.action === 'copy') return runEntry(entry, true);
    if (choice.action === 'favorite') {
      state.favorites = favorite ? state.favorites.filter(id => id !== entry.id) : [...state.favorites, entry.id];
      await context.globalState.update('favorites', state.favorites); catalogView.refresh(); return;
    }
    const text = [entry.description, accessFor(entry).hint, syntaxFor(entry),
      entry.kind === 'action' ? 'Форма расширения · ' + entry.action : '',
      (entry.parameters || []).map(p => p.key + ' — ' + p.label + (p.default ? ' (' + p.default + ')' : '')).join('\n'),
      docs[entry.category] || 'https://developer.android.com/tools/adb'].filter(Boolean).join('\n\n');
    return showText(entry.title, text);
  }
  async function searchCatalog(localesOnly = false) {
    const list = localesOnly === true ? entries.filter(e => e.id.startsWith('locale-')) : state.catalog;
    const item = await vscode.window.showQuickPick(list.map(entry => ({
      label: entry.title, description: [entry.category,support(entry,state.caps),accessFor(entry).label].filter(Boolean).join(' · '),
      detail: [syntaxFor(entry).replace(/\n/g, '   '), entry.description].filter(Boolean).join(' · '), entry
    })), { title: localesOnly === true ? 'Язык, страна и локаль' : 'Каталог ADB: поиск', placeHolder: accessNotice, matchOnDescription: true, matchOnDetail: true });
    if (item) return catalogAction(item.entry);
  }
  async function fileRoot() {
    const value = await input('Абсолютный каталог Android', state.fileRoot, validator(remotePath)); if (value === undefined) return;
    state.fileRoot = remotePath(value); await context.globalState.update('fileRoot', state.fileRoot); filesView.refresh();
  }
  async function filePull(node) {
    if (!node?.path) return;
    const serial = await requireDevice(); if (!serial) return;
    if (node.serial && node.serial !== serial) throw new Error('Список файлов относится к другому устройству. Обновите его.');
    const source = remotePath(node.path);
    let target;
    if (node.directory) {
      const selected = await vscode.window.showOpenDialog({ canSelectFiles: false, canSelectFolders: true, canSelectMany: false, title: 'Папка, в которую скачать каталог' });
      target = selected?.[0];
    } else target = await vscode.window.showSaveDialog({ title: 'Скачать ' + source, defaultUri: defaultFile(path.posix.basename(source)) });
    if (!target) return;
    showResult(await client.run(['pull', source, target.fsPath], { serial, timeoutMs: 600000 }));
  }
  async function filePush(node) {
    const serial = await requireDevice(); if (!serial) return;
    if (node?.serial && node.serial !== serial) throw new Error('Список файлов относится к другому устройству. Обновите его.');
    const destination = remotePath(node?.path || state.fileRoot);
    const files = await vscode.window.showOpenDialog({ canSelectFiles: true, canSelectFolders: false, canSelectMany: true, title: 'Загрузить в ' + destination });
    if (!files?.length) return;
    showResult(await client.run(['push', ...files.map(f => f.fsPath), destination.replace(/\/$/, '') + '/'], { serial, timeoutMs: 600000 })); filesView.refresh();
  }
  async function fileMkdir(node) {
    const serial = await requireDevice(); if (!serial) return;
    if (node?.serial && node.serial !== serial) throw new Error('Список файлов относится к другому устройству. Обновите его.');
    const parent = remotePath(node?.path || state.fileRoot);
    const name = await input('Имя нового каталога', '', v => v && !/[\0\r\n/]/.test(v) && !['.', '..'].includes(v) ? undefined : 'Введите одно имя каталога.');
    if (name === undefined) return;
    showResult(assertShellSuccess(await client.shell(serial, ['mkdir', '-p', path.posix.join(parent, name)]))); filesView.refresh();
  }
  async function connectionHelp() {
    return showText('Подключение Android-устройства', [
      'USB: включите «Отладку по USB», используйте data-кабель и порт device/OTG/service. Подтвердите RSA-ключ на устройстве. В Windows может понадобиться драйвер производителя.',
      'Пустой adb devices: ADB ещё не подключён. Путь к папке на NAS/SMB не является подключением Android.',
      'unauthorized: примите запрос отладки на Android. offline: переподключите транспорт и проверьте кабель/порт.',
      'Классическая сеть: сначала рабочий USB → «Включить TCP 5555 через USB» → «Подключить по IP». Компьютер должен иметь доступ к IP устройства. Ethernet подходит.',
      'Беспроводное сопряжение: в меню Android возьмите IP:порт из окна с кодом; после pair подключайтесь к порту из основного экрана беспроводной отладки. Эти порты обычно различаются.',
      'connection refused: порт не слушается или указан неверно. Тайм-аут: IP, маршрут, firewall, изоляция Wi-Fi клиентов/VLAN.',
      'Отключение соединения на ПК не выключает порт на устройстве. Классический TCP 5555 используйте в доверенной LAN без проброса в Интернет.',
      'Расширение запускает локальный ADB на компьютере с VS Code. Сетевой режим устройства после перезагрузки может потребовать повторного включения.',
      'Текущий ADB: ' + client.executable, 'Состояние: ' + (state.lastDeviceError || state.devices.map(d => d.serial + ' — ' + d.state).join('\n') || 'устройства не обнаружены')
    ].join('\n\n'));
  }
  async function configureAdb() {
    const files = await vscode.window.showOpenDialog({ title: 'Выберите adb.exe из Platform-Tools', canSelectMany: false, canSelectFiles: true, canSelectFolders: false });
    if (!files?.length) return;
    await configuration().update('adbPath', files[0].fsPath, vscode.ConfigurationTarget.Global);
    client.executable = resolveAdb(files[0].fsPath); await refreshDevices(true);
  }
  function currentResolution() {
    if (!state.resolution) throw new Error('Сначала начните или откройте диагностическую сессию.');
    return state.resolution;
  }
  async function resolutionCapture(key) {
    const session = currentResolution();
    if (!key) key = (await vscode.window.showQuickPick(Object.entries(STAGES).map(([id, label]) => ({ label, id })), { title: 'Какой режим сейчас на устройстве?' }))?.id;
    if (!key) return;
    const abort = new AbortController(); state.resolutionAbort = abort;
    try {
      const stage = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: 'Снимок: ' + STAGES[key], cancellable: true }, async (progress, token) => {
        const reg = token.onCancellationRequested(() => abort.abort());
        try { return await session.capture(key, { signal: abort.signal, onProgress: name => progress.report({ message: name }) }); }
        finally { reg.dispose(); }
      });
      log('Сохранён этап ' + stage.id + ': ' + session.directory);
      const next = key === '4k' ? 'Дождитесь 5–10 с, отметьте переключение, затем вручную включите Full HD. После появления таблицы снимите этап Full HD.' : 'Снимок сохранён. Логи продолжаются до завершения сессии. После симптома оставьте запись ещё на 10–15 с.';
      vscode.window.showInformationMessage(next, 'Наблюдения').then(action => { if (action) void vscode.commands.executeCommand('adbPanel.resolutionObserve', stage.id); });
      return stage;
    } finally { state.resolutionAbort = null; resolutionView.refresh(); }
  }
  async function resolutionStart() {
    if (state.resolution?.model.status === 'active' && !state.resolution.review) throw new Error('Сначала завершите текущую диагностическую сессию.');
    const serial = await requireDevice(); if (!serial) return;
    const folder = await vscode.window.showOpenDialog({ canSelectFiles: false, canSelectFolders: true, canSelectMany: false, title: 'Где сохранить сессию 4K → Full HD?' });
    if (!folder?.length) return;
    const rootMode = await vscode.window.showQuickPick([
      { label: 'Обычный ADB shell', useSu: false, description: 'Собирать всё доступное; отказы чтения тоже сохраняются' },
      { label: 'Использовать уже установленный su', useSu: true, description: 'Для dmesg и чтения драйвера; root должен быть уже настроен' }
    ], { title: 'Доступ к диагностике', placeHolder: 'Расширение не получает root и не монтирует debugfs' });
    if (!rootMode) return;
    const hardware = await input('Модель ТВ / mainboard / матрица, если известны; можно оставить пустым', context.globalState.get('resolutionHardware', ''));
    if (hardware === undefined) return;
    await context.globalState.update('resolutionHardware', hardware);
    const session = await ResolutionSession.create(client, folder[0].fsPath, serial,
      { switchMethod: 'Настройки Android / меню производителя, вручную', hardware: hardware || 'не указано', root: rootMode.useSu ? 'оператор выбрал существующий su' : 'обычный ADB, root не используется' },
      { useSu: rootMode.useSu, amlogic: configuration().get('resolutionAmlogicProbes', 'auto'), onChange: () => resolutionView.refresh() });
    state.resolution = session; await context.globalState.update('lastResolutionDirectory', session.directory); resolutionView.refresh();
    await session.startStreams();
    return resolutionCapture('4k');
  }
  async function resolutionMark() {
    const session = currentResolution();
    const picked = await vscode.window.showQuickPick(['Сейчас переключаю в Full HD', 'Появилась тестовая таблица', 'Началась циклическая заливка цветами', 'Переключаю обратно в 4K', 'Изображение восстановилось без перезагрузки', 'Изображение не восстановилось', 'Своя метка'], { title: 'Метка в локальной временной шкале' });
    if (!picked) return;
    const note = picked === 'Своя метка' ? await input('Текст метки') : picked; if (note === undefined) return;
    await session.mark('operator-marker', note); vscode.window.showInformationMessage('Метка сохранена: ' + note);
  }
  async function selectResolutionStage(stageId) {
    const session = currentResolution();
    if (stageId) return session.model.stages.find(s => s.id === stageId);
    if (!session.model.stages.length) throw new Error('Снимков этапов ещё нет.');
    return (await vscode.window.showQuickPick(session.model.stages.map(stage => ({ label: stage.title, description: stage.id, stage })), { title: 'Выберите этап' }))?.stage;
  }
  async function resolutionObserve(stageId) {
    const session = currentResolution(), stage = await selectResolutionStage(stageId); if (!stage) return;
    const physical = await vscode.window.showQuickPick([
      { label: 'Нормальное изображение Android', id: 'normal' }, { label: 'Тестовая таблица', id: 'pattern' },
      { label: 'Циклические красный / зелёный / синий / белый', id: 'color-cycle' }, { label: 'Чёрный экран', id: 'black' }, { label: 'Неизвестно / другой симптом', id: 'unknown' }
    ], { title: stage.title + ': что видно НА ФИЗИЧЕСКОЙ МАТРИЦЕ?' });
    if (!physical) return;
    if (stage.screenshot?.status === 'ok') await vscode.commands.executeCommand('vscode.open', vscode.Uri.file(session.file(stage.screenshot.file)));
    const screenshotChoice = await vscode.window.showQuickPick([
      { label: 'Нормальный интерфейс Android', id: 'normal' }, { label: 'Тестовая таблица / цветная заливка', id: 'pattern' },
      { label: 'Чёрное изображение', id: 'black' }, { label: 'Не проверен / скриншот не получен', id: 'unknown' }
    ], { title: stage.title + ': что видно НА СКРИНШОТЕ?' });
    if (!screenshotChoice) return;
    const note = await input('Комментарий, например восстановился ли 4K без reboot; можно пусто', stage.observations?.note || '');
    if (note === undefined) return;
    await session.observe(stage.id, { physical: physical.id, screenshot: screenshotChoice.id, note });
  }
  async function resolutionPhoto() {
    const session = currentResolution(), stage = await selectResolutionStage(); if (!stage) return;
    const files = await vscode.window.showOpenDialog({ canSelectMany: true, filters: { Фото: ['png', 'jpg', 'jpeg', 'webp'] }, title: 'Фото физической матрицы для ' + stage.title });
    if (!files?.length) return;
    for (const file of files) await session.addPhoto(stage.id, file.fsPath);
    vscode.window.showInformationMessage('Фото скопированы в папку сессии.');
  }
  async function resolutionCompare() {
    const session = currentResolution();
    const first = session.model.stages.find(s => s.key === '4k'), second = [...session.model.stages].reverse().find(s => s.key === 'fhd');
    if (!first || !second) throw new Error('Нужны снимки рабочего 4K и проблемного Full HD.');
    const matches = first.results.filter(a => second.results.some(b => b.name === a.name));
    const choices = matches.map(a => ({ label: a.name, description: first.id + ' ↔ ' + second.id, name: a.name }));
    if (first.screenshot?.status === 'ok' && second.screenshot?.status === 'ok') choices.unshift({ label: 'Скриншоты рядом', name: 'screenshot' });
    const choice = await vscode.window.showQuickPick(choices, { title: 'Сравнить: исходный 4K и последний Full HD', matchOnDescription: true }); if (!choice) return;
    if (choice.name === 'screenshot') {
      await vscode.commands.executeCommand('vscode.open', vscode.Uri.file(session.file(first.screenshot.file)), { viewColumn: vscode.ViewColumn.One });
      await vscode.commands.executeCommand('vscode.open', vscode.Uri.file(session.file(second.screenshot.file)), { viewColumn: vscode.ViewColumn.Two });
    } else await vscode.commands.executeCommand('vscode.diff', vscode.Uri.file(session.file(first.results.find(r => r.name === choice.name).file)), vscode.Uri.file(session.file(second.results.find(r => r.name === choice.name).file)), `4K ↔ Full HD · ${choice.name}`);
  }
  async function resolutionOpenReport() {
    const session = currentResolution(), filename = await session.report();
    await vscode.commands.executeCommand('markdown.showPreview', vscode.Uri.file(filename)); return filename;
  }
  async function resolutionExport() {
    const session = currentResolution();
    if (session.model.status === 'active' && !session.review) throw new Error('Сначала завершите запись сессии.');
    const target = await vscode.window.showSaveDialog({ title: 'Архив сессии 4K → Full HD', defaultUri: vscode.Uri.file(session.directory + '.zip'), filters: { ZIP: ['zip'] } }); if (!target) return;
    const result = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: 'Упаковка исходных дампов, логов и отчёта' }, () => session.archive(target.fsPath));
    vscode.window.showInformationMessage('Архив сохранён: ' + result.path); return result;
  }
  async function resolutionFinish() {
    const session = currentResolution(); await session.stop(); await resolutionOpenReport(); return resolutionExport();
  }
  async function resolutionOpenSession() {
    if (state.resolution?.model.status === 'active' && !state.resolution.review) throw new Error('Сначала завершите текущую запись.');
    const previous = context.globalState.get('lastResolutionDirectory', '');
    const files = await vscode.window.showOpenDialog({ canSelectMany: false, title: 'Открыть session.json из папки диагностики', defaultUri: previous ? vscode.Uri.file(path.join(previous, 'session.json')) : undefined, filters: { JSON: ['json'] } });
    if (!files?.length) return;
    state.resolution = await ResolutionSession.open(client, path.dirname(files[0].fsPath), { onChange: () => resolutionView.refresh() });
    await context.globalState.update('lastResolutionDirectory', state.resolution.directory); resolutionView.refresh();
    return resolutionOpenReport();
  }
  const handlers = {
    ...studioTools({ context,client,service,network,locales,store,state,devicesView,filesView,catalogView,configuration,
      refreshDevices,requireDevice,androidUser,input,confirm,defaultFile,showText,loadApps,entryArguments }),
    localeCatalog: () => searchCatalog(true),
    ...localeHandlers({ locales, client, context, requireDevice, androidUser, showText, input, validator, confirm, log }),
    ...networkHandlers({ network, requireDevice, androidUser, state, showText, log, configuration, input, validator, confirm, refreshDevices }),
    refreshDevices: () => refreshDevices(true), selectDevice: chooseDevice, connect: () => connect(), recentConnections: recent.recentConnections, pair, usbTcp, configureAdb, connectionHelp,
    usbMode: async node => { const serial = node?.serial || await requireDevice(); if (serial) { showResult(await client.run(['usb'], { serial })); await refreshDevices(); } },
    disconnect: async node => { const serial = node?.serial || await requireDevice(); if (serial) { if (!serial.includes(':') && !serial.includes('_adb-tls-')) throw new Error('Это USB-транспорт. Для отключения отсоедините кабель.'); showResult(await client.run(['disconnect', serial])); await refreshDevices(); } },
    refreshApps: loadApps, filterApps, selectUser, appActions, installApk, exportApps, displayInfo, displayChange, displayReset, displayRestore,
    screenshot, diagnostics, bugreport, logcat, stopLogcat, shell: shellCommand, searchCatalog, catalogAction, addCustom, editCustom,
    showOutput: () => output.show(true), openGuide: () => vscode.commands.executeCommand('markdown.showPreview', vscode.Uri.joinPath(context.extensionUri, 'docs', 'DEVICE_STUDIO_RU.md')),
    refreshFiles: () => filesView.refresh(), fileRoot, filePull, filePush, fileMkdir,
    resolutionStart, resolutionCapture, resolutionMark, resolutionObserve, resolutionPhoto, resolutionCompare, resolutionFinish, resolutionOpenReport, resolutionOpenSession, resolutionExport
  };
  for (const [name, handler] of Object.entries(handlers)) {
    context.subscriptions.push(vscode.commands.registerCommand('adbPanel.' + name, async (...args) => {
      try { return await handler(...args); }
      catch (error) {
        if (error instanceof CancelledError) { log('Операция отменена.'); return; }
        log('Ошибка: ' + (error.stack || error.message));
        vscode.window.showErrorMessage('ADB: ' + error.message, 'Журнал').then(action => { if (action) output.show(true); });
        return undefined;
      }
    }));
  }
  let poll;
  function configurePolling() {
    if (poll) clearInterval(poll);
    const seconds = configuration().get('refreshSeconds', 5);
    if (seconds > 0) poll = setInterval(() => { void refreshDevices(); }, Math.max(1000, seconds * 1000));
  }
  context.subscriptions.push({ dispose: () => { if (poll) clearInterval(poll); } });
  context.subscriptions.push(vscode.workspace.onDidChangeConfiguration(event => {
    if (!event.affectsConfiguration('adbPanel')) return;
    client.executable = resolveAdb(configuration().get('adbPath', 'adb')); client.timeoutMs = configuration().get('timeoutSeconds', 30) * 1000;
    configurePolling(); void reloadCustom(); void refreshDevices();
  }));
  context.subscriptions.push(vscode.workspace.onDidSaveTextDocument(document => { if (path.resolve(document.uri.fsPath) === path.resolve(customPath())) void reloadCustom(); }));
  configurePolling(); await reloadCustom(); await refreshDevices();
  try {
    const pending = Object.values(await store.pending());
    if (pending.length) vscode.window.showWarningMessage(`Есть незавершённых тестов экрана: ${pending.length}. Снимки сохранены.`, 'Восстановить экран').then(action => { if (action) void vscode.commands.executeCommand('adbPanel.displayRestore'); });
  } catch (error) { log('Проверка сохранённых тестов: ' + error.message); }
  live = { client, service, network, locales, store, state, refreshDevices, loadApps, runEntry, handlers, stopLogcat, stopDetection, output, context };
  return live;
}
async function deactivate() {
  if (!live) return;
  live.stopLogcat();
  live.stopDetection();
  await Promise.allSettled(live.state.shutdown.map(fn => fn()));
  live.state.resolutionAbort?.abort();
  const session = live.state.resolution;
  if (session?.captureTask) await session.captureTask.catch(() => {});
  if (session && !session.review && session.model.status === 'active') await session.stop('interrupted').catch(() => {});
  for (const controller of live.state.displayControllers) controller.abort();
  await Promise.allSettled([...live.state.displayTasks]);
  live.client.dispose(); live = undefined;
}
module.exports = { activate, deactivate };
