'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');

class SnapshotStore {
  constructor(directory) { this.directory = directory; this.queue = Promise.resolve(); }
  async save(snapshot) {
    const directory = path.join(this.directory, 'display-snapshots');
    await fs.mkdir(directory, { recursive: true });
    const file = path.join(directory, new Date().toISOString().replace(/[:.]/g, '-') + '-' + crypto.randomBytes(4).toString('hex') + '.json');
    await fs.writeFile(file, JSON.stringify(snapshot, null, 2), { encoding: 'utf8', flag: 'wx' });
    return file;
  }
  async list() {
    const directory = path.join(this.directory, 'display-snapshots');
    let names;
    try { names = await fs.readdir(directory); } catch (e) { if (e.code === 'ENOENT') return []; throw e; }
    const results = [];
    for (const name of names.filter(n => n.endsWith('.json')).sort().reverse()) {
      try { results.push({ path: path.join(directory, name), snapshot: JSON.parse(await fs.readFile(path.join(directory, name), 'utf8')) }); } catch { /* Leave a damaged snapshot untouched. */ }
    }
    return results;
  }
  async pending() {
    try { return JSON.parse(await fs.readFile(path.join(this.directory, 'pending-display-tests.json'), 'utf8')); }
    catch (e) { if (e.code === 'ENOENT') return {}; throw e; }
  }
  updatePending(change) {
    const operation = this.queue.then(async () => {
      const current = await this.pending();
      change(current);
      await fs.mkdir(this.directory, { recursive: true });
      const target = path.join(this.directory, 'pending-display-tests.json');
      const temporary = target + '.' + crypto.randomBytes(4).toString('hex') + '.tmp';
      await fs.writeFile(temporary, JSON.stringify(current, null, 2), 'utf8');
      await fs.rename(temporary, target);
    });
    this.queue = operation.catch(() => {});
    return operation;
  }
  setPending(record) { return this.updatePending(current => { current[record.snapshot.serial] = record; }); }
  clearPending(snapshotPath) { return this.updatePending(current => { for (const [serial, record] of Object.entries(current)) if (record.snapshotPath === snapshotPath) delete current[serial]; }); }
}
module.exports = { SnapshotStore };
