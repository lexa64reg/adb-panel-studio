'use strict';
const { setTimeout: delay } = require('node:timers/promises');
const { pool } = require('./capabilities');
const { entries } = require('./catalog');
const { catalogIssue, timeZone } = require('./catalog-support');
const { localeList } = require('./locale');
const { parsePackages, validateDensity, validateSize } = require('./parsers');
const { assertShellSuccess } = require('./adb');

const toggle = /^[01]$/,
  scale = /^(?:[01](?:\.\d{1,2})?|2(?:\.0+)?)$/;
const fields = {
  font_scale: ['system', /^(?:0\.[789]\d?|1(?:\.\d{1,2})?|2(?:\.0+)?)$/, 'Масштаб шрифта'],
  screen_off_timeout: ['system', /^\d{4,10}$/, 'Сон, мс'],
  screen_brightness_mode: ['system', toggle, 'Автояркость'],
  screen_brightness: ['system', /^\d{1,4}$/, 'Яркость'],
  accelerometer_rotation: ['system', toggle, 'Автоповорот'],
  user_rotation: ['system', /^[0-3]$/, 'Поворот'],
  show_touches: ['system', toggle, 'Показ касаний'],
  pointer_location: ['system', toggle, 'Координаты'],
  time_12_24: ['system', /^(12|24)$/, 'Формат времени'],
  auto_time: ['global', toggle, 'Автоматическое время'],
  auto_time_zone: ['global', toggle, 'Автоматический часовой пояс'],
  transition_animation_scale: ['global', scale, 'Переходы'],
  window_animation_scale: ['global', scale, 'Анимация окон'],
  animator_duration_scale: ['global', scale, 'Длительность анимаций'],
  stay_on_while_plugged_in: ['global', /^(?:\d|1[0-5])$/, 'Не засыпать при питании'],
  wifi_always_requested: ['global', toggle, 'Wi-Fi при Ethernet']
};
const component = /^[\w.]+\/[\w.$]+$/,
  pkg = /^[a-zA-Z0-9_]+(?:\.[a-zA-Z0-9_]+)*$/;
const safeRead = entry =>
  entry.kind === 'shell' &&
  !entry.risk &&
  !entry.parameters?.length &&
  !entry.custom &&
  !['am', 'input', 'su', 'sh'].includes(entry.args[0]) &&
  !entry.args.includes('list-scan-results');
function checked(result) {
  const err = catalogIssue(result);
  if (err) throw new Error(err + ' ' + result.text.slice(0, 250));
  return result.stdout.trim();
}
function settingArgs(key, user, value) {
  if (!Object.hasOwn(fields, key)) throw new Error('Параметр не поддерживается.');
  const [scope, pattern] = fields[key];
  const base = scope === 'system' ? ['settings', '--user', String(user)] : ['settings'];
  if (value === undefined) return [...base, 'get', scope, key];
  if (value === 'null') return [...base, 'delete', scope, key];
  if (
    typeof value !== 'string' ||
    !pattern.test(value) ||
    (key === 'screen_off_timeout' && (+value < 1000 || +value > 2147483647))
  )
    throw new Error('Некорректное значение ' + key);
  return [...base, 'put', scope, key, value];
}
function homeArgs(user, list = false) {
  return [
    'cmd',
    'package',
    list ? 'query-activities' : 'resolve-activity',
    list ? '--components' : '--brief',
    '--user',
    String(user),
    '-a',
    'android.intent.action.MAIN',
    '-c',
    'android.intent.category.HOME'
  ];
}
async function appVersions(client, serial, user) {
  const args = ['pm', 'list', 'packages', '--show-versioncode', '--user', String(user)];
  let r = await client.shell(serial, args, { allowFailure: true, quiet: true });
  if (catalogIssue(r) || !r.stdout.includes('package:'))
    r = await client.shell(
      serial,
      args.filter(a => a !== '--show-versioncode'),
      { quiet: true }
    );
  if (r.truncated) throw new Error('Список пакетов обрезан.');
  return Object.fromEntries(
    parsePackages(checked(r))
      .map(p => [p.package, p.versionCode || 'версия недоступна'])
      .sort(([a], [b]) => a.localeCompare(b))
  );
}
async function snapshot(d, serial, user, signal) {
  const { client, service } = d;
  const queries = {
    model: ['getprop', 'ro.product.model'],
    api: ['getprop', 'ro.build.version.sdk'],
    build: ['getprop', 'ro.build.fingerprint'],
    locales: ['settings', '--user', String(user), 'get', 'system', 'system_locales'],
    zone: ['getprop', 'persist.sys.timezone'],
    home: homeArgs(user),
    interfaces: ['ip', '-o', '-4', 'addr', 'show'],
    routes: ['ip', '-4', 'route', 'show', 'table', 'all'],
    dnsMode: ['settings', 'get', 'global', 'private_dns_mode'],
    permissions: ['pm', 'list', 'permissions', '-g', '-d'],
    enabledKeyboard: ['settings', '--user', String(user), 'get', 'secure', 'default_input_method']
  };
  for (const key of Object.keys(fields)) queries[key] = settingArgs(key, user);
  const out = {
    format: 'adb-device-profile/1',
    created: new Date().toISOString(),
    serial,
    user,
    settings: {},
    errors: []
  };
  await pool(Object.keys(queries), 3, async key => {
    if (signal?.aborted) throw new Error('Отменено');
    try {
      const r = await client.shell(serial, queries[key], { quiet: true, timeoutMs: 10000, signal, allowFailure: true });
      const value = checked(r);
      if (Object.hasOwn(fields, key)) {
        settingArgs(key, user, value);
        out.settings[key] = value;
      } else if (key === 'home') out.home = value.split(/\r?\n/).find(s => component.test(s));
      else out[key] = value;
    } catch {
      out.errors.push(key);
    }
  });
  if (!out.model && !out.api) throw new Error('Устройство не ответило при сохранении профиля.');
  if (user === (await service.currentUser(serial))) {
    try {
      out.display = await service.displayState(serial);
    } catch {
      out.errors.push('display');
    }
  }
  try {
    out.apps = await appVersions(client, serial, user);
  } catch {
    out.errors.push('apps');
  }
  out.settings = Object.fromEntries(Object.entries(out.settings).sort(([a], [b]) => a.localeCompare(b)));
  out.errors.sort();
  return Object.fromEntries(Object.entries(out).sort(([a], [b]) => a.localeCompare(b)));
}
function profileSteps(p) {
  if (p?.format !== 'adb-device-profile/1' || !p.settings || typeof p.settings !== 'object')
    throw new Error('Ожидается профиль ADB Device Studio.');
  const out = [];
  for (const [k, v] of Object.entries(p.settings)) {
    settingArgs(k, 0, v);
    out.push({ type: 'setting', key: k, value: v });
  }
  if (p.display)
    out.push({
      type: 'display',
      size: p.display.overrideSize || 'reset',
      density: String(p.display.overrideDensity || 'reset')
    });
  if (p.locales && p.locales !== 'null') out.push({ type: 'locale', value: localeList(p.locales) });
  if (p.zone) {
    try {
      out.push({ type: 'zone', value: timeZone(p.zone) });
    } catch {
      /* OEM-specific time zone */
    }
  }
  if (component.test(p.home || '') && !p.home.startsWith('android/')) out.push({ type: 'home', value: p.home });
  return out.map(validateStep);
}
const titles = {
  backup: 'Сохранить исходный профиль',
  check: 'Проверить подключение',
  install: 'Установить выбранные APK',
  wifi: 'Подключить Wi-Fi (данные при запуске)',
  locale: 'Язык',
  zone: 'Часовой пояс',
  display: 'Размер и DPI',
  home: 'Домашнее приложение',
  permission: 'Выдать разрешение',
  reboot: 'Перезагрузить устройство',
  wait: 'Дождаться загрузки Android',
  launch: 'Запустить приложение',
  read: 'Прочитать',
  setting: 'Настройка',
  pause: 'Пауза, с'
};
function label(s) {
  if (s.type === 'setting') return fields[s.key][2] + ' (' + s.key + ') → ' + s.value;
  if (s.type === 'read') return entries.find(e => e.id === s.id)?.title;
  return [titles[s.type], s.package, s.value, s.size, s.density].filter(x => x != null).join(' · ');
}
function validateStep(s) {
  const fail = () => {
    throw new Error('Недопустимый шаг сценария. Проверьте тип и параметры.');
  };
  if (!s || typeof s !== 'object' || !Object.hasOwn(titles, s.type)) fail();
  const type = s.type;
  if (type === 'read') {
    if (!entries.some(e => e.id === s.id && safeRead(e))) fail();
    return { type, id: s.id };
  }
  if (type === 'setting') {
    if (typeof s.value !== 'string') fail();
    settingArgs(s.key, 0, s.value);
    return { type, key: s.key, value: s.value };
  }
  if (type === 'locale') return { type, value: localeList(s.value) };
  if (type === 'zone') return { type, value: timeZone(s.value) };
  if (type === 'display') {
    if (s.size != null && typeof s.size !== 'string') fail();
    if (s.density != null && !['string', 'number'].includes(typeof s.density)) fail();
    const size = s.size === 'reset' ? 'reset' : validateSize(s.size);
    const density = s.density === 'reset' ? 'reset' : validateDensity(s.density);
    if (!size && !density) fail();
    return { type, size, density };
  }
  if (type === 'home') {
    if (typeof s.value !== 'string' || !component.test(s.value)) fail();
    return { type, value: s.value };
  }
  if (type === 'launch' || type === 'permission') {
    if (typeof s.package !== 'string' || !pkg.test(s.package)) fail();
    if (type === 'launch') return { type, package: s.package };
    if (typeof s.value !== 'string' || !/^[\w.]+$/.test(s.value)) fail();
    return { type, package: s.package, value: s.value };
  }
  if (type === 'pause') {
    if (!Number.isInteger(s.value) || s.value < 1 || s.value > 120) fail();
    return { type, value: s.value };
  }
  return { type };
}
function plan(p) {
  if (p?.format !== 'adb-device-plan/1' || !Array.isArray(p.steps) || !p.steps.length || p.steps.length > 80)
    throw new Error('Сценарий должен содержать от 1 до 80 шагов.');
  return p.steps.map(validateStep);
}
async function runSteps(d, serial, steps, options) {
  const { client, service, network, locales } = d;
  const { signal, progress, backup, apks, wifi } = options;
  const result = { serial, steps: [], status: 'ok' };
  let user;
  const shell = async (args, ms = 20000) =>
    checked(await client.shell(serial, args, { signal, timeoutMs: ms, quiet: true, allowFailure: true }));
  for (const step of steps.map(validateStep)) {
    const row = { step: label(step) };
    result.steps.push(row);
    try {
      if (signal.aborted) throw new Error('Отменено');
      progress(serial + ' · ' + row.step);
      if (step.type !== 'wait') {
        const current = await service.currentUser(serial);
        if (user === undefined) user = current;
        if (current !== user) throw new Error('Сменился активный пользователь.');
      }
      switch (step.type) {
        case 'backup':
          row.out = await backup(serial, user, signal);
          break;
        case 'check':
          row.out = 'API ' + (await shell(['getprop', 'ro.build.version.sdk'])) + ', user ' + user;
          break;
        case 'read':
          row.out = await shell(entries.find(e => e.id === step.id).args.map(a => a.replace('{user}', String(user))));
          break;
        case 'setting': {
          const read = settingArgs(step.key, user);
          row.before = await shell(read);
          if (row.before !== step.value) await shell(settingArgs(step.key, user, step.value));
          row.out = await shell(read);
          if (row.out !== step.value) throw new Error('Запись не подтверждена.');
          break;
        }
        case 'locale': {
          const change = await locales.change(
            serial,
            user,
            () => step.value,
            async tags => {
              row.before = tags;
              const key = 'localeHistory:' + serial + ':' + user;
              await d.context.globalState.update(
                key,
                [{ tags, at: Date.now() }, ...d.context.globalState.get(key, [])].slice(0, 10)
              );
            }
          );
          if (change.state === 'unverified') throw new Error('Смена языка не подтверждена.');
          row.out = change.current;
          break;
        }
        case 'display': {
          const before = await service.displayState(serial);
          await d.store.save(before);
          const target = {
            ...before,
            overrideSize: step.size === 'reset' ? null : step.size || before.overrideSize,
            overrideDensity: step.density === 'reset' ? null : step.density || before.overrideDensity
          };
          row.out = await service.restore(serial, target);
          break;
        }
        case 'zone':
          row.before = await shell(['getprop', 'persist.sys.timezone']);
          await shell(['cmd', 'alarm', 'set-timezone', step.value]);
          if ((await shell(['getprop', 'persist.sys.timezone'])) !== step.value)
            throw new Error('Часовой пояс не подтверждён.');
          break;
        case 'install':
          for (const file of apks)
            assertShellSuccess(await client.run(['install', '-r', file], { serial, signal, timeoutMs: 300000 }));
          row.out = apks.length;
          break;
        case 'wifi': {
          const caps = await network.wifiCapabilities(serial);
          const response = await network.connectWifi(serial, caps, wifi);
          if (response.state !== 'connected') throw new Error('Сеть не подтверждена. Проверьте соединение.');
          break;
        }
        case 'home':
          if (!(await shell(homeArgs(user, true))).split(/\r?\n/).includes(step.value))
            throw new Error('Компонент HOME отсутствует.');
          await shell(['cmd', 'package', 'set-home-activity', '--user', String(user), step.value]);
          row.out = await shell(homeArgs(user));
          if (!row.out.split(/\r?\n/).some(a => a.startsWith(step.value.split('/')[0] + '/')))
            throw new Error('Launcher не подтверждён.');
          break;
        case 'permission':
          await shell(['pm', 'grant', '--user', String(user), step.package, step.value]);
          break;
        case 'launch':
          await service.launch(serial, user, step.package);
          break;
        case 'reboot':
          await client.run(['reboot'], { serial, signal });
          await delay(4000, null, { signal });
          break;
        case 'pause':
          await delay(1000 * step.value, null, { signal });
          break;
        case 'wait': {
          const deadline = Date.now() + 150000;
          while (true) {
            if (signal.aborted) throw new Error('Отменено');
            try {
              if ((await shell(['getprop', 'sys.boot_completed'], 4000)) === '1') break;
            } catch {}
            if (Date.now() > deadline) throw new Error('Android не загрузился за 150 с. Проверьте транспорт.');
            if (/^(?:[\w.-]+|\[[0-9a-f:]+\]):\d+$/i.test(serial))
              await client.run(['connect', serial], { quiet: true, signal, timeoutMs: 4500 }).catch(() => {});
            await delay(2400, null, { signal });
          }
          break;
        }
      }
      row.status = 'ok';
    } catch (e) {
      result.status = row.status = signal.aborted ? 'cancelled' : 'error';
      row.error = e.message;
      break;
    }
  }
  return result;
}
module.exports = {
  fields,
  titles,
  checked,
  safeRead,
  settingArgs,
  homeArgs,
  snapshot,
  appVersions,
  profileSteps,
  label,
  validateStep,
  plan,
  runSteps
};
