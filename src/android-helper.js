'use strict';
const fs = require('node:fs/promises');
const crypto = require('node:crypto');
const { assertShellSuccess } = require('./adb');

async function withDex(client, serial, file, kind, operation) {
  const label = kind === 'lan' ? 'LAN' : kind === 'text' ? 'ввода текста' : 'языка и региона';
  const unavailable = message => Object.assign(new Error(message), { code: 'UNAVAILABLE' });
  let binary, expected;
  try {
    binary = await fs.readFile(file);
    expected = (await fs.readFile(file + '.sha256', 'utf8')).trim().split(/\s+/, 1)[0];
  } catch {
    throw unavailable('Не удалось прочитать модуль ' + label + '. Установите готовый VSIX либо используйте настройки панели.');
  }
  if (crypto.createHash('sha256').update(binary).digest('hex') !== expected || binary.toString('ascii', 0, 4) !== 'dex\n') {
    throw unavailable('Повреждён локальный модуль ' + label + '. Заново установите расширение.');
  }
  const remote = '/data/local/tmp/adb-panel-' + kind + '-' + crypto.randomBytes(8).toString('hex') + '.dex';
  try {
    await client.run(['push', file, remote], { serial, timeoutMs: 15000 });
    assertShellSuccess(await client.shell(serial, ['chmod', '444', remote], { timeoutMs: 8000 }));
    return await operation(['env', 'CLASSPATH=' + remote, 'app_process', '/system/bin']);
  } finally {
    try { await client.shell(serial, ['rm', '-f', remote], { timeoutMs: 5000, allowFailure: true }); } catch { /* The transport may have disappeared. */ }
  }
}
module.exports = { withDex };
