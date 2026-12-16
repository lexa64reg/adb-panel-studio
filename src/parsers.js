'use strict';
const path = require('node:path');

function parseDevices(text) {
  return text.split(/\r?\n/).flatMap(line => {
    const match = /^(\S+)\s+(device|offline|unauthorized|recovery|sideload|bootloader|no permissions)(?:\s|$)(.*)/.exec(line.trim());
    if (!match) return [];
    const attributes = Object.fromEntries([...match[3].matchAll(/(\w+):(\S+)/g)].map(m => [m[1], m[2]]));
    return [{ serial: match[1], state: match[2], model: (attributes.model || '').replace(/_/g, ' '), transportId: attributes.transport_id, network: match[1].includes(':') || match[1].includes('_adb-tls-') }];
  });
}
function parsePackages(text) {
  return text.split(/\r?\n/).flatMap(line => {
    if (!line.startsWith('package:')) return [];
    const value = line.slice(8).trim();
    const match = /^(?:(.*)=)?([A-Za-z0-9_]+(?:\.[A-Za-z0-9_]+)*)(?:\s|$)/.exec(value);
    if (!match) return [];
    return [{ package: match[2], apkPath: match[1] || '', versionCode: /\bversionCode:(\d+)/.exec(value)?.[1], uid: /\buid:(\d+)/.exec(value)?.[1] }];
  });
}
function parseActivities(text, packageName) {
  return [...new Set(text.split(/\r?\n/).map(s => s.trim()).filter(s => /^[A-Za-z0-9_.]+\/[A-Za-z0-9_.$]+$/.test(s) && (!packageName || s.startsWith(packageName + '/'))))];
}
function parseDisplay(sizeText, densityText) {
  const physicalSize = /^\s*Physical size:\s*(\d+x\d+)\s*$/m.exec(sizeText)?.[1];
  const physicalDensity = /^\s*Physical density:\s*(\d+)\s*$/m.exec(densityText)?.[1];
  if (!physicalSize || !physicalDensity) throw new Error('Не удалось разобрать ответ wm. Откройте «Параметры экрана» и журнал ADB.');
  const overrideSize = /^\s*Override size:\s*(\d+x\d+)\s*$/m.exec(sizeText)?.[1] || null;
  const overrideDensity = /^\s*Override density:\s*(\d+)\s*$/m.exec(densityText)?.[1];
  return { physicalSize, physicalDensity: +physicalDensity, overrideSize, overrideDensity: overrideDensity ? +overrideDensity : null };
}
function normalizeSnapshot(snapshot) {
  if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot)) throw new Error('Файл не содержит снимок экрана.');
  if (Object.prototype.hasOwnProperty.call(snapshot, 'SchemaVersion')) {
    const result = {};
    for (const [source, target] of Object.entries({ SchemaVersion: 'schemaVersion', SavedAt: 'savedAt', Serial: 'serial', UserId: 'userId', DisplayId: 'displayId', PhysicalSize: 'physicalSize', OverrideSize: 'overrideSize', PhysicalDensity: 'physicalDensity', OverrideDensity: 'overrideDensity' })) {
      if (Object.prototype.hasOwnProperty.call(snapshot, source)) result[target] = snapshot[source];
    }
    return result;
  }
  return snapshot;
}
function validateSize(size) {
  if (size === undefined || size === null || size === '') return undefined;
  if (!/^[1-9]\d{1,4}x[1-9]\d{1,4}$/.test(size)) throw new Error('Размер: ширинаxвысота, например 3840x2160.');
  return size;
}
function validateDensity(density) {
  if (density === undefined || density === null || density === '') return undefined;
  if (!/^\d+$/.test(String(density)) || +density < 72 || +density > 2000) throw new Error('DPI: целое число от 72 до 2000.');
  return +density;
}
function remotePath(input) {
  if (typeof input !== 'string' || !input.startsWith('/') || /[\0\r\n]/.test(input)) throw new Error('Укажите абсолютный путь Android, например /sdcard/Download.');
  return path.posix.normalize(input);
}
function parseDirectory(text) {
  const parts = text.split('\0');
  const result = [];
  for (let i = 0; i + 1 < parts.length; i += 2) {
    if (!['d', 'f'].includes(parts[i]) || !parts[i + 1]) continue;
    result.push({ directory: parts[i] === 'd', path: parts[i + 1], name: path.posix.basename(parts[i + 1]) });
  }
  return result.sort((a, b) => Number(b.directory) - Number(a.directory) || a.name.localeCompare(b.name));
}
function csvCell(value) { return '"' + String(value ?? '').replace(/"/g, '""') + '"'; }
function toCsv(rows, columns) { return '\ufeff' + [columns.map(csvCell).join(','), ...rows.map(r => columns.map(c => csvCell(r[c])).join(','))].join('\r\n'); }
module.exports = { parseDevices, parsePackages, parseActivities, parseDisplay, normalizeSnapshot, validateSize, validateDensity, remotePath, parseDirectory, csvCell, toCsv };
