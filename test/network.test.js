'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { AdbClient, quoteShell } = require('../src/adb');
const {
  NetworkService, webUrl, validateSsid, validateWifiPassword, parseWifiHelp, parseScanResults, wifiSsid, wifiCommand,
  prefixLength, dottedMask, parseDns, ethernetConfig, matchingConfig, parseMac, ethernetAddresses
} = require('../src/network');

const ok = (text = '') => ({ code: 0, stdout: text, stderr: '', text });
const errorResult = (text, code = 1) => ({ code, stdout: '', stderr: text, text });
const currentHelp = `Wi-Fi (wifi) commands:
  connect-network <ssid> open|owe|wpa2|wpa3|wep [<passphrase>] [-x]
    -x - Specifies the SSID as hex digits instead of plain text
    -h - Mark the network hidden.
  add-network <ssid> open|owe|wpa2|wpa3|wep
  set-wifi-enabled enabled|disabled
  start-scan
  list-scan-results
  list-networks
  status
`;
const caps = parseWifiHelp(currentHelp);
const staticIp = { mode: 'STATIC', ip: '192.168.70.25', prefix: 24, gateway: '192.168.70.1', dns: ['192.168.70.1', '2001:4860:4860::8888'] };
const helperPath = path.join(__dirname, '..', 'assets', 'ethernet-helper.dex');
async function scratch(t) {
  const parent = path.resolve(process.env.ADB_PANEL_TEST_TMP || os.tmpdir());
  await fs.mkdir(parent, { recursive: true });
  const dir = await fs.mkdtemp(path.join(parent, 'adb-panel-network-'));
  t.after(async () => { assert.equal(path.dirname(dir), parent); assert.ok(path.basename(dir).startsWith('adb-panel-network-')); await fs.rm(dir, { recursive: true, force: true }); });
  return dir;
}

test('Browser accepts LAN HTTP and HTTPS and rejects non-web schemes or inline credentials', () => {
  assert.equal(webUrl('http://192.168.7.20:8080/a?x=5&next=%2Fa#content'), 'http://192.168.7.20:8080/a?x=5&next=%2Fa#content');
  assert.equal(webUrl('https://[fd00::1]/'), 'https://[fd00::1]/');
  for (const bad of ['javascript:alert(1)', 'file:///sdcard/data.txt', 'intent://example.com', 'https://user:pass@example.com/', 'https://example.com\n/uri', '192.168.0.5', 'https:example.com']) assert.throws(() => webUrl(bad), bad);
});
test('Browser picker uses generic scheme handlers and launch pins the Android user and package', async () => {
  const calls = [];
  const network = new NetworkService({ async shell(serial, args, options) {
    calls.push({ serial, args, options });
    if (args.includes('query-activities')) return ok('com.android.chrome/.Target\norg.mozilla.firefox/.App\ncom.android.chrome/.Browser2\n');
    if (args.includes('resolve-activity')) return ok('priority=0 isDefault=true\ncom.android.chrome/.Target\n');
    return ok('Starting: Intent ...\nStatus: ok');
  } });
  const choices = await network.browsers('PANEL', 10, 'http://192.168.0.5/a?token=internal');
  assert.deepEqual(choices, { packages: ['com.android.chrome', 'org.mozilla.firefox'], preferred: 'com.android.chrome' });
  assert.ok(calls.every(call => call.args.includes('http://example.com/') && !call.args.some(x => x.includes('token='))));
  const result = await network.openUrl('PANEL', 10, 'http://192.168.0.5/a?x=1&y=2', choices.preferred);
  assert.deepEqual(calls.at(-1), { serial: 'PANEL', options: { quiet: true, allowFailure: true }, args: ['am', 'start', '-W', '--user', '10', '-a', 'android.intent.action.VIEW', '-c', 'android.intent.category.BROWSABLE', '-d', 'http://192.168.0.5/a?x=1&y=2', '-p', 'com.android.chrome'] });
  assert.equal(result.origin, 'http://192.168.0.5');
});
test('Missing Android browser does not report success or echo the URL from Android errors', async () => {
  const network = new NetworkService({ async shell() { return ok('Error: no activity for https://example.com/?token=hidden'); } });
  await assert.rejects(network.openUrl('SERIAL', 0, 'https://example.com/?token=hidden'), error => /не открыл/.test(error.message) && !error.message.includes('token='));
});
test('Ethernet settings reliably fall back to the general Android network page', async () => {
  const calls = [];
  const network = new NetworkService({ async shell(_serial, args) { calls.push(args); return args.at(-1).includes('ETHERNET_SETTINGS') ? ok('Error: Activity not started') : ok('Status: ok'); } });
  assert.deepEqual(await network.openSettings('PANEL', 'lan'), { target: 'android.settings.WIRELESS_SETTINGS', direct: false });
  assert.equal(calls.length, 2);
});
test('An OEM Ethernet settings component is explicit and validated', async () => {
  const network = new NetworkService({ async shell(_serial, args) { assert.deepEqual(args.slice(-2), ['-n', 'com.vendor.settings/.Ethernet']); return ok('Status: ok'); } });
  assert.equal((await network.openSettings('PANEL', 'lan', 'com.vendor.settings/.Ethernet')).direct, true);
  await assert.rejects(network.openSettings('PANEL', 'lan', 'com.vendor/.Activity; reboot'), /компонент/);
});
test('Wi-Fi discovers firmware capabilities without confusing hexadecimal and hidden SSIDs', () => {
  assert.deepEqual(caps.types, ['open', 'owe', 'wpa2', 'wpa3']); assert.ok(caps.connect && caps.hidden && caps.scan && caps.saved && caps.toggle);
  const legacy = parseWifiHelp('  connect-network <ssid> open|wpa2 [<passphrase>] [-x]\n  -x - Specifies the SSID as hex digits\n  add-suggestion <ssid>\n   -h - Mark the network hidden.\n');
  assert.ok(legacy.connect); assert.equal(legacy.hidden, false);
  assert.equal(parseWifiHelp('Unknown command: help').connect, false);
});
test('Scan selection preserves spaced SSIDs, picks strong BSSID and never maps enterprise to open', () => {
  const results = parseScanResults(`BSSID Frequency RSSI Age SSID Flags
aa:aa:aa:aa:aa:01 2412 -75 1.0 My Lab Wi-Fi           [WPA2-PSK-CCMP][ESS]
aa:aa:aa:aa:aa:02 5200 -40 0.1 My Lab Wi-Fi           [WPA2-PSK-CCMP][ESS]
aa:aa:aa:aa:aa:03 2412 -60 0.1 Enterprise Lab       [WPA2-EAP-CCMP][ESS]
aa:aa:aa:aa:aa:04 5500 -52 0.1 Our OWE               [RSN-OWE-CCMP][ESS]
aa:aa:aa:aa:aa:05 2412 -55 0.1 Guest                  [ESS]
aa:aa:aa:aa:aa:06 2412 -40 0.1                       [ESS]
`);
  assert.deepEqual(results.map(r => [r.ssid, r.types]), [['My Lab Wi-Fi', ['wpa2']], ['Our OWE', ['owe']], ['Guest', ['open']], ['Enterprise Lab', []]]);
  assert.equal(results[0].bssid, 'aa:aa:aa:aa:aa:02');
});
test('Wi-Fi arguments preserve SSID/password literally and gate hidden/security choices', () => {
  const ssid = "Test &'Panel", password = "abc'&$567890";
  assert.deepEqual(wifiCommand(caps, { ssid, password, type: 'wpa3', hidden: true }), ['cmd', 'wifi', 'connect-network', ssid, 'wpa3', password, '-h']);
  assert.deepEqual(wifiCommand(caps, { ssid, type: 'open' }), ['cmd', 'wifi', 'connect-network', ssid, 'open']);
  assert.throws(() => wifiCommand({ ...caps, hidden: false }, { ssid, type: 'open', hidden: true }), /скрытой/);
  assert.throws(() => wifiCommand(caps, { ssid, type: 'enterprise' }), /типом защиты/);
  assert.throws(() => validateSsid('Я'.repeat(17))); assert.equal(validateSsid('Я'.repeat(16)).length, 16);
  assert.throws(() => validateWifiPassword('short')); assert.throws(() => validateWifiPassword('abcde\n123456'));
});
test('Actual local subprocess receives Wi-Fi password only over stdin, never argv or command log', async () => {
  const secret = "Secret '& $;)";
  const logs = [], invocations = [];
  const expected = 'exec ' + wifiCommand(caps, { ssid: 'Lab & TV', type: 'wpa2', password: secret }).map(quoteShell).join(' ') + '\n';
  const client = new AdbClient({ executable: process.execPath, onCommand: s => logs.push(s), spawn(exe, args, options) {
    invocations.push(args);
    const script = args.includes('-T') ? `let data='';process.stdin.on('data',x=>data+=x);process.stdin.on('end',()=>{process.stdout.write(data===${JSON.stringify(expected)}?'Connection initiated':'Connection failed')})` : `console.log('Wifi is connected to "Lab & TV"')`;
    return spawn(exe, ['-e', script], options);
  } });
  const network = new NetworkService(client);
  assert.equal((await network.connectWifi('PANEL', caps, { ssid: 'Lab & TV', type: 'wpa2', password: secret })).state, 'connected');
  assert.deepEqual(invocations[0], ['-s', 'PANEL', 'shell', '-T', 'sh']);
  assert.ok(!JSON.stringify(invocations).includes(secret)); assert.ok(!logs.join('').includes(secret));
});
test('Wi-Fi zero-exit failure does not leak echoed credentials', async () => {
  const password = 'HiddenTestPassword';
  const network = new NetworkService({ async run() { return ok('Connection failed: OEM echoed ' + password); } });
  await assert.rejects(network.connectWifi('PANEL', caps, { ssid: 'Lab', type: 'wpa2', password }), e => e.code === 'UNAVAILABLE' && !e.message.includes(password));
});
test('Wi-Fi ACK is distinct from association, and disconnected transport is not retried', async () => {
  let submissions = 0;
  const network = new NetworkService({ async run() { submissions++; return ok('Connection initiated'); }, async shell() { return ok('Wifi is not connected'); } }, { pause: async () => {} });
  const result = await network.connectWifi('PANEL', caps, { ssid: 'Lab', type: 'open' });
  assert.equal(result.state, 'unverified'); assert.equal(submissions, 1);
  network.client.run = async () => { submissions++; return errorResult('error: device offline'); };
  assert.equal((await network.connectWifi('PANEL', caps, { ssid: 'Lab', type: 'open' })).state, 'unverified');
  assert.equal(submissions, 2);
});
test('Wi-Fi status handles quoted SSIDs, unknown and disconnected state', () => {
  assert.equal(wifiSsid('Wifi is enabled\nWifi is connected to "My AP"\n'), 'My AP');
  assert.equal(wifiSsid('Wifi is connected to <unknown ssid>'), null);
  assert.equal(wifiSsid('Wifi is not connected'), null);
});
test('Wi-Fi toggle uses documented svc fallback when shell service lacks the modern command', async () => {
  const calls = [];
  const network = new NetworkService({ async shell(_s, args) { calls.push(args); return args[0] === 'svc' ? ok('') : ok('Wifi is disabled'); } });
  assert.equal((await network.wifiToggle('PANEL', { toggle: false, status: true }, false)).state, 'verified');
  assert.deepEqual(calls[0], ['svc', 'wifi', 'disable']);
});
test('LAN accepts prefix or contiguous mask and normalizes literal IPv4/IPv6 DNS', () => {
  assert.equal(prefixLength('255.255.254.0'), 23); assert.equal(prefixLength('/23'), 23);
  assert.equal(dottedMask(23), '255.255.254.0'); assert.equal(dottedMask(0), '0.0.0.0');
  assert.deepEqual(parseDns('8.8.8.8, 2001:4860:4860:0:0:0:0:8888'), ['8.8.8.8', '2001:4860:4860::8888']);
  assert.throws(() => prefixLength('255.0.255.0')); assert.throws(() => parseDns('lookup.example.test'));
});
test('LAN rejects invalid hosts, gateway equal to IP, and network/broadcast addresses', () => {
  for (const ip of ['192.168.70.0', '192.168.70.255', '127.0.0.1', '999.11.11.11; cmd', '192.168.70.1']) assert.throws(() => ethernetConfig({ ...staticIp, ip }), ip);
  assert.deepEqual(ethernetConfig({ mode: 'DHCP', ip: 'ignored' }), { mode: 'DHCP' });
  assert.equal(ethernetConfig({ ...staticIp, ip: '192.168.70.0', prefix: 31 }).prefix, 31);
  assert.ok(matchingConfig(staticIp, { ...staticIp, dns: ['192.168.70.1', '2001:4860:4860:0:0:0:0:8888'], domains: 'existing.local' }));
  assert.ok(!matchingConfig({ ...staticIp, domains: '' }, { ...staticIp, domains: 'existing.local' }));
});
test('LAN detects link MAC and current IPv4 separately from the configuration DTO', () => {
  assert.equal(parseMac('2: eth0: ... link/ether 8A:10:BB:01:2F:12 brd ...'), '8a:10:bb:01:2f:12');
  assert.equal(parseMac('link/ether 02:00:00:00:00:00'), null);
  assert.deepEqual(ethernetAddresses('2: eth0 inet 192.168.1.2/24 scope global\n inet6 fe80::1/64'), ['192.168.1.2/24']);
});
test('Bundled LAN helper uploads a unique verified DEX, uses existing rights, and cleans up on failure', async () => {
  const calls = [];
  const client = {
    async run(args, opts) { calls.push({ args, serial: opts.serial }); return ok(); },
    async shell(serial, args) {
      calls.push({ args, serial });
      if (args.includes('app_process')) return { ...ok('ADB_PANEL_LAN {"ok":false,"error":"ACCESS","reason":"SecurityException"}'), code: 2 };
      return ok();
    }
  };
  const network = new NetworkService(client, { helperPath });
  await assert.rejects(network.withLan('PANEL', false, handle => handle.list()), e => e.code === 'ACCESS');
  const remote = calls[0].args[2];
  assert.match(remote, /^\/data\/local\/tmp\/adb-panel-lan-[a-f0-9]+\.dex$/);
  assert.deepEqual(calls[1].args, ['chmod', '444', remote]);
  assert.deepEqual(calls.at(-1).args, ['rm', '-f', remote]);
  assert.ok(calls.every(c => c.serial === 'PANEL' && !c.args.includes('su') && !c.args.includes('root')));
  assert.equal(network.lanBusy.size, 0);
});
test('Explicit su stays inside the Ethernet helper command and concurrent workflows are refused', async () => {
  const calls = [];
  const client = { async run() { return ok(); }, async shell(s, args) {
    calls.push({ s, args });
    return args[0] === 'su' ? ok('ADB_PANEL_LAN {"ok":true,"interfaces":["eth0","bad ; reboot"],"setterPresent":true}') : ok();
  } };
  const network = new NetworkService(client, { helperPath });
  const active = network.withLan('PANEL', true, async handle => { assert.deepEqual((await handle.list()).interfaces, ['eth0']); });
  await assert.rejects(network.withLan('PANEL', true, () => {}), /уже открыта/);
  await active;
  assert.ok(calls.some(c => c.args[0] === 'su' && c.args[2].includes("'app_process'")));
  assert.equal(calls.at(-1).args[0], 'rm');
});
async function lanFixture(t, mode = { mode: 'DHCP' }) {
  const dir = await scratch(t), history = [], fixture = { current: mode, mac: '8a:10:bb:01:2f:12', addresses: '2: eth0 inet 192.168.70.25/24 scope global' };
  const network = new NetworkService({ async shell(_s, args) { return ok(args.includes('link') ? 'link/ether ' + fixture.mac : fixture.addresses); } }, { snapshotDirectory: dir, pause: async () => {} });
  const handle = {
    serial: 'PANEL', async read() { history.push('read'); return { ...fixture.current, setterPresent: true }; },
    async submit(_iface, desired) { assert.ok((await fs.readdir(dir)).some(f => f.endsWith('.json')), 'Mutation without backup'); history.push('submit'); fixture.current = desired; return { submitted: true }; }
  };
  return { network, handle, fixture, dir, history };
}
test('LAN verifies persisted static settings and keeps a DHCP snapshot before the mutation', async t => {
  const { network, handle, history } = await lanFixture(t);
  const result = await network.applyEthernet(handle, 'eth0', staticIp);
  assert.equal(result.state, 'verified'); assert.deepEqual(result.link.addresses, ['192.168.70.25/24']);
  assert.deepEqual(history, ['read', 'submit', 'read']);
  assert.deepEqual(JSON.parse(await fs.readFile(result.backup, 'utf8')).before, { mode: 'DHCP' });
  assert.equal((await network.backups()).length, 1);
});
test('LAN config readback can be confirmed while the link has no IP address', async t => {
  const { network, handle, fixture } = await lanFixture(t, staticIp); fixture.addresses = '';
  const result = await network.applyEthernet(handle, 'eth0', { mode: 'DHCP' });
  assert.equal(result.state, 'verified'); assert.deepEqual(result.link, { readable: true, addresses: [] });
});
test('LAN loss of ADB retains the snapshot and is reported as unverified, with no second write', async t => {
  const { network, handle } = await lanFixture(t); let calls = 0;
  handle.submit = async () => { calls++; throw Object.assign(new Error('ADB disconnected'), { code: 'DISCONNECTED' }); };
  const result = await network.applyEthernet(handle, 'eth0', staticIp);
  assert.equal(result.state, 'unverified'); assert.equal(calls, 1);
  assert.deepEqual(JSON.parse(await fs.readFile(result.backup, 'utf8')).before, { mode: 'DHCP' });
});
test('LAN does not claim success if readback does not match the submitted mode', async t => {
  const { network, handle } = await lanFixture(t); handle.submit = async () => ({ submitted: true });
  const result = await network.applyEthernet(handle, 'eth0', staticIp);
  assert.equal(result.state, 'unverified'); assert.equal(result.configured.mode, 'DHCP');
});
test('LAN restore across reconnect requires matching MAC and selected Ethernet port', async t => {
  const { network, handle, history } = await lanFixture(t, staticIp);
  const snapshot = { serial: '192.168.70.1:5555', iface: 'eth0', mac: '8a:10:bb:01:2f:12', before: { mode: 'DHCP' } };
  await assert.rejects(network.applyEthernet(handle, 'eth0', snapshot.before, { ...snapshot, mac: '8a:ff:bb:01:2f:12' }), /другому/);
  await assert.rejects(network.applyEthernet(handle, 'eth0', snapshot.before, { ...snapshot, mac: null }), /другому/);
  assert.ok(!history.includes('submit'));
  assert.equal((await network.applyEthernet(handle, 'eth0', snapshot.before, snapshot)).state, 'verified');
});
test('LAN does not apply when the prior config is unreadable or there is no setter', async t => {
  const { network, handle, history, dir } = await lanFixture(t, { mode: 'UNASSIGNED' });
  await assert.rejects(network.applyEthernet(handle, 'eth0', staticIp), /режимы/);
  handle.read = async () => ({ mode: 'DHCP', setterPresent: false });
  await assert.rejects(network.applyEthernet(handle, 'eth0', staticIp), /только чтение/);
  assert.ok(!history.includes('submit')); assert.deepEqual(await fs.readdir(dir), []);
});
