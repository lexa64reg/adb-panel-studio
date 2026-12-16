'use strict';
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const zlib = require('node:zlib');
const { once } = require('node:events');
const { finished } = require('node:stream/promises');
const table = Array.from({ length: 256 }, (_, n) => { for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ n >>> 1 : n >>> 1; return n >>> 0; });
function crc32(buffer, crc = 0xffffffff) { for (const byte of buffer) crc = table[(crc ^ byte) & 255] ^ crc >>> 8; return crc >>> 0; }
async function createZip(directory, destination) {
  const root = path.resolve(directory), target = path.resolve(destination);
  const relative = path.relative(root, target);
  if (!relative.startsWith('..' + path.sep) && relative !== '..' && !path.isAbsolute(relative)) throw new Error('Сохраняйте ZIP вне папки самой сессии.');
  const files = [];
  async function walk(current) {
    for (const entry of (await fsp.readdir(current, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
      const file = path.join(current, entry.name);
      if (entry.isDirectory()) await walk(file);
      else if (entry.isFile()) files.push(file); // Never follow symlinks out of the report.
    }
  }
  await walk(root);
  if (files.length > 65535) throw new Error('Для ZIP32 слишком много файлов; сохранена исходная папка.');
  const handle = await fsp.open(target, 'wx');
  const output = handle.createWriteStream(); const outputDone = finished(output); outputDone.catch(() => {});
  let offset = 0;
  const central = [];
  async function write(buffer) {
    if (offset + buffer.length > 0xffffffff) throw new Error('Отчёт превышает предел ZIP32 (4 ГБ); исходные файлы сохранены.');
    if (!output.write(buffer)) await once(output, 'drain');
    offset += buffer.length;
  }
  try {
    for (const file of files) {
      const name = Buffer.from(path.relative(root, file).split(path.sep).join('/'), 'utf8');
      if (name.length > 65535) throw new Error('Слишком длинное имя файла ZIP.');
      const start = offset, stat = await fsp.stat(file), date = stat.mtime;
      if (stat.size > 0xffffffff) throw new Error('Отдельный файл превышает 4 ГБ; исходные файлы сохранены.');
      const dosTime = date.getHours() << 11 | date.getMinutes() << 5 | date.getSeconds() >> 1;
      const dosDate = (Math.max(1980, Math.min(2107, date.getFullYear())) - 1980) << 9 | date.getMonth() + 1 << 5 | date.getDate();
      const header = Buffer.alloc(30);
      header.writeUInt32LE(0x04034b50, 0); header.writeUInt16LE(20, 4); header.writeUInt16LE(0x0808, 6); header.writeUInt16LE(8, 8);
      header.writeUInt16LE(dosTime, 10); header.writeUInt16LE(dosDate, 12); header.writeUInt16LE(name.length, 26);
      await write(header); await write(name);
      let checksum = 0xffffffff, raw = 0, compressed = 0;
      const source = fs.createReadStream(file), deflater = zlib.createDeflateRaw();
      source.on('data', chunk => { checksum = crc32(chunk, checksum); raw += chunk.length; });
      source.on('error', error => deflater.destroy(error)); source.pipe(deflater);
      try { for await (const chunk of deflater) { compressed += chunk.length; await write(chunk); } }
      finally { source.destroy(); deflater.destroy(); }
      checksum = (checksum ^ 0xffffffff) >>> 0;
      const descriptor = Buffer.alloc(16); descriptor.writeUInt32LE(0x08074b50, 0); descriptor.writeUInt32LE(checksum, 4); descriptor.writeUInt32LE(compressed, 8); descriptor.writeUInt32LE(raw, 12); await write(descriptor);
      const entry = Buffer.alloc(46); entry.writeUInt32LE(0x02014b50, 0); entry.writeUInt16LE(20, 4); entry.writeUInt16LE(20, 6); entry.writeUInt16LE(0x0808, 8); entry.writeUInt16LE(8, 10);
      entry.writeUInt16LE(dosTime, 12); entry.writeUInt16LE(dosDate, 14); entry.writeUInt32LE(checksum, 16); entry.writeUInt32LE(compressed, 20); entry.writeUInt32LE(raw, 24); entry.writeUInt16LE(name.length, 28); entry.writeUInt32LE(start, 42);
      central.push(entry, name);
    }
    const centralStart = offset;
    for (const buffer of central) await write(buffer);
    const end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10); end.writeUInt32LE(offset - centralStart, 12); end.writeUInt32LE(centralStart, 16);
    await write(end); output.end(); await outputDone;
    return { path: target, files: files.length, bytes: offset };
  } catch (error) {
    output.destroy(); await outputDone.catch(() => {}); await handle.close().catch(() => {}); await fsp.unlink(target).catch(() => {}); throw error;
  }
}
module.exports = { createZip, crc32 };
