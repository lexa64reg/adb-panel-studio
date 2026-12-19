'use strict';
const { withDex } = require('./android-helper');

function localeList(value) {
  const parts = String(value ?? '').split(',').map(p => p.trim().replace(/_/g, '-'));
  if (parts.length > 32 || parts.join(',').length > 1024) throw new Error('Список слишком длинный. Укажите до 32 локалей.');
  let canonical;
  try {
    canonical = parts.map(tag => {
      if (!/^[a-z]{2,3}(?:-[a-z0-9]{1,8})*$/i.test(tag) || /^und(?:-|$)/i.test(tag)) throw new Error();
      return new Intl.Locale(tag).toString();
    });
  } catch { throw new Error('Нужны теги языка и региона, например ru-RU, en-US или zh-Hant-TW.'); }
  if (new Set(canonical).size !== parts.length) throw new Error('В списке есть одинаковые локали.');
  return canonical.join(',');
}

function withRegion(value, code) {
  const region = String(code ?? '').trim().toUpperCase();
  if (!/^(?:[A-Z]{2}|[0-9]{3})$/.test(region) || region === 'ZZ' ||
      !new Intl.DisplayNames(['ru'], { type: 'region', fallback: 'none' }).of(region)) {
    throw new Error('Введите код страны или региона, например RU, KZ, US или 419.');
  }
  const [first, ...others] = localeList(value).split(',');
  const primary = new Intl.Locale(first, { region }).toString();
  return [primary, ...others.filter(t => t !== primary)].join(',');
}

function localeDescription(tags) {
  const first = new Intl.Locale(localeList(tags).split(',')[0]);
  const name = (type, key) => new Intl.DisplayNames(['ru'], { type }).of(key) + ' (' + key + ')';
  return name('language', first.language) + ' · ' + (first.region ? name('region', first.region) : 'регион не указан');
}

const reasons = {
  USER: 'Прямая смена системного языка поддерживается только для активного пользователя 0. Для другого профиля откройте настройки устройства.',
  ACCESS: 'Android не разрешил ADB shell менять конфигурацию. Нужны системные права на изменение языка и настроек.',
  STALE: 'Язык изменился на устройстве после открытия формы. Откройте её заново.',
  INPUT: 'Android не принял теги локалей.',
  UNAVAILABLE: 'Эта прошивка не предоставила доступ к системным локалям через ADB.'
};

class LocaleService {
  constructor(client, helperPath) {
    this.client = client;
    this.helperPath = helperPath;
    this.busy = new Set();
  }
  async info(serial, user) {
    const tasks = [
      ['Активная конфигурация Android', ['am', 'get-config']],
      ['Сохранённые локали пользователя ' + user, ['settings', '--user', String(user), 'get', 'system', 'system_locales']],
      ['Системное свойство локали', ['getprop', 'persist.sys.locale']],
      ['Заводская локаль', ['getprop', 'ro.product.locale']],
      ['Часовой пояс', ['getprop', 'persist.sys.timezone']],
      ['Автоматический часовой пояс', ['settings', 'get', 'global', 'auto_time_zone']],
      ['Формат времени пользователя ' + user, ['settings', '--user', String(user), 'get', 'system', 'time_12_24']],
      ['Служба языков приложений', ['cmd', 'locale', 'help']]
    ];
    const results = await Promise.allSettled(tasks.map(([, args]) => this.client.shell(serial, args, { timeoutMs: 10000, allowFailure: true })));
    const report = tasks.map(([title], i) => {
      const r = results[i], text = r.status === 'fulfilled' ? r.value.text : r.reason.message;
      if (tasks[i][1].includes('system_locales') && text && text !== 'null') {
        try { return title + '\n' + text + '\nОсновная локаль · ' + localeDescription(text); } catch { /* Keep the firmware response verbatim. */ }
      }
      return title + '\n' + (!text || text === 'null' ? 'Не задано' : text);
    }).join('\n\n');
    return report + '\n\nЯзык приложения требует Android 13+. Прямое изменение системной локали может быть запрещено для обычного пользователя ADB.';
  }
  async change(serial, selectedUser, choose, savePrevious) {
    if (!serial) throw new Error('Выберите устройство.');
    if (selectedUser !== 0) throw Object.assign(new Error(reasons.USER), { code: 'USER' });
    if (this.busy.has(serial)) throw new Error('На этом устройстве уже открыта смена языка.');
    this.busy.add(serial);
    try {
      return await withDex(this.client, serial, this.helperPath, 'locale', async launch => {
        const execute = async (...args) => {
          const r = await this.client.shell(serial, [...launch, 'adbpanel.LocaleCtl', ...args], { allowFailure: true, timeoutMs: 12000 });
          const match = /^ADB_PANEL_LOCALE ([A-Z]+)(?: ([a-z0-9,-]+))?\r?$/im.exec(r.stdout);
          const status = match?.[1];
          if (r.code === 0 && args[0] === 'get' && status === 'OK' && match[2]) return match[2];
          if (r.code === 0 && args[0] === 'set' && status === 'SUBMITTED') return;
          const code = Object.hasOwn(reasons, status) ? status : 'UNAVAILABLE';
          throw Object.assign(new Error(reasons[code]), { code });
        };
        const raw = await execute('get');
        const before = localeList(raw);
        const selection = await choose(before);
        if (selection === undefined) return;
        const desired = localeList(selection);
        if (desired === before) return { state: 'unchanged', before, current: before };
        await savePrevious(before);
        await execute('set', raw, desired);
        let current;
        try { current = localeList(await execute('get')); } catch { /* No retry of a write when ADB disappears. */ }
        return { state: current === desired ? 'verified' : 'unverified', before, current };
      });
    } finally { this.busy.delete(serial); }
  }
}
module.exports = { LocaleService, localeList, withRegion, localeDescription };
