'use strict';
const { catalogIssue } = require('./catalog-support');
const probes = [
  'id -u',
  'getprop ro.build.version.sdk',
  'getprop ro.product.model',
  'getprop ro.build.characteristics',
  'cmd -l',
  'dumpsys -l',
  'pm list features',
  'pm help',
  'cmd display help',
  'cmd wifi help',
  'cmd locale help',
  'cmd media_session help',
  'cmd hdmi_control help',
  'cmd location help',
  'screenrecord --help',
  'perfetto --help',
  'wm size',
  'wm density',
  'cmd wifi status',
  'dumpsys battery',
  'ip -4 addr',
  'am get-current-user',
  'cmd display get-displays',
  'cmd package help',
  'settings get global wifi_always_requested'
];
async function pool(items, count, fn) {
  let index = 0;
  const results = new Array(items.length);
  async function worker() {
    while (index < items.length) {
      const i = index++;
      results[i] = await fn(items[i], i);
    }
  }
  await Promise.all(Array.from({ length: Math.min(count, items.length) }, worker));
  return results;
}
async function inspect(client, serial, signal) {
  const values = {},
    status = {};
  await pool(probes, 3, async cmd => {
    if (signal?.aborted) throw new Error('Проверка отменена.');
    try {
      const r = await client.shell(serial, cmd.split(' '), {
        quiet: true,
        timeoutMs: 6500,
        allowFailure: true,
        signal
      });
      const issue = catalogIssue(r);
      if (issue) status[cmd] = issue.includes('доступе') ? 'отказ в доступе' : 'ошибка проверки';
      else if (r.stdout.trim()) {
        values[cmd] = r.stdout.trim();
        status[cmd] = 'проверено';
      }
    } catch {
      status[cmd] = 'нет ответа';
    }
  });
  const names = key => (values[key] || '').split(/\s+/).filter(name => /^[\w.-]+$/.test(name));
  return {
    serial,
    model: values['getprop ro.product.model'],
    api: Number(values['getprop ro.build.version.sdk']) || 0,
    uid: values['id -u'],
    features: values['pm list features'],
    status,
    values,
    commands: names('cmd -l'),
    services: names('dumpsys -l')
  };
}
function support(entry, caps) {
  if (!caps || entry.custom || entry.kind === 'host') return '';
  const [cmd, service, op] = entry.args;
  const line = entry.args.join(' ');
  if (caps.status[line]) return caps.status[line];
  const min = { systemLocale: 24, appLocale: 33, regional: 34 }[entry.access];
  if (min && caps.api && caps.api < min) return 'нужен API ' + min + '+';
  if (cmd === 'cat' && service.startsWith('/sys/kernel/debug/') && caps.uid !== '0') return 'обычно нужен root';
  if (cmd === 'dumpsys' && caps.services.length > 3 && !caps.services.includes(service)) return 'служба не найдена';
  if (cmd === 'cmd' && caps.commands.length > 3 && !caps.commands.includes(service)) return 'служба не найдена';
  const help = caps.values['cmd ' + service + ' help'];
  if (cmd === 'cmd' && help && op && op !== 'help' && !help.includes(op)) return 'нет в справке';
  if (cmd === 'pm' && line.includes('--cache-only') && !caps.values['pm help']?.includes('--cache-only'))
    return 'нет в справке';
  if (entry.risk === 'destructive') return 'осторожно';
  if (entry.risk === 'change' || entry.access === 'restricted') return 'проверить права';
  if ((cmd === 'dumpsys' && caps.services.includes(service)) || (cmd === 'cmd' && caps.commands.includes(service)))
    return 'служба найдена';
  return '';
}
module.exports = { probes, inspect, pool, support };
