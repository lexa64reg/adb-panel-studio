'use strict';
const { localeList } = require('./locale');

const accessNotice = 'Не все команды доступны обычному пользователю. Права ADB shell зависят от версии Android, прошивки и политики устройства.';
const accessTypes = {
  firmware: ['Зависит от прошивки', 'Служба, параметр или экран могут отсутствовать на конкретном устройстве.'],
  restricted: ['Доступ ограничен', 'Производитель может закрыть доступ для ADB shell. На некоторых сборках нужны системные права или root.'],
  write: ['Нужны права записи', 'Android может запретить ADB shell изменять эту настройку.'],
  global: ['Для всего устройства', 'Нужны права записи глобальных настроек. Прошивка может сохранить ключ и игнорировать его.'],
  systemLocale: ['Android 7+ · спецправа', 'Только активный пользователь 0. Нужен доступ к системной конфигурации и записи настроек. При отказе воспользуйтесь меню Android.'],
  appLocale: ['Android 13+', 'Требуется поддержка языков приложений прошивкой. Для чужого профиля могут потребоваться дополнительные права.'],
  regional: ['Android 14+', 'Производитель может скрыть раздел региональных настроек.']
};
function accessFor(entry) {
  let type = entry.access;
  if (!type && !entry.custom) {
    if (/^(resolution-read-|network-action-lan-(configure|restore)|hardware-thermal-zones|input-input-devices|diagnostics-(secure-settings|crash)|network-sockets)/.test(entry.id)) type = 'restricted';
    else if (/^(brightness-set|power-(stay-on|stay-off|timeout-set)|rotation-(lock|free)|display-(change|reset|restore))$/.test(entry.id)) type = 'write';
    else if (/^network-(action-wifi-|wifi-|ethernet)/.test(entry.id)) type = 'firmware';
  }
  const [label, hint] = accessTypes[type] || ['', accessNotice];
  return { label, hint };
}
function syntaxFor(entry) {
  if (entry.kind === 'action') return entry.syntax || '';
  return 'adb ' + (entry.kind === 'host' ? '' : '-s SERIAL ') +
    (['shell', 'rawShell'].includes(entry.kind) ? 'shell ' : '') + (entry.command || entry.args.join(' '));
}
function catalogIssue(result) {
  const text = result.text || '';
  if (/^\s*(?:(?:java\.lang\.)?Security\s*Exception\b|Permission (?:denied|denial)\b|Operation not permitted\b|[^\r\n]{1,250}:\s*(?:Permission denied|Operation not permitted|Read-only file system)\b|[^\r\n]{1,150}requires (?:android\.permission\.|\S+ permission))/im.test(text)) {
    return 'Android отказал в доступе. У ADB shell недостаточно прав или действует ограничение прошивки.';
  }
  if (/^\s*(?:cmd:\s*)?(?:Unknown (?:command|option|package|service)|Can't find service|No service published|[^\r\n]{1,120}: not found|Error: Activity not started)/im.test(text)) {
    return 'Команда, служба, приложение или экран недоступны на этом устройстве. Проверьте версию Android и параметры команды.';
  }
  if (result.code !== 0 || /^\s*(?:Error:|Failure\b|Exception occurred while executing|Remote Exception|java\.\S*Exception)/im.test(text)) {
    return 'Android вернул ошибку. Подробности в журнале ADB.';
  }
}
function timeZone(value) {
  const zone = value.trim();
  try {
    if (!/^[a-z][a-z0-9._+-]*(?:\/[a-z0-9._+-]+)*$/i.test(zone)) throw new Error();
    new Intl.DateTimeFormat('en', { timeZone: zone });
  } catch { throw new Error('Укажите часовой пояс IANA, например Europe/Moscow.'); }
  return zone;
}
function verificationFor(entry, args) {
  if (entry.custom) return;
  if (entry.verify === 'setting') {
    const op = args.findIndex(a => a === 'put' || a === 'delete');
    return { read: [...args.slice(0, op), 'get', ...args.slice(op + 1, op + 3)], desired: args[op + 3] ?? 'null' };
  }
  if (entry.verify === 'timezone') return { read: ['getprop', 'persist.sys.timezone'], desired: args[3] };
  if (entry.verify === 'appLocales') {
    return { read: ['cmd', 'locale', 'get-app-locales', ...args.slice(3, 6)], desired: args[7] || '', app: true };
  }
}
async function readValue(client, serial, check) {
  const result = await client.shell(serial, check.read, { allowFailure: true });
  const issue = catalogIssue(result);
  if (issue) throw new Error(issue + '\n' + result.text);
  const value = result.stdout.trim();
  if (check.app) {
    const tags = /\[([^\]]*)\]\s*$/.exec(value)?.[1]?.trim();
    if (tags !== undefined) return tags ? localeList(tags) : '';
  } else if (check.read[0] === 'settings') {
    const known = check.read.at(-1) === 'wifi_always_requested' ? ['null', '0', '1'] : ['null', '12', '24'];
    if (known.includes(value)) return value;
  } else if (/^[A-Za-z][A-Za-z0-9._+:/-]*$/.test(value)) return value;
  throw new Error('Устройство не сообщило текущее значение.');
}
const describeValue = value => value === '' ? 'системный язык' : value === 'null' ? 'по умолчанию (null)' : value;

module.exports = { accessNotice, accessFor, syntaxFor, catalogIssue, timeZone, verificationFor, readValue, describeValue };
