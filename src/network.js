'use strict';
const net = require('node:net');
const path = require('node:path');
const fs = require('node:fs/promises');
const crypto = require('node:crypto');
const { assertShellSuccess, quoteShell } = require('./adb');
const { parseActivities } = require('./parsers');

const VIEW = 'android.intent.action.VIEW';
const BROWSABLE = 'android.intent.category.BROWSABLE';
const WIFI_TYPES = Object.freeze({ open: 'Открытая', owe: 'Enhanced Open / OWE', wpa2: 'WPA2 Personal (PSK)', wpa3: 'WPA3 Personal (SAE)' });
const SETTINGS = Object.freeze({
  wifi: ['android.settings.WIFI_SETTINGS', 'android.settings.WIRELESS_SETTINGS', 'android.settings.SETTINGS'],
  lan: ['android.settings.ETHERNET_SETTINGS', 'android.settings.WIRELESS_SETTINGS', 'android.settings.SETTINGS']
});

function webUrl(value) {
  if (typeof value !== 'string' || /[\x00-\x1f\x7f]/.test(value)) throw new Error('Вставьте одну ссылку HTTP или HTTPS.');
  let url;
  try { url = new URL(value.trim()); } catch { throw new Error('Нужен полный адрес, например http://192.168.1.50:8080/.'); }
  if (!/^https?:\/\//i.test(value.trim()) || !['http:', 'https:'].includes(url.protocol) || !url.hostname) throw new Error('Разрешены ссылки http:// и https://.');
  if (url.username || url.password) throw new Error('Уберите логин и пароль из адреса. Браузер запросит авторизацию, если она нужна.');
  return url.href;
}
function validatePackage(name) {
  if (typeof name !== 'string' || !/^[A-Za-z0-9_]+(?:\.[A-Za-z0-9_]+)*$/.test(name)) throw new Error('Некорректное имя пакета Android.');
  return name;
}
function validateComponent(name) {
  if (!/^[A-Za-z0-9_.]+\/[A-Za-z0-9_.$]+$/.test(name)) throw new Error('Укажите компонент: пакет/.Activity.');
  return name;
}
function validateInterface(name) {
  if (typeof name !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,62}$/.test(name)) throw new Error('Некорректное имя Ethernet-интерфейса.');
  return name;
}
function parseWifiHelp(text) {
  const lines = String(text).split(/\r?\n/);
  const has = (name) => lines.some(line => line.trim().split(/\s+/, 1)[0] === name);
  const i = lines.findIndex(line => /^\s*connect-network\b/.test(line));
  const after = lines.findIndex((line, at) => at > i && /^\s*(?:[a-z]+(?:-[a-z]+)+|status|help)(?:\s|$)/.test(line));
  const block = i < 0 ? '' : lines.slice(i, after < 0 ? undefined : after).join('\n');
  const types = Object.keys(WIFI_TYPES).filter(type => new RegExp(`(?:^|[\\s|'])${type}(?=[\\s|']|$)`, 'i').test(block));
  // -x means a hexadecimal SSID in AOSP, never a hidden SSID.
  const hidden = /(?:^|\n)\s*-h\s*[-–:]?\s*[^\r\n]*\bhidden\b/i.test(block) || /\[-h\]/.test(lines[i] || '');
  return { connect: i >= 0 && types.length > 0, types, hidden, scan: has('start-scan'), scanResults: has('list-scan-results'), saved: has('list-networks'), status: has('status'), toggle: has('set-wifi-enabled') };
}
function wifiTypesFromFlags(flags) {
  const f = flags.toUpperCase();
  if (/WAPI|EAP|WEP|DPP|SUITE-B|PASSPOINT/.test(f)) return [];
  const types = [];
  if (/SAE/.test(f)) types.push('wpa3');
  if (/PSK/.test(f) && /WPA2|WPA3|RSN/.test(f)) types.push('wpa2');
  if (/OWE/.test(f)) types.push('owe');
  if (types.length) return types;
  if (!f || /WPA|RSN|PRIVACY|PSK|SAE/.test(f)) return [];
  // Do not assume newly introduced security flags are open networks.
  const tokens = [...f.matchAll(/\[([^\]]+)\]/g)].map(m => m[1]);
  return tokens.length && tokens.every(t => /^(?:ESS|WPS|IBSS|MFPR|MFPC|HS20|HT|VHT|HE|EHT)$/.test(t)) ? ['open'] : [];
}
function parseScanResults(text) {
  const table = new Map();
  for (const line of String(text).split(/\r?\n/)) {
    const m = /^\s*([0-9a-f]{2}(?::[0-9a-f]{2}){5})\s+(\d+)\s+(-?\d+)\s+\S+\s+(.*)$/i.exec(line);
    if (!m) continue;
    const tail = m[4].trimEnd(), fields = /^(.*?)\s+(\[[^\]]+\](?:\[[^\]]+\])*)$/.exec(tail);
    if (!fields || !fields[1].trim()) continue;
    const ssid = fields[1].trimEnd(), types = wifiTypesFromFlags(fields[2]);
    const item = { ssid, bssid: m[1].toLowerCase(), frequency: +m[2], signal: +m[3], flags: fields[2], types };
    const key = ssid + '\0' + types.join(',');
    if (!table.has(key) || table.get(key).signal < item.signal) table.set(key, item);
  }
  return [...table.values()].sort((a, b) => b.signal - a.signal || a.ssid.localeCompare(b.ssid));
}
function validateSsid(ssid) {
  if (typeof ssid !== 'string' || !ssid.length || Buffer.byteLength(ssid, 'utf8') > 32 || /[\x00-\x1f\x7f]/.test(ssid)) throw new Error('SSID: от 1 до 32 байт UTF‑8, без управляющих символов.');
  return ssid;
}
function validateWifiPassword(password) {
  if (typeof password !== 'string' || /[\x00-\x1f\x7f]/.test(password) || Buffer.byteLength(password, 'utf8') < 8 || Buffer.byteLength(password, 'utf8') > 63) throw new Error('Введите пароль от 8 до 63 байт UTF‑8 без управляющих символов.');
  return password;
}
function wifiCommand(caps, { ssid, type, password, hidden }) {
  validateSsid(ssid);
  if (!caps.connect || !caps.types.includes(type)) throw new Error('Эта прошивка не объявляет прямое подключение с выбранным типом защиты. Откройте настройки Wi‑Fi панели.');
  if (hidden && !caps.hidden) throw new Error('В ADB этой прошивки нет флага скрытой сети. Добавьте её в настройках панели.');
  const args = ['cmd', 'wifi', 'connect-network', ssid, type];
  if (type === 'wpa2' || type === 'wpa3') args.push(validateWifiPassword(password));
  if (hidden) args.push('-h');
  return args;
}
function wifiSsid(text) {
  const match = /^\s*(?:wifi|wi-fi) is connected to\s+([^\r\n]+)$/im.exec(String(text));
  if (!match) return null;
  const ssid = match[1].trim();
  if (ssid === '<unknown ssid>') return null;
  if (ssid.startsWith('"') && ssid.endsWith('"')) {
    try { return JSON.parse(ssid); } catch { return ssid.slice(1, -1); }
  }
  return ssid;
}
function ipv4(value) {
  const s = String(value ?? '').trim();
  if (net.isIP(s) !== 4) throw new Error('Введите IPv4, например 192.168.1.50.');
  return s;
}
function numericV4(ip) { return ip.split('.').reduce((value, part) => (value * 256 + Number(part)) >>> 0, 0); }
function hostV4(value) {
  const ip = ipv4(value), first = +ip.split('.')[0];
  if (first === 0 || first === 127 || first >= 224) throw new Error('Нужен обычный IPv4-адрес интерфейса или шлюза.');
  return ip;
}
function prefixLength(value) {
  const text = String(value ?? '').trim();
  if (/^\/?(?:[0-9]|[12][0-9]|3[0-2])$/.test(text)) return +text.replace(/^\//, '');
  if (net.isIP(text) === 4) {
    const bits = text.split('.').map(x => (+x).toString(2).padStart(8, '0')).join('');
    if (/^1*0*$/.test(bits)) return (bits.match(/1/g) || []).length;
  }
  throw new Error('Введите префикс 0–32 или непрерывную маску, например 255.255.255.0.');
}
function dottedMask(prefix) {
  prefix = prefixLength(prefix);
  const mask = prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0;
  return [24, 16, 8, 0].map(shift => (mask >>> shift) & 255).join('.');
}
function parseDns(input) {
  const values = Array.isArray(input) ? input : String(input ?? '').split(/[\s,;]+/).filter(Boolean);
  if (values.length > 8) throw new Error('Допустимо не более восьми адресов DNS.');
  return values.map(value => {
    const s = String(value).trim();
    if (net.isIP(s) === 4 && s !== '0.0.0.0' && +s.split('.')[0] < 224) return s;
    if (net.isIP(s) === 6 && !s.includes('%')) {
      const canonical = new URL('http://[' + s + ']/').hostname.slice(1, -1);
      if (canonical !== '::' && !canonical.startsWith('ff') && !canonical.startsWith('::ffff:')) return canonical;
    }
    throw new Error('DNS: укажите числовые адреса IPv4/IPv6 через запятую.');
  });
}
function ethernetConfig(input) {
  if (input?.mode === 'DHCP') return { mode: 'DHCP' };
  if (input?.mode !== 'STATIC') throw new Error('Доступные режимы Ethernet: DHCP и STATIC.');
  const ip = hostV4(input.ip), prefix = prefixLength(input.prefix), gateway = input.gateway ? hostV4(input.gateway) : '';
  if (gateway === ip) throw new Error('IP панели и шлюз не могут совпадать.');
  if (prefix <= 30) {
    const mask = numericV4(dottedMask(prefix)), host = (numericV4(ip) & ~mask) >>> 0;
    if (!host || host === (~mask >>> 0)) throw new Error('Для этого префикса адрес совпадает с адресом сети или broadcast.');
  }
  const config = { mode: 'STATIC', ip, prefix, gateway, dns: parseDns(input.dns) };
  if (Object.prototype.hasOwnProperty.call(input, 'domains')) {
    const domains = String(input.domains ?? '');
    if (/[\x00-\x1f\x7f]/.test(domains) || domains.length > 512) throw new Error('Некорректные поисковые домены DNS.');
    config.domains = domains;
  }
  return config;
}
function matchingConfig(a, b) {
  try {
    const x = ethernetConfig(a), y = ethernetConfig(b);
    return x.mode === y.mode && (x.mode === 'DHCP' || x.ip === y.ip && x.prefix === y.prefix && x.gateway === y.gateway
      && x.dns.join(',') === y.dns.join(',') && (!('domains' in x) || x.domains === (y.domains || '')));
  } catch { return false; }
}
function parseMac(text) {
  const mac = /\blink\/ether\s+([0-9a-f]{2}(?::[0-9a-f]{2}){5})\b/i.exec(String(text))?.[1]?.toLowerCase() || null;
  return ['00:00:00:00:00:00', '02:00:00:00:00:00', 'ff:ff:ff:ff:ff:ff'].includes(mac) ? null : mac;
}
function ethernetAddresses(text) {
  return [...String(text).matchAll(/\binet\s+([0-9.]+\/\d+)/g)].map(m => m[1]);
}
function unavailable(message, code = 'UNAVAILABLE') { return Object.assign(new Error(message), { code }); }
function disconnected(text) { return /device .*not found|no devices|device offline|error: closed|connection (?:reset|closed)|device disconnected|transport (?:error|closed)|protocol fault/i.test(String(text)); }
async function exists(file) { try { await fs.access(file); return true; } catch { return false; } }

class NetworkService {
  constructor(client, { helperPath, snapshotDirectory, pause } = {}) {
    this.client = client; this.helperPath = helperPath; this.snapshotDirectory = snapshotDirectory;
    this.pause = pause || (ms => new Promise(resolve => setTimeout(resolve, ms)));
    this.lanBusy = new Set();
  }
  async browsers(serial, userId, value) {
    const neutral = new URL(webUrl(value)).protocol + '//example.com/';
    const options = ['--user', String(userId), '-a', VIEW, '-c', BROWSABLE, '-d', neutral];
    const [all, preferred] = await Promise.all([
      this.client.shell(serial, ['cmd', 'package', 'query-activities', '--components', ...options], { allowFailure: true }),
      this.client.shell(serial, ['cmd', 'package', 'resolve-activity', '--brief', ...options], { allowFailure: true })
    ]);
    const parse = r => parseActivities(r.stdout).map(c => c.split('/')[0]).filter(p => !['android', 'com.android.internal.app'].includes(p));
    const resolved = parse(preferred)[0] || null;
    return { packages: [...new Set([...parse(all), ...parse(preferred)])], preferred: resolved };
  }
  async openUrl(serial, userId, value, packageName) {
    const url = webUrl(value);
    const args = ['am', 'start', '-W', '--user', String(userId), '-a', VIEW, '-c', BROWSABLE, '-d', url];
    if (packageName) args.push('-p', validatePackage(packageName));
    // URL queries may contain session tokens. Do not copy the full URL or Android's echo to the log.
    const result = await this.client.shell(serial, args, { quiet: true, allowFailure: true });
    try { assertShellSuccess(result); } catch { throw new Error('Android не открыл ссылку. Проверьте, что браузер установлен и включён для выбранного пользователя.'); }
    return { origin: new URL(url).origin, packageName: packageName || null };
  }
  async openSettings(serial, kind, component) {
    const attempts = component ? [['-n', validateComponent(component)], ...SETTINGS[kind].map(action => ['-a', action])] : SETTINGS[kind].map(action => ['-a', action]);
    for (let i = 0; i < attempts.length; i++) {
      const result = await this.client.shell(serial, ['am', 'start', '-W', '--user', 'current', ...attempts[i]], { allowFailure: true, timeoutMs: 12000 });
      try { assertShellSuccess(result); return { target: attempts[i][1], direct: i === 0 }; }
      catch { if (disconnected(result.text)) throw new Error('ADB-соединение с панелью потеряно.'); }
    }
    throw unavailable('Прошивка не разрешила открыть сетевые настройки через ADB. Откройте меню настроек на панели.');
  }
  async wifiCapabilities(serial) {
    const r = await this.client.shell(serial, ['cmd', 'wifi', 'help'], { allowFailure: true, timeoutMs: 10000 });
    return parseWifiHelp(r.stdout + '\n' + r.stderr);
  }
  async wifiScan(serial, caps, fresh = false) {
    if (!caps.scanResults) return [];
    if (fresh && caps.scan) {
      await this.client.shell(serial, ['cmd', 'wifi', 'start-scan'], { allowFailure: true, timeoutMs: 10000 });
      await this.pause(1400);
    }
    const result = await this.client.shell(serial, ['cmd', 'wifi', 'list-scan-results'], { allowFailure: true, timeoutMs: 10000 });
    return result.code === 0 ? parseScanResults(result.stdout) : [];
  }
  async wifiToggle(serial, caps, on) {
    const args = caps.toggle ? ['cmd', 'wifi', 'set-wifi-enabled', on ? 'enabled' : 'disabled'] : ['svc', 'wifi', on ? 'enable' : 'disable'];
    const action = await this.client.shell(serial, args, { allowFailure: true, timeoutMs: 12000 });
    if (disconnected(action.text)) return { state: 'unverified', reason: 'ADB-соединение прервалось во время переключения.' };
    assertShellSuccess(action);
    if (caps.status) {
      try {
        const status = await this.client.shell(serial, ['cmd', 'wifi', 'status'], { allowFailure: true, timeoutMs: 5000 });
        if (new RegExp(`^\\s*Wifi is ${on ? 'enabled' : 'disabled'}\\s*$`, 'im').test(status.stdout)) return { state: 'verified' };
      } catch { /* Link may disappear after changing wireless state. */ }
    }
    return { state: 'unverified', reason: 'Команда отправлена. Проверьте состояние Wi‑Fi на панели.' };
  }
  async connectWifi(serial, caps, settings) {
    const args = wifiCommand(caps, settings);
    // Android's cmd wifi accepts a password as a remote command argument. Send it through stdin,
    // never through Windows argv, extension output, or workspace state.
    let result;
    try { result = await this.client.run(['shell', '-T', 'sh'], { serial, input: 'exec ' + args.map(quoteShell).join(' '), quiet: true, allowFailure: true, timeoutMs: 15000 }); }
    catch (error) {
      if (disconnected(error.message) || /не ответил/i.test(error.message)) return { state: 'unverified', reason: 'ADB не ответил после отправки запроса. Проверьте сеть и новый адрес панели.' };
      throw error;
    }
    if (disconnected(result.text)) return { state: 'unverified', reason: 'При смене Wi‑Fi оборвалось ADB-соединение. Проверьте сеть и новый адрес панели.' };
    if (result.code !== 0 || /connection failed|permission denied|securityexception|unknown command|invalid (?:argument|network)|not supported|(?:^|\n)\s*error:/i.test(result.text)) {
      // Some OEM shells echo arguments on error. Never surface their raw output here.
      throw unavailable('Прошивка отклонила подключение. Проверьте SSID, тип защиты и пароль либо откройте настройки Wi‑Fi панели.');
    }
    if (caps.status) {
      for (let i = 0; i < 4; i++) {
        try {
          const current = await this.client.shell(serial, ['cmd', 'wifi', 'status'], { quiet: true, allowFailure: true, timeoutMs: 5000 });
          if (current.code === 0 && wifiSsid(current.stdout) === settings.ssid) return { state: 'connected' };
          if (disconnected(current.text)) break;
        } catch { break; }
        if (i < 3) await this.pause(650);
      }
    }
    return { state: 'unverified', reason: /Connection initiated/i.test(result.text) ? 'Android начал подключение, но связь с выбранным SSID пока не подтверждена.' : 'Команда завершилась без подтверждения подключения. Проверьте Wi‑Fi и IP на панели.' };
  }
  async info(serial, scope) {
    const tasks = [['Интерфейсы и MAC', ['ip', '-o', 'link', 'show']], ['IPv4-адреса', ['ip', '-o', '-4', 'addr', 'show']], ['IPv4-маршруты', ['ip', '-4', 'route', 'show', 'table', 'all']]];
    if (scope === 'wifi') tasks.unshift(['Состояние Wi‑Fi', ['cmd', 'wifi', 'status']], ['Сохранённые сети (без паролей)', ['cmd', 'wifi', 'list-networks']]);
    else tasks.unshift(['Ethernet', ['dumpsys', '-t', '7', 'ethernet']], ['Сети Android: LinkProperties, маршруты и DNS', ['dumpsys', '-t', '7', 'connectivity']]);
    const done = await Promise.allSettled(tasks.map(([, args]) => this.client.shell(serial, args, { allowFailure: true, timeoutMs: 12000 })));
    return tasks.map(([title], i) => title + '\n' + (done[i].status === 'fulfilled' ? done[i].value.text || '(пустой ответ)' : done[i].reason.message)).join('\n\n');
  }
  async mac(serial, iface) {
    validateInterface(iface);
    const result = await this.client.shell(serial, ['ip', '-o', 'link', 'show', 'dev', iface], { allowFailure: true, timeoutMs: 8000 });
    return result.code === 0 ? parseMac(result.stdout) : null;
  }
  async appliedAddresses(serial, iface) {
    const result = await this.client.shell(serial, ['ip', '-o', '-4', 'addr', 'show', 'dev', validateInterface(iface)], { allowFailure: true, timeoutMs: 8000 });
    return { readable: result.code === 0, addresses: ethernetAddresses(result.stdout) };
  }
  async withLan(serial, useSu, operation) {
    if (!serial) throw new Error('Выберите панель.');
    if (this.lanBusy.has(serial)) throw new Error('Для этого устройства уже открыта операция Ethernet.');
    this.lanBusy.add(serial);
    let remote;
    try {
      if (!this.helperPath || !await exists(this.helperPath)) throw unavailable('Модуль LAN отсутствует в пакете. Установите готовый VSIX либо используйте настройки панели.');
      const expected = (await fs.readFile(this.helperPath + '.sha256', 'utf8')).trim().split(/\s+/, 1)[0];
      const binary = await fs.readFile(this.helperPath);
      if (crypto.createHash('sha256').update(binary).digest('hex') !== expected || binary.toString('ascii', 0, 4) !== 'dex\n') throw unavailable('Повреждён локальный модуль LAN. Заново установите расширение.');
      remote = '/data/local/tmp/adb-panel-lan-' + crypto.randomBytes(8).toString('hex') + '.dex';
      await this.client.run(['push', this.helperPath, remote], { serial, timeoutMs: 15000 });
      assertShellSuccess(await this.client.shell(serial, ['chmod', '444', remote], { timeoutMs: 8000 }));
      const execute = async (...args) => {
        const command = ['env', 'CLASSPATH=' + remote, 'app_process', '/system/bin', 'adbpanel.EthernetCtl', ...args];
        const result = await this.client.shell(serial, useSu ? ['su', '-c', command.map(quoteShell).join(' ')] : command, { allowFailure: true, timeoutMs: 12000 });
        const line = result.stdout.split(/\r?\n/).find(s => s.startsWith('ADB_PANEL_LAN '));
        let payload;
        try { if (line) payload = JSON.parse(line.slice('ADB_PANEL_LAN '.length)); } catch { /* Invalid helper output. */ }
        if (!payload) throw unavailable(disconnected(result.text) ? 'ADB-соединение потеряно.' : 'Android не запустил системный интерфейс Ethernet с выбранными правами.', disconnected(result.text) ? 'DISCONNECTED' : 'UNAVAILABLE');
        if (!payload.ok) throw unavailable(payload.error === 'ACCESS' ? 'Системная служба Ethernet отказала в доступе. Используйте настройки панели или уже настроенный su.' : 'Прошивка не поддерживает эту операцию Ethernet: ' + payload.reason, payload.error);
        if (result.code !== 0) throw unavailable('Не удалось подтвердить ответ службы Ethernet.');
        return payload;
      };
      const handle = {
        serial, useSu,
        list: async () => {
          const info = await execute('list');
          return { ...info, interfaces: info.interfaces.filter(n => { try { validateInterface(n); return true; } catch { return false; } }) };
        },
        read: (iface) => execute('get', validateInterface(iface)),
        submit: (iface, input) => {
          const c = ethernetConfig(input); validateInterface(iface);
          if (c.mode === 'DHCP') return execute('dhcp', iface);
          const args = ['static', iface, c.ip, String(c.prefix), c.gateway, c.dns.join(',')];
          if ('domains' in c) args.push(c.domains);
          return execute(...args);
        }
      };
      return await operation(handle);
    } finally {
      try { if (remote) await this.client.shell(serial, ['rm', '-f', remote], { timeoutMs: 5000, allowFailure: true }); } catch { /* Network change can end the ADB connection. */ }
      this.lanBusy.delete(serial);
    }
  }
  async backups() {
    const directory = this.snapshotDirectory;
    if (!directory || !await exists(directory)) return [];
    const found = [];
    for (const name of (await fs.readdir(directory)).filter(n => n.endsWith('.json')).sort().reverse()) {
      try {
        const file = path.join(directory, name), record = JSON.parse(await fs.readFile(file, 'utf8'));
        if (record.schemaVersion !== 1 || typeof record.serial !== 'string') continue;
        validateInterface(record.iface); ethernetConfig(record.before); found.push({ ...record, file });
      } catch { /* Ignore damaged snapshots. */ }
    }
    return found;
  }
  async applyEthernet(handle, iface, input, restore) {
    const desired = ethernetConfig(input), current = await handle.read(iface), before = ethernetConfig(current);
    if (!current.setterPresent) throw unavailable('Служба Ethernet предоставляет только чтение на этой прошивке.');
    const mac = await this.mac(handle.serial, iface).catch(() => null);
    if (restore) {
      if (restore.iface !== iface || (restore.mac ? restore.mac !== mac : restore.serial !== handle.serial)) throw new Error('Снимок относится к другому Ethernet-интерфейсу или панели.');
    }
    if (matchingConfig(desired, before)) return { state: 'unchanged', configured: before, link: await this.appliedAddresses(handle.serial, iface).catch(() => null) };
    await fs.mkdir(this.snapshotDirectory, { recursive: true });
    const savedAt = new Date().toISOString();
    const backup = path.join(this.snapshotDirectory, savedAt.replace(/[:.]/g, '-') + '-' + crypto.randomBytes(4).toString('hex') + '.json');
    await fs.writeFile(backup, JSON.stringify({ schemaVersion: 1, savedAt, serial: handle.serial, iface, mac, before }, null, 2), { encoding: 'utf8', flag: 'wx' });
    try { await handle.submit(iface, desired); }
    catch (error) {
      if (!['ACCESS', 'INPUT'].includes(error.code) && (error.code === 'DISCONNECTED' || disconnected(error.message) || /тайм|не ответил/i.test(error.message))) {
        return { state: 'unverified', backup, reason: 'Связь прервалась до подтверждения. Подключитесь снова и проверьте параметры Ethernet.' };
      }
      error.backup = backup; throw error;
    }
    // Persisted Android configuration and assigned/link IP are distinct observations.
    try {
      const configured = await handle.read(iface);
      if (!matchingConfig(desired, configured)) return { state: 'unverified', backup, configured, reason: 'Служба приняла запрос, но чтение пока не подтвердило новые параметры.' };
      let link = await this.appliedAddresses(handle.serial, iface).catch(() => null);
      if (desired.mode === 'STATIC' && !link?.addresses.includes(desired.ip + '/' + desired.prefix)) {
        await this.pause(1000); link = await this.appliedAddresses(handle.serial, iface).catch(() => null);
      }
      return { state: 'verified', backup, configured, link };
    } catch { return { state: 'unverified', backup, reason: 'Служба приняла запрос, но прочитать состояние после смены адреса не удалось.' }; }
  }
}

module.exports = { NetworkService, WIFI_TYPES, webUrl, validateSsid, validateWifiPassword, parseWifiHelp, parseScanResults, wifiSsid, wifiCommand, wifiTypesFromFlags, prefixLength, dottedMask, parseDns, hostV4, ethernetConfig, matchingConfig, parseMac, validateInterface, validateComponent, ethernetAddresses };
