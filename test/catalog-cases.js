'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { entries, interpolateArgs } = require('../src/catalog');
const { localeList, withRegion, localeDescription, LocaleService } = require('../src/locale');
const { accessFor, accessNotice, syntaxFor, catalogIssue, timeZone, verificationFor, readValue } = require('../src/catalog-support');
const item = id => entries.find(e => e.id === id);
const helper = path.join(__dirname, '..', 'assets', 'locale-helper.dex');
const response = (text, code = 0) => ({ code, text, stdout: text, stderr: '' });

test('Wi-Fi with LAN exposes connect, toggle, password form, status and per-interface IPv4', () => {
  assert.match(syntaxFor(item('connect')), /adb connect/);
  assert.match(syntaxFor(item('network-action-wifi-enable')), /cmd wifi set-wifi-enabled enabled/);
  const form = item('network-action-wifi-connect');
  assert.equal(form.action, 'adbPanel.networkWifiConnect');
  assert.match(syntaxFor(form), /cmd wifi connect-network <SSID> wpa2 <пароль>/);
  assert.equal(form.args.length, 0);
  assert.match(syntaxFor(item('network-wifi-status')), /cmd wifi status/);
  const ip = item('network-wifi-ip');
  assert.equal(interpolateArgs(ip, { interface: ip.parameters[0].default }).join(' '), 'ip -4 addr show wlan0');
  assert.ok(!new RegExp(ip.parameters[0].pattern).test('wlan0; reboot'));
});

test('Wi-Fi request 0 and deleting a missing override are distinct, panel-wide operations', () => {
  for (const [mode, desired] of [['on', '1'], ['off', '0'], ['reset', 'null']]) {
    const entry = item('network-wifi-request-' + mode);
    assert.equal(entry.risk, 'change');
    assert.equal(entry.access, 'global');
    assert.deepEqual(verificationFor(entry, entry.args), { read: item('network-wifi-request').args, desired });
    assert.equal(entry.args[1], mode === 'reset' ? 'delete' : 'put');
  }
});

test('Readback treats unsupported, missing and malformed settings differently from null or zero', async () => {
  const entry = item('network-wifi-request-on'), check = verificationFor(entry, entry.args);
  const read = text => readValue({ shell: async () => response(text) }, 'usb', check);
  for (const value of ['null', '0', '1']) assert.equal(await read(value + '\n'), value);
  for (const value of ['', 'null\nunknown', 'Unknown setting', 'Permission Denial', '12']) await assert.rejects(read(value));
  assert.equal(verificationFor({ ...entry, custom: true }, entry.args), undefined);
});

test('Localized rights notices and searchable command syntax are available throughout the catalog', () => {
  assert.match(accessNotice, /обычному пользователю/);
  assert.match(accessFor(item('resolution-read-dmesg')).hint, /root/);
  assert.match(accessFor(item('locale-app-get')).label, /13/);
  assert.match(accessFor(item('locale-change')).hint, /пользователь 0/);
  assert.match(accessFor(item('locale-preferences')).label, /14/);
  for (const entry of entries) {
    assert.ok(accessFor(entry).hint);
    if (entry.kind !== 'action') assert.match(syntaxFor(entry), /^adb /);
    if (entry.verify) assert.ok(verificationFor(entry, entry.args));
  }
});

test('Locale summary labels the primary locale and retains individual device errors', async () => {
  const service = new LocaleService({ shell: async (serial, args) => {
    if (args.includes('system_locales')) {
      assert.equal(args[2], '10');
      return response('zh-Hant-HK,en-US');
    }
    if (args.includes('help')) throw new Error('Service unavailable');
    return response('');
  } });
  const report = await service.info('usb', 10);
  assert.match(report, /Основная локаль .*HK/);
  assert.match(report, /Service unavailable/);
});

test('A successful exit code cannot conceal missing services or permissions', () => {
  for (const text of ['java.lang.SecurityException: denied', 'Permission Denial: requires ...', 'cat: /sys/test: Permission denied',
    'Operation not permitted', 'cmd: Can\'t find service: locale', 'Unknown package: com.example', 'Unknown command: get-app-locales',
    'Error: Activity not started', 'Exception occurred while executing set-timezone']) {
    assert.ok(catalogIssue(response(text)), text);
  }
  assert.ok(catalogIssue(response('', 1)));
  assert.equal(catalogIssue(response('Status: ok\nActivity: com.example/.Main')), undefined);
  assert.equal(catalogIssue(response('12-01 20:00:21 W Test: previous SecurityException')), undefined);
});

test('BCP 47 list normalization and language, script, extension and fallback preservation', () => {
  assert.equal(localeList(' RU_ru , en-us '), 'ru-RU,en-US');
  assert.equal(withRegion('zh-Hant-TW-u-nu-latn,en-US', 'hk'), 'zh-Hant-HK-u-nu-latn,en-US');
  assert.equal(withRegion('en-US,en-GB,fr-FR', 'GB'), 'en-GB,fr-FR');
  assert.equal(withRegion('es', '419'), 'es-419');
  assert.match(localeDescription('ru-RU,en-US'), /RU/);
  for (const value of ['und', '', 'ru,', 'ru_ru,ru-RU', 'x', 'en;reboot', 'en-US && id', 'ru-RU,,de-DE']) assert.throws(() => localeList(value));
  for (const value of ['ZZ', 'United States', '-RU', '', 'RU;id', '1234']) assert.throws(() => withRegion('ru', value));
});

test('Time zone checks and format reset use the expected scope', () => {
  assert.equal(timeZone(' Europe/Moscow '), 'Europe/Moscow');
  for (const value of ['World/Invalid', 'Europe/Moscow; id', '', '+01:00']) assert.throws(() => timeZone(value));
  const zone = item('locale-zone-set');
  assert.deepEqual(verificationFor(zone, interpolateArgs(zone, { zone: 'Asia/Almaty' })),
    { read: ['getprop', 'persist.sys.timezone'], desired: 'Asia/Almaty' });
  const clock = item('locale-clock-auto');
  assert.deepEqual(verificationFor(clock, interpolateArgs(clock, { user: 10 })),
    { read: ['settings', '--user', '10', 'get', 'system', 'time_12_24'], desired: 'null' });
});

test('App locales set and reset stay in the selected Android profile and parse empty lists', async () => {
  const values = { package: 'com.example.player', user: 10, locales: 'ru-RU,en-US' };
  for (const mode of ['set', 'reset']) {
    const e = item('locale-app-' + mode), args = interpolateArgs(e, values);
    const check = verificationFor(e, args);
    assert.deepEqual(check.read, interpolateArgs(item('locale-app-get'), values));
    assert.equal(check.desired, mode === 'set' ? values.locales : '');
    assert.equal(args.includes('--locales'), mode === 'set');
    const client = { shell: async (s, a) => {
      assert.equal(s, 'usb');
      assert.deepEqual(a, ['cmd', 'locale', 'get-app-locales', 'com.example.player', '--user', '10']);
      return response('Locales for com.example.player for user 10 are [' + check.desired.replace(',', ', ') + ']');
    } };
    assert.equal(await readValue(client, 'usb', check), check.desired);
    for (const bad of ['Unknown package com.example.player', 'Permission denied', 'unknown output']) {
      await assert.rejects(readValue({ shell: async () => response(bad) }, 'usb', check));
    }
  }
});

function fake(mode) {
  let current = 'en-US';
  const history = [], calls = [];
  const client = {
    async run(args, options) {
      assert.equal(options.serial, 'usb');
      assert.deepEqual(args.slice(0, 2), ['push', helper]);
      assert.match(args[2], /^\/data\/local\/tmp\/adb-panel-locale-[a-f0-9]{16}\.dex$/);
      calls.push(args);
    },
    async shell(serial, args) {
      assert.equal(serial, 'usb');
      calls.push(args);
      if (['chmod', 'rm'].includes(args[0])) return response('');
      assert.deepEqual(args.slice(0, 5), ['env', 'CLASSPATH=' + calls[0][2], 'app_process', '/system/bin', 'adbpanel.LocaleCtl']);
      if (args[5] === 'get') {
        if (mode === 'offline' && current !== 'en-US') throw new Error('device offline');
        return response('ADB_PANEL_LOCALE OK ' + current + '\r\n');
      }
      assert.equal(history.at(-1), current);
      assert.equal(args[6], current);
      if (['STALE', 'ACCESS', 'USER', 'UNAVAILABLE'].includes(mode)) return response('ADB_PANEL_LOCALE ' + mode, 2);
      if (mode !== 'ignored') current = args[7];
      return response('ADB_PANEL_LOCALE SUBMITTED');
    }
  };
  const service = new LocaleService(client, helper);
  const change = (choose = () => 'ru-RU,en-US', save = tags => history.push(tags)) => service.change('usb', 0, choose, save);
  return { service, calls, history, change };
}
test('Locale helper is read-only before execution, backed up, re-read, restored and cleaned up', async () => {
  const { calls, history, change } = fake();
  assert.deepEqual(await change(), { before: 'en-US', state: 'verified', current: 'ru-RU,en-US' });
  assert.deepEqual(calls[1], ['chmod', '444', calls[0][2]]);
  assert.deepEqual(calls.at(-1), ['rm', '-f', calls[0][2]]);
  assert.deepEqual(history, ['en-US']);
  const next = fake();
  await next.change();
  next.calls.length = 0;
  assert.equal((await next.change(() => next.history[0])).current, 'en-US');
  assert.deepEqual(next.history, ['en-US', 'ru-RU,en-US']);
});
test('Cancellation, unchanged values, competing actions and failed backup never change the device', async () => {
  const { calls, change, service } = fake();
  await assert.rejects(service.change('usb', 10), { code: 'USER' });
  assert.equal(calls.length, 0);
  assert.equal(await change(async () => { await assert.rejects(change(), /уже открыта/); }), undefined);
  calls.length = 0;
  assert.equal((await change(tags => tags)).state, 'unchanged');
  calls.length = 0;
  await assert.rejects(change(undefined, () => { throw new Error('backup'); }), /backup/);
  assert.equal(calls.at(-1)[0], 'rm');
  assert.ok(!calls.some(c => c[5] === 'set'));
});
test('Permission and stale configuration failures are explicit and always trigger helper removal', async () => {
  for (const code of ['STALE', 'USER', 'ACCESS', 'UNAVAILABLE']) {
    const { change, calls } = fake(code);
    await assert.rejects(change(), { code });
    assert.equal(calls.at(-1)[0], 'rm');
  }
});
test('Ignored or interrupted locale changes are not retried or reported as verified', async () => {
  for (const mode of ['ignored', 'offline']) {
    const { change, calls } = fake(mode);
    assert.equal((await change()).state, 'unverified');
    assert.equal(calls.filter(c => c[5] === 'set').length, 1);
  }
});
