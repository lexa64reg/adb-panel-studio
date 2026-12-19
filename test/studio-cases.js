'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs/promises');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');
const { entries } = require('../src/catalog');
const { groups } = require('../src/studio-catalog');
const { probes, inspect, support } = require('../src/capabilities');
const { capture, dimensions, gesture, sendText, validateMacro, scrcpyArgs } = require('../src/remote');
const { safeName, permittedDelete, relativeName, compareFolders, hashLocal } = require('../src/files-plus');
const { parseSample, splitLog, RotatingLog, logLine, followLog } = require('../src/telemetry');
const {
  plan,
  label,
  profileSteps,
  runSteps,
  settingArgs,
  validateStep,
  appVersions,
  safeRead
} = require('../src/profiles');
const ok = (stdout = '', code = 0) => ({ code, stdout, text: stdout, stderr: '' });
const helper = path.join(__dirname, '..', 'assets', 'text-helper.dex');
const image = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64'
);
const tmp = async t => {
  const dir = await fs.mkdtemp(path.join(process.env.ADB_PANEL_TEST_TMP || os.tmpdir(), 'studio-test-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  return dir;
};
test('Device Studio has one extension ID, 538 catalog rows and all 27 new tools', () => {
  const manifest = require('../package.json');
  assert.equal(manifest.displayName, 'ADB Device Studio');
  assert.equal(manifest.publisher + '.' + manifest.name, 'lexa-local.adb-panel-studio');
  assert.equal(entries.length, 538);
  assert.equal(groups.flatMap(g => g[3]).length, 27);
  const a = entries.filter(e => e.kind !== 'action').map(e => [e.kind, ...e.args].join(' '));
  assert.equal(new Set(a).size, a.length);
  for (const entry of entries) {
    for (const p of entry.parameters || [])
      if (p.pattern && p.default) assert.ok(new RegExp(p.pattern).test(p.default), entry.id);
    if (
      entry.kind === 'shell' &&
      /^(?:pm (?:clear|grant|revoke)|settings .*?\b(?:put|delete)\b|cmd display set-|cmd package set-|dumpsys battery (?:unplug|set|reset))/.test(
        entry.args.join(' ')
      )
    )
      assert.ok(entry.risk, entry.id);
  }
});
test('Capture preserves fragmented PNG bytes and targets the correct device', async () => {
  const proc = Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough(), kill() {} });
  const client = {
    children: new Set(),
    executable: 'adb',
    spawn: (exe, args, opts) => {
      assert.equal(opts.shell, false);
      assert.deepEqual(args, ['-s', 'usb', 'exec-out', 'screencap', '-p']);
      return proc;
    }
  };
  const result = capture(client, 'usb');
  proc.stdout.write(image.subarray(0, 21));
  proc.stdout.write(image.subarray(21));
  proc.emit('close', 0);
  assert.deepEqual((await result).png, image);
  assert.equal(client.children.size, 0);
  assert.throws(() => dimensions(image.subarray(0, 22)));
  assert.throws(() => dimensions(Buffer.alloc(100)));
});
test('Capture cancellation kills the child and never returns a stale frame', async () => {
  const proc = Object.assign(new EventEmitter(), {
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    kill() {
      this.killed = true;
    }
  });
  const client = { children: new Set(), executable: 'adb', spawn: () => proc };
  const ctrl = new AbortController();
  const result = capture(client, 'usb', ctrl.signal);
  ctrl.abort();
  await assert.rejects(result);
  assert.ok(proc.killed);
  assert.equal(client.children.size, 0);
});
test('Mouse coordinates scale and clamp at the last pixel on phone and 4K screens', () => {
  const frame = { width: 3840, height: 2160 };
  assert.deepEqual(gesture({ type: 'tap', x: 1, y: 0.5 }, frame), ['input', 'tap', '3839', '1080']);
  assert.deepEqual(
    gesture({ type: 'swipe', x: 0.5, y: 1, to: { x: 0, y: 0 }, ms: 400 }, { width: 1080, height: 2400 }),
    ['input', 'swipe', '540', '2399', '0', '0', '400']
  );
  for (const x of [-1, 1.1, null, NaN, '0.5']) assert.throws(() => gesture({ type: 'tap', x, y: 0.2 }, frame));
  assert.throws(() => gesture({ type: 'tap', x: 0.1, y: 0.3 }));
  assert.deepEqual(gesture({ type: 'key', key: 'HOME' }), ['input', 'keyevent', '3']);
  assert.throws(() => gesture({ type: 'key', key: '__proto__' }));
});
test('Macros cannot run shell commands, inject saved text or exceed the action limit', () => {
  const step = { type: 'key', key: 'HOME', delay: 100 };
  assert.deepEqual(validateMacro([step]), [step]);
  for (const list of [
    [],
    [...Array(201).fill(step)],
    [{ ...step, delay: -1 }],
    [{ ...step, type: 'shell' }],
    [{ ...step, type: 'text' }]
  ])
    assert.throws(() => validateMacro(list));
});
test('ASCII keyboard bypasses clipboard and hides input from command line and logs', async () => {
  const sent = [];
  const client = {
    run: async (args, o) => {
      sent.push({ args, o });
      return ok();
    }
  };
  await sendText(client, 'D', 'teSt 123', helper, () => assert.fail());
  assert.equal(sent[0].o.quiet, true);
  assert.match(sent[0].o.input, /teSt%s123/);
  assert.deepEqual(sent[0].args, ['shell', '-T', 'sh']);
  assert.equal(await sendText(client, 'D', 'кавычки "я"', helper, () => false), false);
  assert.equal(sent.length, 1);
});
test('Unicode and multiline input use private stdin, write-only helper, paste, cleanup', async () => {
  const text = 'Привет, мир!\n一二 👏 %s',
    calls = [];
  const client = {
    run: async (args, o) => {
      calls.push(args);
      if (args[0] === 'push') return ok();
      assert.equal(o.quiet, true);
      assert.equal(Buffer.from(o.input, 'base64').toString(), text);
      return ok('ADB_DEVICE_CLIP_WRITTEN');
    },
    shell: async (s, args) => {
      calls.push(args);
      return ok();
    }
  };
  await sendText(client, 'usb', text, helper, () => true);
  assert.deepEqual(
    calls.map(c => c[0]),
    ['push', 'chmod', 'shell', 'input', 'rm']
  );
  assert.equal(calls.at(-2).at(-1), '279');
  assert.equal(calls.at(-1).at(-1), calls[0].at(-1));
  assert.ok(!JSON.stringify(calls).includes('Привет'));
});
test('Blocked Unicode clipboard never pastes old content', async () => {
  const calls = [];
  const client = {
    run: async a => (a[0] === 'push' ? ok() : ok('Permission denied', 1)),
    shell: async (s, a) => {
      calls.push(a[0]);
      return ok();
    }
  };
  await assert.rejects(sendText(client, 's', 'Ж', helper, () => true));
  assert.deepEqual(calls, ['chmod', 'rm']);
});
test('scrcpy is serial-bound and accepts only known stream settings', () => {
  const args = scrcpyArgs('usb', { size: 1920, fps: 60, mbps: 8, uhid: true, audio: false }, 'file with spaces.mp4');
  for (const value of [
    '--serial=usb',
    '--max-size=1920',
    '--max-fps=60',
    '--video-bit-rate=8M',
    '--keyboard=uhid',
    '--no-audio',
    '--record=file with spaces.mp4'
  ])
    assert.ok(args.includes(value));
  assert.throws(() => scrcpyArgs('', {}));
  assert.throws(() => scrcpyArgs('usb', { size: -1, mbps: 8, fps: 45 }));
});
test('Detection only runs read probes and keeps absent and denied separate', async () => {
  const seen = [];
  const client = {
    shell: async (s, args) => {
      const cmd = args.join(' ');
      seen.push(cmd);
      return ok(
        {
          'getprop ro.build.version.sdk': '30',
          'id -u': '2000',
          'cmd -l': 'wifi\ninput\npackage\ndisplay',
          'wm size': 'Physical size: 720x1280',
          'cmd wifi status': 'Permission denied'
        }[cmd] || ''
      );
    }
  };
  const caps = await inspect(client, 'u');
  assert.equal(seen.length, probes.length);
  assert.ok(!seen.some(s => /\b(?:put|delete|grant|reboot|enable|disable|su|set)\b/.test(s)));
  const state = id =>
    support(
      entries.find(e => e.id === id),
      caps
    );
  assert.equal(state('display-size'), 'проверено');
  assert.equal(state('network-wifi-status'), 'отказ в доступе');
  assert.match(state('locale-app-get'), /33/);
  assert.match(support({ args: ['cmd', 'nfc', 'help'] }, caps), /не найдена/);
});
test('Resource samples use interval counters and leave missing measurements blank', () => {
  const line = (n, idle, rx) =>
    '@@ADB_STUDIO_CPU\ncpu  ' +
    n +
    ' 0 0 ' +
    idle +
    ' 0 0 0 0\n@@ADB_STUDIO_MEM\nMemTotal: 1048576 kB\nMemAvailable: 524288 kB\n@@ADB_STUDIO_NET\n wlan0: ' +
    rx +
    ' 1 0 0 0 0 0 0 1024 0 0 0 0 0 0 0\n@@ADB_STUDIO_BAT\nlevel: 75\nscale: 100\ntemperature: 315\nvoltage: 4100\n@@ADB_STUDIO_APP\nTOTAL PSS: 20480\n@@ADB_STUDIO_TEMP\nmValue=28.3,mName=skin,mStatus=0';
  const first = parseSample(line(20, 40, 2048), null, 1000);
  const r = parseSample(line(40, 100, 4096), first, 3000);
  assert.equal(r.stats.cpu, 25);
  assert.equal(r.stats.ram, 512);
  assert.equal(r.stats.download, 1);
  assert.equal(r.stats.battery, 75);
  assert.equal(r.stats.temp, 31.5);
  assert.equal(r.stats.app, 20);
  assert.equal(r.stats.fps, null);
  assert.deepEqual(r.temperatures, [['skin', 28.3]]);
  assert.ok(Object.values(parseSample('').stats).every(v => v === null));
});
test('Logcat keeps partial lines, crash markers, PID, level and tag', () => {
  const lines = [];
  const emit = splitLog(x => lines.push(x));
  emit('01-10 10:00:00.001  456  789 E AndroidRuntime: FATAL EX');
  emit('CEPTION: main\r\nnext');
  assert.equal(lines.length, 1);
  assert.equal(lines[0].tag, 'AndroidRuntime');
  assert.equal(lines[0].pid, '456');
  assert.ok(lines[0].crash);
  assert.equal(lines[0].level, 'E');
  assert.ok(logLine('ANR in com.example').crash);
});
test('Log file rotation preserves the previous chunk and starts a fresh file', async t => {
  const file = path.join(await tmp(t), 'test.log'),
    writer = new RotatingLog(file, 4);
  await Promise.all(['ab', 'cd', 'ef', 'gh', 'ij'].map(v => writer.write(v)));
  assert.equal(await fs.readFile(file + '.1', 'utf8'), 'efgh');
  assert.equal(await fs.readFile(file, 'utf8'), 'ij');
});
test('Logcat stops instead of reconnecting on disposal', async () => {
  const ctrl = new AbortController();
  let calls = 0;
  await followLog(
    {
      run: async () => {
        calls++;
        ctrl.abort();
        return ok();
      }
    },
    's',
    ctrl.signal,
    () => {},
    () => {}
  );
  assert.equal(calls, 1);
});
test('File tools exclude path traversal, reserved names and storage roots', () => {
  for (const n of ['..', '.', 'NUL', 'C:', 'file/part', 'x\\y', 'COM1.txt', 'name.']) assert.throws(() => safeName(n));
  assert.equal(relativeName('/sdcard/data', '/sdcard/data/sub/имя.txt'), 'sub/имя.txt');
  assert.throws(() => relativeName('/sdcard/data', '/sdcard/data/../../a'));
  for (const f of ['/', '/sdcard', '/sdcard/', '/data/system', '/storage/emulated/0', '/sdcard/a/../b'])
    assert.throws(() => permittedDelete(f));
  assert.equal(permittedDelete('/sdcard/Download/old'), '\/sdcard/Download/old');
});
test('Folder comparison uses SHA-256, preserves extra files and never writes', async t => {
  const folder = await tmp(t);
  await fs.writeFile(path.join(folder, 'same.txt'), 'abc');
  await fs.writeFile(path.join(folder, 'local'), 'pc');
  const hash = await hashLocal(path.join(folder, 'same.txt'));
  const client = {
    shell: async (_, args) => {
      if (args[0] === 'sha256sum') return ok(hash + '  same.txt');
      assert.equal(args[0], 'find');
      return ok(args.includes('l') ? '' : '/sdcard/same.txt\0/sdcard/android\0');
    }
  };
  const rows = await compareFolders(client, 's', folder, '/sdcard');
  assert.deepEqual(
    rows.map(x => [x.name, x.existsPC, x.existsDevice]),
    [
      ['android', false, true],
      ['local', true, false]
    ]
  );
});
test('Profile restore is allowlisted and never imports raw Android commands', () => {
  const input = {
    format: 'adb-device-profile/1',
    settings: { font_scale: '1.2', time_12_24: 'null' },
    locales: 'ru-RU,en-US',
    apps: { abc: 123 },
    home: 'example.app/.Home',
    zone: 'Asia/Almaty',
    display: { overrideDensity: 240 }
  };
  assert.deepEqual(
    profileSteps(input).map(s => s.type),
    ['setting', 'setting', 'display', 'locale', 'zone', 'home']
  );
  assert.deepEqual(settingArgs('time_12_24', 10, 'null'), [
    'settings',
    '--user',
    '10',
    'delete',
    'system',
    'time_12_24'
  ]);
  for (const settings of [{ foo: '1' }, { font_scale: 'NaN' }, { user_rotation: '4' }, { pointer_location: 'yes' }])
    assert.throws(() => profileSteps({ ...input, settings }));
});
test('Plan validation rejects unsafe steps and strips metadata, passwords and local file paths', () => {
  const steps = plan({
    format: 'adb-device-plan/1',
    steps: [
      { type: 'wifi', password: 'fake' },
      { type: 'install', file: 'file' },
      { type: 'locale', value: 'en_us' }
    ]
  });
  assert.deepEqual(steps, [{ type: 'wifi' }, { type: 'install' }, { type: 'locale', value: 'en-US' }]);
  assert.ok(label(steps[0]));
  for (const s of [
    { type: 'shell' },
    { type: 'read', id: 'reboot' },
    { type: 'setting', key: 'adb_enabled', value: '0' },
    { type: 'home', value: 'bad' },
    { type: 'pause', value: -1 }
  ])
    assert.throws(() => validateStep(s));
  assert.ok(!entries.filter(safeRead).some(e => e.risk));
});
test('Per-device plan reports mismatched settings and stops before reboot', async () => {
  const calls = [],
    client = {
      shell: async (s, a) => {
        calls.push([s, a]);
        return ok('0');
      }
    };
  const service = { currentUser: async () => 10 };
  const result = await runSteps(
    { client, service },
    'serial',
    [{ type: 'setting', key: 'show_touches', value: '1' }, { type: 'reboot' }],
    { signal: new AbortController().signal, progress: () => {} }
  );
  assert.equal(result.status, 'error');
  assert.equal(result.steps.length, 1);
  assert.deepEqual(calls[1], ['serial', ['settings', '--user', '10', 'put', 'system', 'show_touches', '1']]);
});
test('One-device failure cannot redirect another device or switch profiles', async () => {
  let n = 0;
  const service = { currentUser: async s => (s === 'a' ? n++ : 0) };
  const client = { shell: async (s, a) => ok(s === 'a' ? '30' : '33') };
  const rows = await Promise.all(
    ['a', 'b'].map(s =>
      runSteps({ client, service }, s, [{ type: 'check' }, { type: 'check' }], {
        signal: new AbortController().signal,
        progress: () => {}
      })
    )
  );
  assert.deepEqual(
    rows.map(r => r.status),
    ['error', 'ok']
  );
});
test('Package version comparison keeps a stable key order and version codes', async () => {
  const result = await appVersions(
    { shell: async () => ok('package:z.z versionCode:14\npackage:a.a versionCode:5') },
    's',
    0
  );
  assert.deepEqual(result, { 'a.a': '5', 'z.z': '14' });
});
test('Monitor reads ip link counters when /proc is blocked and uses the named Vsync column', () => {
  const data = n =>
    '@@ADB_STUDIO_NET\n7: wlan0: <UP>\n RX: bytes packets\n ' +
    n +
    ' 4\n TX: bytes packets\n 8000 2\n@@ADB_STUDIO_FRAMES\nFlags,FrameTimelineVsyncId,IntendedVsync,Vsync\n0,1,10000000000,1\n0,2,10016666666,2';
  const first = parseSample(data(1024), null, 2000);
  const second = parseSample(data(3072), first, 3000);
  assert.equal(second.stats.fps, 60);
  assert.equal(second.stats.download, 2);
  assert.equal(second.stats.upload, 0);
});
test('A complete sample workflow reads the active user and verifies settings, Wi-Fi, display and startup', async () => {
  const order = [];
  let setting = '0';
  const client = {
    shell: async (s, args) => {
      assert.equal(s, 'u');
      order.push(args);
      if (args[0] === 'settings') {
        assert.equal(args[2], '10');
        if (args.includes('put')) setting = args.at(-1);
        return ok(setting);
      }
      if (args[1] === 'sys.boot_completed') return ok('1');
      return ok('33');
    },
    run: async (args, options) => {
      assert.equal(options.serial, 'u');
      order.push(args);
      return ok();
    }
  };
  const service = {
    currentUser: async () => 10,
    displayState: async () => ({ serial: 'u', userId: 10 }),
    restore: async (s, display) => {
      assert.equal(display.overrideDensity, 240);
      return display;
    },
    launch: async (s, u, p) => {
      assert.equal(p, 'com.example.player');
    }
  };
  const network = { wifiCapabilities: async () => ({}), connectWifi: async () => ({ state: 'connected' }) };
  const env = { service, network, client, store: { save: async () => {} } };
  const steps = [
    { type: 'check' },
    { type: 'backup' },
    { type: 'install' },
    { type: 'setting', key: 'show_touches', value: '1' },
    { type: 'display', density: 240 },
    { type: 'wifi' },
    { type: 'launch', package: 'com.example.player' },
    { type: 'wait' }
  ];
  const result = await runSteps(env, 'u', steps, {
    signal: new AbortController().signal,
    progress: () => {},
    backup: async () => 'saved',
    apks: ['a.apk', 'b.apk'],
    wifi: { password: 'never-in-report' }
  });
  assert.equal(result.status, 'ok');
  assert.equal(result.steps.length, 8);
  assert.equal(order.filter(a => a[0] === 'install').length, 2);
  assert.equal(setting, '1');
  assert.ok(!JSON.stringify(result).includes('never-in-report'));
});
test('An already cancelled plan executes no steps', async () => {
  const c = new AbortController();
  c.abort();
  const result = await runSteps({}, 'u', [{ type: 'reboot' }], { signal: c.signal, progress: () => assert.fail() });
  assert.equal(result.status, 'cancelled');
});
