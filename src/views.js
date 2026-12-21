'use strict';
const vscode = require('vscode');
const { entries } = require('./catalog');
const { groups } = require('./studio-catalog');
const { support } = require('./capabilities');
const { accessFor, syntaxFor } = require('./catalog-support');

class Tree {
  constructor() { this.emitter = new vscode.EventEmitter(); this.onDidChangeTreeData = this.emitter.event; }
  refresh() { this.emitter.fire(); }
  dispose() { this.emitter.dispose(); }
  getTreeItem(node) {
    const item = new vscode.TreeItem(node.label, node.children || node.directory ? (node.expanded ? vscode.TreeItemCollapsibleState.Expanded : vscode.TreeItemCollapsibleState.Collapsed) : vscode.TreeItemCollapsibleState.None);
    item.id = node.id;
    item.description = node.description;
    item.tooltip = node.tooltip;
    item.contextValue = node.contextValue;
    if (node.icon) item.iconPath = new vscode.ThemeIcon(node.icon);
    if (node.command) item.command = node.command;
    return item;
  }
}
class DevicesView extends Tree {
  constructor(state) { super(); this.state = state; }
  getChildren(node) {
    if (node) return node.children || [];
    const devices = this.state.devices.map(d => ({ id: 'device:' + d.serial, label: this.state.names?.[d.serial]?.name || d.model || d.serial,
      description: (d.serial === this.state.serial ? '✓ ' : '') + (d.model ? d.serial + ' · ' : '') + d.state,
      tooltip: `${[this.state.names?.[d.serial]?.name,this.state.names?.[d.serial]?.group,this.state.names?.[d.serial]?.note].filter(Boolean).join(' · ')}\n${d.serial}\n${d.state}\n${d.network ? 'Сеть' : 'USB / локальный транспорт'}`,
      icon: d.state === 'device' ? (d.network ? 'radio-tower' : 'plug') : 'warning',
      contextValue: d.network ? 'adbNetworkDevice' : 'adbUsbDevice', serial: d.serial,
      command: { command: 'adbPanel.selectDevice', title: 'Выбрать', arguments: [d] } }));
    const saved = (this.state.recent || []).filter(r => !this.state.devices.some(d => d.serial === r.address && d.state === 'device'));
    if (saved.length) devices.push({ id: 'recent', label: 'Недавние подключения', icon: 'history', expanded: true,
      children: saved.map(r => ({ id: 'recent:' + r.address, label: this.state.names[r.address]?.name || r.model || r.address,
        description: r.model || this.state.names[r.address]?.name ? r.address : '', icon: 'plug', tooltip: 'Подключить ' + r.address,
        command: { command: 'adbPanel.recentConnections', title: 'Подключить', arguments: [r.address] } })) });
    return devices;
  }
}
class StudioView extends Tree {
  getChildren(node) {
    if (node) return node.children || [];
    return groups.map(([id,label,icon,actions])=>({id,label,icon,expanded:id==='control',children:actions.map(([key,title,symbol])=>({
      id:'tool:'+key,label:title,icon:symbol,command:{command:'adbPanel.'+key,title}
    }))}));
  }
}
class ActionsView extends Tree {
  getChildren(node) {
    if (node) return node.children || [];
    const group = (id, label, icon, rows) => ({ id, label, icon, children: rows.map(([title, command, symbol]) => ({ id: command, label: title, icon: symbol || 'play', command: { command, title } })) });
    return [
      group('screen', 'Экран 4K / Full HD / DPI', 'device-desktop', [
        ['Посмотреть параметры экрана', 'adbPanel.displayInfo', 'info'], ['Изменить / проверить по таймеру', 'adbPanel.displayChange', 'edit'],
        ['Восстановить прежние параметры', 'adbPanel.displayRestore', 'history'], ['Сбросить размер и DPI', 'adbPanel.displayReset', 'discard']]),
      group('locale', 'Язык, страна и локаль', 'globe', [
        ['Языки, регион и время', 'adbPanel.localeInfo', 'info'],
        ['Открыть настройки языка Android', 'adbPanel.localeSettings', 'settings-gear'],
        ['Сменить системный язык и регион', 'adbPanel.localeChange', 'edit'],
        ['Сменить только страну основной локали', 'adbPanel.localeRegion', 'globe'],
        ['Вернуть предыдущие локали', 'adbPanel.localeRestore', 'history'],
        ['Все команды раздела', 'adbPanel.localeCatalog', 'search']]),
      group('apps', 'Приложения', 'extensions', [
        ['Установить / обновить APK', 'adbPanel.installApk', 'add'], ['Загрузить список приложений', 'adbPanel.refreshApps', 'refresh'],
        ['Выбрать Android-пользователя', 'adbPanel.selectUser', 'account'], ['Экспорт CSV / JSON', 'adbPanel.exportApps', 'export']]),
      group('diagnostics', 'Диагностика и команды', 'pulse', [
        ['Скриншот PNG', 'adbPanel.screenshot', 'device-camera'], ['Собрать диагностику', 'adbPanel.diagnostics', 'archive'],
        ['Запустить logcat', 'adbPanel.logcat', 'output'], ['Остановить logcat', 'adbPanel.stopLogcat', 'debug-stop'],
        ['Выполнить свою shell-команду', 'adbPanel.shell', 'terminal'], ['Поиск команды', 'adbPanel.searchCatalog', 'search'],
        ['Журнал ADB', 'adbPanel.showOutput', 'output'], ['Открыть справочник', 'adbPanel.openGuide', 'book']])
    ];
  }
}
class ResolutionView extends Tree {
  constructor(state) { super(); this.state = state; }
  getChildren(node) {
    if (node) return node.children || [];
    const action = (label, command, argument, icon = 'play') => ({ id: command + ':' + (argument || ''), label, icon, command: { command, title: label, arguments: argument ? [argument] : [] } });
    const session = this.state.resolution;
    if (!session) return [action('Начать в рабочем режиме 4K', 'adbPanel.resolutionStart', null, 'record'), action('Открыть сохранённую сессию', 'adbPanel.resolutionOpenSession', null, 'folder-opened')];
    const active = session.model.status === 'active' && !session.review;
    const rows = [{ id: 'resolution-info', label: session.model.serial, description: session.busy ? 'сбор снимка…' : active ? 'логи записываются' : 'просмотр', icon: active ? 'record' : 'archive', tooltip: session.directory }];
    if (active) rows.push(action('Отметить момент переключения / симптома', 'adbPanel.resolutionMark', null, 'bookmark'), action('Снять проблемный Full HD', 'adbPanel.resolutionCapture', 'fhd', 'device-camera'), action('Снять возврат в рабочий 4K', 'adbPanel.resolutionCapture', 'return-4k', 'device-camera'));
    rows.push({ id: 'resolution-stages', label: 'Снимки этапов', description: String(session.model.stages.length), icon: 'layers', children: session.model.stages.map(stage => ({ id: 'stage:' + stage.id, label: stage.title, description: stage.status, tooltip: stage.startedAt, icon: stage.status === 'captured' ? 'check' : 'warning', command: { command: 'adbPanel.resolutionObserve', title: 'Наблюдения', arguments: [stage.id] } })) });
    rows.push(action('Добавить наблюдения / проверить скриншот', 'adbPanel.resolutionObserve', null, 'eye'), action('Приложить фото физической матрицы', 'adbPanel.resolutionPhoto', null, 'device-camera'), action('Сравнить дампы 4K ↔ Full HD', 'adbPanel.resolutionCompare', null, 'diff'), action('Открыть сравнительный отчёт', 'adbPanel.resolutionOpenReport', null, 'book'));
    if (active) rows.push(action('Завершить запись и сохранить ZIP', 'adbPanel.resolutionFinish', null, 'debug-stop'));
    else rows.push(action('Экспортировать ZIP', 'adbPanel.resolutionExport', null, 'export'), action('Начать новую сессию', 'adbPanel.resolutionStart', null, 'record'));
    rows.push(action('Открыть другую сессию', 'adbPanel.resolutionOpenSession', null, 'folder-opened'));
    return rows;
  }
}
class NetworkView extends Tree {
  getChildren(node) {
    if (node) return node.children || [];
    const group = (id, label, icon, rows) => ({ id, label, icon, expanded: true, children: rows.map(([name, title, symbol]) => ({ id: name, label: title, icon: symbol, command: { command: 'adbPanel.' + name, title } })) });
    return [
      group('network-browser', 'Ссылки', 'globe', [
        ['networkOpenUrl', 'Открыть ссылку на устройстве', 'link-external'], ['networkChooseBrowser', 'Выбрать браузер на устройстве', 'browser'],
        ['networkOpenPcUrl', 'Открыть ссылку на ПК', 'device-desktop']]),
      group('network-wifi', 'Wi‑Fi', 'radio-tower', [
        ['networkWifiConnect', 'Подключить к Wi‑Fi', 'plug'], ['networkWifiScan', 'Найти сети', 'search'], ['networkWifiToggle', 'Включить / выключить Wi‑Fi', 'debug-disconnect'],
        ['networkWifiInfo', 'Состояние и сохранённые сети', 'info'], ['networkWifiSettings', 'Открыть настройки Wi‑Fi устройства', 'settings-gear']]),
      { id: 'wifi-coexistence', label: 'Wi-Fi при активном Ethernet', icon: 'radio-tower',
        children: entries.filter(e => e.id.startsWith('network-wifi-request') || e.id === 'network-wifi-ip').map(e => ({
          id: 'quick:' + e.id, label: e.title, icon: e.risk ? 'edit' : 'info', tooltip: e.description + '\n' + accessFor(e).hint,
          command: { command: 'adbPanel.catalogAction', title: e.title, arguments: [e] }
        })) },
      group('network-lan', 'Ethernet / LAN', 'circuit-board', [
        ['networkLanConfigure', 'Настроить DHCP / статический IP', 'edit'], ['networkLanInfo', 'Адреса, маршруты и DNS', 'info'],
        ['networkLanRestore', 'Восстановить прежние параметры', 'history'], ['networkLanSettings', 'Открыть настройки Ethernet устройства', 'settings-gear']])
    ];
  }
}
class AppsView extends Tree {
  constructor(state) { super(); this.state = state; }
  getChildren() {
    const filter = this.state.appFilter || { text: '', kind: 'all' };
    return this.state.apps.filter(a => a.package.toLowerCase().includes(filter.text.toLowerCase()) &&
      (filter.kind === 'all' || filter.kind === 'system' && a.system || filter.kind === 'thirdParty' && !a.system || filter.kind === 'disabled' && a.disabled))
      .map(app => ({ id: 'app:' + app.package, label: app.package, description: [app.system ? 'системное' : 'стороннее', app.disabled ? 'отключено' : 'включено'].join(' · '),
        tooltip: `${app.package}\n${app.apkPath}\nAndroid user: ${app.userId}`, icon: app.disabled ? 'circle-slash' : 'package',
        contextValue: 'adbApp', command: { command: 'adbPanel.appActions', title: 'Действия', arguments: [app] } }));
  }
}
class CatalogView extends Tree {
  constructor(state) { super(); this.state = state; }
  commandNode(entry, favorite = false) {
    const state = support(entry,this.state.caps);
    return { id: (favorite ? 'favorite:' : 'catalog:') + entry.id, label: entry.title, description: entry.custom ? 'своя' : [state,accessFor(entry).label].filter(Boolean).join(' · '), icon: state==='проверено'?'pass': entry.kind === 'action' ? 'tools' : entry.risk ? 'warning' : 'terminal',
      tooltip: [entry.description, accessFor(entry).hint, syntaxFor(entry)].filter(Boolean).join('\n\n'),
      command: { command: 'adbPanel.catalogAction', title: entry.title, arguments: [entry] } };
  }
  getChildren(node) {
    if (node) return node.children || [];
    const groups = new Map();
    for (const entry of this.state.catalog) {
      if (!groups.has(entry.category)) groups.set(entry.category, []);
      groups.get(entry.category).push(this.commandNode(entry));
    }
    const favorites = this.state.catalog.filter(c => this.state.favorites.includes(c.id)).map(c => this.commandNode(c, true));
    return [...(favorites.length ? [{ id: 'favorites', label: 'Избранное', icon: 'star-full', children: favorites }] : []),
      ...[...groups.entries()].map(([category, children]) => ({ id: 'category:' + category, label: category, description: String(children.length), icon: 'folder', children }))];
  }
}
class FilesView extends Tree {
  constructor(state, service, reportError) { super(); this.state = state; this.service = service; this.reportError = reportError; }
  async getChildren(node) {
    const serial = this.state.serial;
    if (!this.state.devices.some(d => d.serial === serial && d.state === 'device')) return [];
    if (!node) return [{ id: 'remote:' + serial + ':' + this.state.fileRoot, label: this.state.fileRoot, path: this.state.fileRoot, serial, directory: true, icon: 'folder', contextValue: 'adbRemoteDirectory' }];
    try {
      const entries = await this.service.directory(serial, node.path);
      if (serial !== this.state.serial) return [];
      return entries.map(e => ({ ...e, serial, id: 'remote:' + serial + ':' + e.path, label: e.name, icon: e.directory ? 'folder' : 'file',
        tooltip: e.path, contextValue: e.directory ? 'adbRemoteDirectory' : 'adbRemoteFile',
        command: e.directory ? undefined : { command: 'adbPanel.filePull', title: 'Скачать файл', arguments: [{ ...e, serial }] } }));
    } catch (error) {
      this.reportError(error);
      return [{ id: 'error:' + node.path, label: 'Каталог недоступен: ' + error.message, icon: 'warning' }];
    }
  }
}
module.exports = { StudioView, DevicesView, ActionsView, ResolutionView, NetworkView, AppsView, CatalogView, FilesView };
