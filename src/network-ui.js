'use strict';
const vscode = require('vscode');
const { WIFI_TYPES, webUrl, validateSsid, validateWifiPassword, hostV4, prefixLength, dottedMask, parseDns, ethernetConfig } = require('./network');

const BROWSERS = {
  'com.android.chrome': 'Chrome', 'com.chrome.beta': 'Chrome Beta', 'com.android.browser': 'Браузер Android',
  'org.mozilla.firefox': 'Firefox', 'org.mozilla.fenix': 'Firefox Beta', 'com.microsoft.emmx': 'Edge',
  'com.opera.browser': 'Opera', 'com.yandex.browser': 'Яндекс Браузер', 'com.brave.browser': 'Brave',
  'com.sec.android.app.sbrowser': 'Samsung Internet'
};

function networkHandlers({ network, requireDevice, androidUser, state, showText, log, configuration, input, validator, confirm, refreshDevices }) {
  const progress = (title, task) => vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title }, task);
  function selectedNetwork(serial) { return state.devices.some(d => d.serial === serial && d.network); }
  async function networkTransition(serial, action) {
    if (!selectedNetwork(serial)) return true;
    const active = state.resolution?.model.status === 'active' && state.resolution.model.serial === serial && !state.resolution.review;
    return confirm(action + '. Сетевое подключение ADB может оборваться; заранее держите доступ к устройству.' + (active ? ' На этом устройстве сейчас записывается диагностическая сессия.' : ''), 'Продолжить');
  }
  async function panelUrl(pickBrowser) {
    const serial = await requireDevice(); if (!serial) return;
    const value = await input('Открыть HTTP/HTTPS на Android-устройства', '', validator(webUrl)); if (value === undefined) return;
    const url = webUrl(value), user = await androidUser(serial);
    const browsers = await network.browsers(serial, user, url);
    let pkg = browsers.preferred;
    if (pickBrowser || !pkg) {
      if (!pickBrowser && browsers.packages.length === 1) pkg = browsers.packages[0];
      else if (browsers.packages.length || pickBrowser) {
        const choices = browsers.packages.map(p => ({ label: (p === browsers.preferred ? '$(check) ' : '') + (BROWSERS[p] || p), description: BROWSERS[p] ? p : undefined, pkg: p }));
        choices.push({ label: 'Обработчик Android', description: 'Android может предложить выбор приложения', pkg: null });
        const chosen = await vscode.window.showQuickPick(choices, { title: 'Открыть ссылку на устройстве · Android user ' + user, matchOnDescription: true });
        if (!chosen) return;
        pkg = chosen.pkg;
      }
    }
    const result = await network.openUrl(serial, user, url, pkg);
    log('Ссылка открыта на ' + serial + ': ' + result.origin + (pkg ? ' · ' + pkg : ' · обработчик Android'));
    vscode.window.showInformationMessage('Ссылка передана браузеру устройства.');
    return result;
  }
  async function pcUrl() {
    const value = await input('Открыть HTTP/HTTPS на компьютере', '', validator(webUrl)); if (value === undefined) return;
    if (!await vscode.env.openExternal(vscode.Uri.parse(webUrl(value)))) throw new Error('Не удалось открыть браузер компьютера.');
  }
  async function openSettings(kind, pinned) {
    const serial = pinned || await requireDevice(); if (!serial) return;
    const component = kind === 'lan' ? String(configuration().get('ethernetSettingsComponent', '')).trim() : '';
    const result = await network.openSettings(serial, kind, component);
    if (!result.direct) vscode.window.showInformationMessage('Открыто общее меню настроек. На устройстве выберите «Сеть и Интернет» → ' + (kind === 'lan' ? 'Ethernet / LAN.' : 'Wi‑Fi.'));
    return result;
  }
  async function wifiConnect() {
    const serial = await requireDevice(); if (!serial) return;
    const caps = await network.wifiCapabilities(serial);
    if (!caps.connect) {
      if (await vscode.window.showInformationMessage('Прошивка не объявляет cmd wifi connect-network. Можно подключить сеть в меню устройства.', 'Открыть настройки Wi‑Fi') === 'Открыть настройки Wi‑Fi') return openSettings('wifi', serial);
      return;
    }
    let selected;
    for (let scan = 0; scan < 2; scan++) {
      const networks = await progress('ADB: список сетей Wi‑Fi', () => network.wifiScan(serial, caps, scan > 0));
      const choices = networks.map(p => ({ label: p.ssid, description: `${p.signal} dBm · ${p.frequency} МГц`, detail: p.types.map(t => WIFI_TYPES[t]).join(' / ') || p.flags, row: p }));
      choices.push({ label: '$(edit) Ввести SSID вручную', action: 'manual' }, { label: '$(settings-gear) Открыть настройки Wi‑Fi устройства', action: 'settings' });
      if (caps.scan && caps.scanResults && scan === 0) choices.unshift({ label: '$(refresh) Обновить сканирование', action: 'scan' });
      selected = await vscode.window.showQuickPick(choices, { title: 'Подключить Wi‑Fi · ' + serial, matchOnDescription: true, matchOnDetail: true });
      if (!selected) return;
      if (selected.action !== 'scan') break;
    }
    if (selected.action === 'settings') return openSettings('wifi', serial);
    const ssid = selected.row?.ssid ?? await input('Введите точный SSID сети', '', validator(validateSsid));
    if (ssid === undefined) return;
    const types = selected.row ? selected.row.types.filter(t => caps.types.includes(t)) : caps.types;
    if (!types.length) {
      if (await vscode.window.showInformationMessage('Для этой сети нужен тип защиты, который ADB не объявляет. Используйте настройки устройства.', 'Открыть настройки Wi‑Fi') === 'Открыть настройки Wi‑Fi') return openSettings('wifi', serial);
      return;
    }
    const security = types.length === 1 ? { type: types[0] } : await vscode.window.showQuickPick(types.map(type => ({ label: WIFI_TYPES[type], type })), { title: 'Защита Wi‑Fi · ' + ssid });
    if (!security) return;
    let hidden = false;
    if (selected.action === 'manual' && caps.hidden) {
      const option = await vscode.window.showQuickPick([{ label: 'Обычная сеть', hidden: false }, { label: 'Скрытый SSID', hidden: true }], { title: 'Видимость сети Wi‑Fi' });
      if (!option) return;
      hidden = option.hidden;
    }
    let password;
    if (security.type === 'wpa2' || security.type === 'wpa3') {
      password = await vscode.window.showInputBox({ title: 'Пароль Wi‑Fi · ' + ssid, password: true, ignoreFocusOut: true, validateInput: validator(validateWifiPassword) });
      if (password === undefined) return;
    }
    if (!await networkTransition(serial, 'Подключить Wi‑Fi «' + ssid + '»')) return;
    try {
      const result = await progress('ADB: подключение к Wi‑Fi', () => network.connectWifi(serial, caps, { ssid, type: security.type, password, hidden }));
      log('Wi‑Fi · ' + serial + ': ' + (result.state === 'connected' ? 'подключение к выбранному SSID подтверждено' : result.reason));
      if (result.state === 'connected') vscode.window.showInformationMessage('Устройство подключено к Wi‑Fi «' + ssid + '».');
      else vscode.window.showInformationMessage(result.reason);
      await refreshDevices(); return result;
    } catch (error) {
      if (error.code !== 'UNAVAILABLE') throw error;
      if (await vscode.window.showWarningMessage(error.message, 'Открыть настройки Wi‑Fi') === 'Открыть настройки Wi‑Fi') return openSettings('wifi', serial);
    }
  }
  async function wifiToggle() {
    const serial = await requireDevice(); if (!serial) return;
    const selected = await vscode.window.showQuickPick([{ label: 'Включить Wi‑Fi', on: true }, { label: 'Выключить Wi‑Fi', on: false }], { title: 'Состояние Wi‑Fi' });
    if (!selected || !await networkTransition(serial, selected.label)) return;
    const caps = await network.wifiCapabilities(serial);
    const result = await network.wifiToggle(serial, caps, selected.on);
    if (result.state === 'verified') vscode.window.showInformationMessage(selected.on ? 'Wi‑Fi включён.' : 'Wi‑Fi выключен.');
    else vscode.window.showInformationMessage(result.reason);
    await refreshDevices(); return result;
  }
  async function wifiScan() {
    const serial = await requireDevice(); if (!serial) return;
    const caps = await network.wifiCapabilities(serial);
    if (!caps.scanResults) throw new Error('Прошивка не объявляет список сканирования ADB. Откройте настройки Wi‑Fi на устройстве.');
    const devices = await progress('ADB: сканирование Wi‑Fi', () => network.wifiScan(serial, caps, true));
    return showText('Видимые сети Wi‑Fi · ' + serial, devices.map(p => `${p.ssid} · ${p.signal} dBm · ${p.frequency} МГц · ${p.types.map(t => WIFI_TYPES[t]).join(' / ') || p.flags}`).join('\n') || 'Список пуст. Проверьте, включён ли Wi‑Fi; Android может ограничивать частоту сканирования.');
  }
  async function networkInfo(scope) {
    const serial = await requireDevice(); if (!serial) return;
    const result = await progress('ADB: чтение параметров сети', () => network.info(serial, scope));
    return showText((scope === 'wifi' ? 'Wi‑Fi' : 'Ethernet / LAN') + ' · ' + serial, result);
  }
  async function lanAccess(allowMenu) {
    return vscode.window.showQuickPick([
      { label: 'Обычный ADB shell', description: 'Права определяет прошивка', su: false },
      { label: 'Использовать существующий su', description: 'Только уже настроенный root', su: true },
      ...(allowMenu ? [{ label: 'Подготовить параметры для меню устройства', description: 'Ввод вручную в настройках производителя', menu: true }] : [])
    ], { title: 'Способ настройки Ethernet' });
  }
  async function lanPlan(before = {}) {
    const options = [{ label: 'DHCP — получать адрес автоматически', mode: 'DHCP' }, { label: 'Статический IPv4 — свой адрес, маска, шлюз, DNS', mode: 'STATIC' }];
    if (before.mode === 'STATIC') options.reverse();
    const selected = await vscode.window.showQuickPick(options, { title: 'Режим Ethernet / LAN', placeHolder: before.mode ? 'Текущая конфигурация: ' + before.mode : undefined });
    if (!selected) return;
    if (selected.mode === 'DHCP') return { mode: 'DHCP' };
    const ip = await input('IPv4-адрес устройства', before.ip || '', validator(hostV4)); if (ip === undefined) return;
    const prefix = await input('Префикс или маска, например 24 или 255.255.255.0', String(before.prefix ?? 24), validator(prefixLength)); if (prefix === undefined) return;
    const gateway = await input('IPv4-шлюз; можно оставить пустым', before.gateway || '', validator(v => { if (v.trim()) hostV4(v); })); if (gateway === undefined) return;
    const dns = await input('DNS через запятую; можно оставить пустым', (before.dns || []).join(', '), validator(parseDns)); if (dns === undefined) return;
    return ethernetConfig({ mode: 'STATIC', ip, prefix, gateway: gateway.trim(), dns });
  }
  async function manualLan(serial, plan) {
    if (plan) {
      const text = plan.mode === 'DHCP' ? 'Режим IP: DHCP (автоматически)' : [
        'Режим IP: Статический', 'IP: ' + plan.ip, 'Длина префикса: ' + plan.prefix, 'Маска: ' + dottedMask(plan.prefix),
        'Шлюз: ' + (plan.gateway || 'пусто'), 'DNS: ' + (plan.dns.join(', ') || 'пусто')
      ].join('\n');
      await showText('Параметры для ручного ввода Ethernet', text + '\n\nВведите эти значения в меню устройства и нажмите «Сохранить».');
    }
    return openSettings('lan', serial);
  }
  function reportLan(result, serial, iface) {
    if (result.backup) log('Снимок Ethernet до изменения: ' + result.backup);
    const addresses = result.link?.readable ? result.link.addresses.join(', ') || 'адрес ещё не назначен' : 'адрес не проверен';
    if (result.state === 'verified') vscode.window.showInformationMessage(`Параметры ${iface} подтверждены чтением: ${result.configured.mode}. Сейчас: ${addresses}.`);
    else if (result.state === 'unchanged') vscode.window.showInformationMessage(`У ${iface} уже задан этот режим. Сейчас: ${addresses}.`);
    else vscode.window.showWarningMessage(result.reason);
    log('Ethernet · ' + serial + ' · ' + iface + ': ' + result.state + ' · ' + addresses);
  }
  async function lanConfigure() {
    const serial = await requireDevice(); if (!serial) return;
    const access = await lanAccess(true); if (!access) return;
    if (access.menu) { const plan = await lanPlan(); if (plan) return manualLan(serial, plan); return; }
    let plan;
    try {
      return await network.withLan(serial, access.su, async handle => {
        const info = await handle.list();
        if (!info.interfaces.length || !info.setterPresent) throw Object.assign(new Error('Прошивка не предоставила доступный для настройки Ethernet-интерфейс.'), { code: 'UNAVAILABLE' });
        const iface = info.interfaces.length === 1 ? info.interfaces[0] : await vscode.window.showQuickPick(info.interfaces, { title: 'Интерфейс Ethernet' });
        if (!iface) return;
        const before = await handle.read(iface);
        plan = await lanPlan(before); if (!plan) return;
        const title = plan.mode === 'DHCP' ? 'Переключить ' + iface + ' на DHCP' : 'Задать ' + iface + ' адрес ' + plan.ip + '/' + plan.prefix;
        if (!await networkTransition(serial, title)) return;
        const result = await progress('ADB: настройка Ethernet · ' + iface, () => network.applyEthernet(handle, iface, plan));
        reportLan(result, serial, iface); await refreshDevices(); return result;
      });
    } catch (error) {
      if (error.backup) log('Предыдущие параметры Ethernet: ' + error.backup);
      if (!['ACCESS', 'UNAVAILABLE'].includes(error.code)) throw error;
      const choice = await vscode.window.showWarningMessage(error.message, 'Открыть настройки Ethernet');
      if (choice) return manualLan(serial, plan);
    }
  }
  async function lanRestore() {
    const serial = await requireDevice(); if (!serial) return;
    const records = await network.backups();
    if (!records.length) throw new Error('Снимков Ethernet пока нет. Они создаются перед прямым изменением настроек.');
    const pick = await vscode.window.showQuickPick(records.map(record => ({
      label: `${record.iface} · ${record.before.mode}${record.before.ip ? ' · ' + record.before.ip + '/' + record.before.prefix : ''}`,
      description: new Date(record.savedAt).toLocaleString(), detail: record.serial, record
    })), { title: 'Восстановить прежние параметры Ethernet' });
    if (!pick) return;
    const access = await lanAccess(false); if (!access) return;
    const record = pick.record;
    if (!await networkTransition(serial, 'Восстановить параметры Ethernet интерфейса ' + record.iface)) return;
    try {
      return await network.withLan(serial, access.su, async handle => {
        const result = await progress('ADB: восстановление параметров Ethernet', () => network.applyEthernet(handle, record.iface, record.before, record));
        reportLan(result, serial, record.iface); await refreshDevices(); return result;
      });
    } catch (error) { if (error.backup) log('Предыдущие параметры Ethernet: ' + error.backup); throw error; }
  }

  return {
    networkOpenUrl: () => panelUrl(false), networkChooseBrowser: () => panelUrl(true), networkOpenPcUrl: pcUrl,
    networkWifiConnect: wifiConnect, networkWifiScan: wifiScan, networkWifiToggle: wifiToggle,
    networkWifiInfo: () => networkInfo('wifi'), networkWifiSettings: () => openSettings('wifi'),
    networkLanConfigure: lanConfigure, networkLanRestore: lanRestore,
    networkLanInfo: () => networkInfo('lan'), networkLanSettings: () => openSettings('lan')
  };
}
module.exports = { networkHandlers };
