'use strict';
const { parseEndpoint } = require('./adb');

function endpoint(serial) {
  try {
    return parseEndpoint(serial);
  } catch {
    return '';
  }
}

// Only confirmed TCP transports. USB serials, mDNS service names and pairing codes are excluded.
function remember(list, device) {
  const address = endpoint(device?.serial);
  if (!address || device.state !== 'device') return list;
  const row = { address, model: device.model || '', at: Date.now() };
  return [row, ...list.filter(r => r.address.toLowerCase() !== address.toLowerCase())].slice(0, 8);
}

function recentTools({ context, state, devicesView, connect, setSerial, confirm }) {
  const vscode = require('vscode');
  const store = context.globalState;
  const previous = endpoint(store.get('lastEndpoint', ''));
  state.recent = store
    .get('recentEndpoints', previous ? [{ address: previous, at: 0 }] : [])
    .filter(r => r && endpoint(r.address))
    .slice(0, 8);
  async function save(rows) {
    if (rows === state.recent) return;
    state.recent = rows;
    devicesView.refresh();
    await store.update('recentEndpoints', rows);
    await store.update('lastEndpoint', rows[0]?.address);
  }
  const track = device => save(remember(state.recent, device));
  async function recentConnections(target) {
    const rows = state.recent.map(r => ({
      label: state.names[r.address]?.name || r.model || r.address,
      description: r.address,
      detail: r.at ? new Date(r.at).toLocaleString() : '',
      address: r.address
    }));
    if (!rows.length) return connect();
    const choice =
      rows.find(r => r.address === target) ||
      (await vscode.window.showQuickPick(
        [
          ...rows,
          { label: '$(add) Подключить по другому адресу', id: 'connect' },
          { label: '$(remove) Забыть адрес…', id: 'forget' },
          { label: '$(clear-all) Очистить недавние подключения', id: 'clear' }
        ],
        { title: 'Недавние подключения · ADB', matchOnDescription: true }
      ));
    if (!choice) return;
    if (choice.id === 'connect') return connect();
    if (choice.id === 'clear') {
      if (await confirm('Очистить список адресов в этом профиле VS Code? Текущие соединения сохранятся.', 'Очистить'))
        await save([]);
      return;
    }
    if (choice.id === 'forget') {
      const row = await vscode.window.showQuickPick(rows, {
        title: 'Убрать из недавних подключений',
        matchOnDescription: true
      });
      if (row) await save(state.recent.filter(r => r.address !== row.address));
      return;
    }
    const online = state.devices.find(d => d.serial === choice.address && d.state === 'device');
    if (!online) return connect(choice.address);
    await setSerial(online.serial);
    await track(online);
    return online.serial;
  }
  return { track, recentConnections };
}
module.exports = { endpoint, remember, recentTools };
