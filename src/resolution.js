'use strict';
const fs = require('node:fs/promises');
const nativeFs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const readline = require('node:readline');
const { once } = require('node:events');
const { finished } = require('node:stream/promises');
const { quoteShell, CancelledError } = require('./adb');
const { parseDisplay } = require('./parsers');
const { recordToDisk } = require('./recorder');
const { createZip } = require('./zip');

const RELEVANT = /display|surfaceflinger|hwc|composer|panel|vbyone|vby-one|lvds|\bedp\b|tcon|vpu|scaler|timing|pll|clock|vsync|resolution|modeset|atomic|\bdrm\b|timeout|failed|\berror\b|bist|pattern|lock|hdmirx/i;
const STAGES = { '4k': 'Рабочий 4K', fhd: 'Проблемный Full HD', 'return-4k': 'Возврат в 4K', 'logical-fhd': 'Отдельный эксперимент с логическим FHD' };
const AMLOGIC_FILES = ['info', 'debug', 'vbyone', 'lvds', 'phy', 'test', 'enable', 'clk', 'status'];
function properties(text) { return Object.fromEntries([...text.matchAll(/^\[([^\]]+)\]:\s*\[(.*)\]\s*$/gm)].map(m => [m[1], m[2]])); }
function looksAmlogic(p) { return /amlogic|meson/i.test(['ro.board.platform', 'ro.hardware', 'ro.soc.manufacturer', 'ro.soc.model', 'ro.product.board'].map(k => p[k] || '').join(' ')); }
function statusOf(result) {
  if (/permission denied|permission denial|operation not permitted|access denied|not allowed|not found|no such file|unknown command|can't find service|cannot find service|интерфейс отсутствует|недоступен/i.test(result.text)) return 'unavailable';
  return result.code === 0 && !/(?:^|\n)\s*(?:Error:|Failure\b|.*Exception)/i.test(result.text) ? 'ok' : 'failed';
}
function evidence(text) {
  const patterns = { activeMode: /active.?mode|mActiveMode|mActiveConfig/i, supportedModes: /supported.?modes|supported.?configs/i, modeId: /modeId|defaultModeId/i,
    DisplayDeviceInfo: /DisplayDeviceInfo/, refreshRate: /refresh.?rate|fps[=: ]/i, HWC: /hwc|hardware.?composer|composition.?type/i,
    layerStack: /layerStack/i, DisplayPowerState: /DisplayPowerState|mScreenState/i, timing: /hactive|vactive|htotal|vtotal|pixel.?clock|lane.?count|bit.?rate|lockn|hpdn/i };
  return Object.fromEntries(Object.entries(patterns).map(([key, regex]) => [key, [...new Set(text.split(/\r?\n/).filter(line => regex.test(line)).map(s => s.trim()))].slice(0, 12)]));
}
function fileReadScript(patterns) {
  // Patterns are fixed in the program, never supplied by a device or user.
  return `found=0; for f in ${patterns.join(' ')}; do [ -f "$f" ] || continue; found=1; printf '\\n--- %s ---\\n' "$f"; cat "$f"; done; [ "$found" = 1 ] || { printf 'Интерфейс отсутствует или недоступен\\n' >&2; exit 3; }`;
}
function captureJobs(includeAmlogic) {
  const jobs = [
    ['properties', ['getprop']], ['identity', ['id']], ['device-date', ['date']], ['uptime', ['cat', '/proc/uptime']],
    ['cpuinfo', ['cat', '/proc/cpuinfo']], ['kernel-version', ['uname', '-a']],
    ['display', ['dumpsys', '-t', '10', 'display']], ['sf', ['dumpsys', '-t', '10', 'SurfaceFlinger']],
    ['window', ['dumpsys', '-t', '10', 'window', 'displays']], ['size', ['wm', 'size']], ['density', ['wm', 'density']],
    ['sf-display-id', ['dumpsys', '-t', '10', 'SurfaceFlinger', '--display-id']], ['sf-layers', ['dumpsys', '-t', '10', 'SurfaceFlinger', '--list']],
    ['display-help', ['cmd', 'display', 'help']], ['services', ['dumpsys', '-l']], ['hal', ['lshal']],
    ['kernel', ['dmesg'], true]
  ].map(([name, args, privileged]) => ({ name, args, privileged }));
  for (const [name, directory] of Object.entries({ 'sys-class': '/sys/class', 'sys-drm': '/sys/class/drm', 'sys-graphics': '/sys/class/graphics', 'sys-display': '/sys/class/display', 'sys-lcd': '/sys/class/lcd', 'sys-vout': '/sys/class/vout', 'sys-video': '/sys/class/video', 'debugfs-dri': '/sys/kernel/debug/dri' })) jobs.push({ name, args: ['ls', '-l', directory], privileged: name === 'debugfs-dri' });
  for (const name of ['mode', 'modes', 'virtual_size', 'bits_per_pixel']) jobs.push({ name: 'fb0-' + name, args: ['cat', '/sys/class/graphics/fb0/' + name] });
  jobs.push({ name: 'drm-connectors', raw: fileReadScript(['/sys/class/drm/card*-*/status', '/sys/class/drm/card*-*/modes', '/sys/class/drm/card*-*/enabled']) });
  jobs.push({ name: 'drm-state', raw: fileReadScript(['/sys/kernel/debug/dri/*/state']), privileged: true });
  jobs.push({ name: 'display-mode', args: ['cat', '/sys/class/display/mode'] });
  if (includeAmlogic) {
    for (const name of AMLOGIC_FILES) jobs.push({ name: 'amlogic-lcd-' + name, raw: fileReadScript(['/sys/class/lcd/' + name, '/sys/class/lcd/lcd*/' + name]), privileged: true });
  }
  return jobs;
}
const cell = value => String(value ?? 'нет данных').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\|/g, '\\|').replace(/\r?\n/g, '<br>');
const link = filename => filename.split('/').map(encodeURIComponent).join('/');
async function filterLog(source, target) {
  try { await fs.access(source); } catch { return { lines: 0, matched: 0, available: false }; }
  const input = nativeFs.createReadStream(source); const output = nativeFs.createWriteStream(target);
  const outputDone = finished(output); outputDone.catch(() => {});
  let lines = 0, matched = 0;
  try {
    for await (const line of readline.createInterface({ input, crlfDelay: Infinity })) {
      lines++;
      if (RELEVANT.test(line)) { matched++; if (!output.write(line + '\n')) await once(output, 'drain'); }
    }
    output.end(); await outputDone; return { lines, matched, available: true };
  } catch (error) { input.destroy(); output.destroy(); await outputDone.catch(() => {}); throw error; }
}

class ResolutionSession {
  constructor(client, directory, model, options = {}) {
    this.client = client; this.directory = path.resolve(directory); this.model = model; this.streams = new Map(); this.queue = Promise.resolve();
    this.recorder = options.recorder || recordToDisk; this.jobBuilder = options.jobBuilder || captureJobs; this.onChange = options.onChange || (() => {}); this.busy = false; this.captureTask = null;
  }
  static async create(client, parent, serial, metadata = {}, options = {}) {
    const directory = path.join(path.resolve(parent), 'resolution-' + new Date().toISOString().replace(/[:.]/g, '-') + '-' + crypto.randomBytes(3).toString('hex'));
    await fs.mkdir(directory, { recursive: false }); await fs.mkdir(path.join(directory, 'streams')); await fs.mkdir(path.join(directory, 'stages')); await fs.mkdir(path.join(directory, 'photos'));
    const model = { schemaVersion: 1, kind: 'adb-resolution-diagnostics', serial, createdAt: new Date().toISOString(), status: 'active', metadata,
      options: { useSu: !!options.useSu, amlogic: options.amlogic || 'auto' }, stages: [], events: [], recordings: {} };
    const session = new ResolutionSession(client, directory, model, options); await session.mark('session-start', 'Сбор без изменения настроек; переключение выполняется вручную.'); return session;
  }
  static async open(client, directory, options = {}) {
    const model = JSON.parse((await fs.readFile(path.join(directory, 'session.json'), 'utf8')).replace(/^\ufeff/, ''));
    if (model.kind !== 'adb-resolution-diagnostics' || model.schemaVersion !== 1 || typeof model.serial !== 'string' || !Array.isArray(model.stages)) throw new Error('Неподдерживаемый файл диагностической сессии.');
    for (const stage of model.stages) if (!/^\d{2,4}-(4k|fhd|return-4k|logical-fhd)$/.test(stage.id)) throw new Error('Некорректный путь этапа в session.json.');
    const session = new ResolutionSession(client, directory, model, options);
    session.review = true; return session;
  }
  file(relative) {
    const absolute = path.resolve(this.directory, relative), rel = path.relative(this.directory, absolute);
    if (rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel)) throw new Error('Путь вне диагностической сессии.');
    return absolute;
  }
  async persist() {
    const operation = this.queue.then(async () => {
      const temporary = this.file('session.json.tmp'); await fs.writeFile(temporary, JSON.stringify(this.model, null, 2), 'utf8'); await fs.rename(temporary, this.file('session.json'));
    });
    this.queue = operation.catch(() => {}); await operation; this.onChange(this);
  }
  async mark(type, note = '') {
    const event = { at: new Date().toISOString(), type, note }; this.model.events.push(event);
    const operation = this.queue.then(() => fs.appendFile(this.file('timeline.jsonl'), JSON.stringify(event) + '\n', 'utf8'));
    this.queue = operation.catch(() => {}); await operation; await this.persist(); return event;
  }
  async startStreams() {
    if (this.review || this.streams.size) throw new Error('Эта сессия уже записывается или открыта для просмотра.');
    for (const [name, shell] of [['resolution_switch', "'logcat' '-b' 'all' '-v' 'threadtime'"], ['kernel_switch', this.model.options.useSu ? "'su' '-c' 'dmesg -w'" : "'dmesg' '-w'"]]) {
      const file = 'streams/' + name + '.log';
      const recording = this.recorder(this.client, ['shell', shell], this.file(file), { serial: this.model.serial, onExit: state => {
        this.model.recordings[name] = { file, ...state }; void this.persist().catch(() => {});
      } });
      this.streams.set(name, recording); this.model.recordings[name] = { file, ...recording.state };
      try { await recording.started; } catch (error) { this.model.recordings[name].error = error.message; }
      this.model.recordings[name] = { file, ...recording.state, error: this.model.recordings[name].error || recording.state.error };
    }
    await this.persist();
  }
  async runJob(job, signal) {
    const shell = job.raw || job.args.map(quoteShell).join(' ');
    if (job.privileged && this.model.options.useSu) return this.client.shell(this.model.serial, ['su', '-c', shell], { signal, timeoutMs: 12000, allowFailure: true, captureLimit: 32 * 1024 * 1024 });
    return job.raw ? this.client.rawShell(this.model.serial, shell, { signal, timeoutMs: 12000, allowFailure: true, captureLimit: 32 * 1024 * 1024 }) : this.client.shell(this.model.serial, job.args, { signal, timeoutMs: 15000, allowFailure: true, captureLimit: 32 * 1024 * 1024 });
  }
  async screenshot(stage, signal) {
    const temporary = '/data/local/tmp/adb-resolution-' + crypto.randomBytes(8).toString('hex') + '.png';
    const destination = this.file('stages/' + stage.id + '/screen.png');
    try {
      const result = await this.client.shell(this.model.serial, ['screencap', '-p', temporary], { timeoutMs: 15000, signal });
      if (statusOf(result) !== 'ok') throw new Error(result.text);
      await this.client.run(['pull', temporary, destination], { serial: this.model.serial, timeoutMs: 120000, signal });
      const handle = await fs.open(destination, 'r'); const header = Buffer.alloc(24);
      try { await handle.read(header, 0, 24, 0); } finally { await handle.close(); }
      if (!header.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) || header.toString('ascii', 12, 16) !== 'IHDR' || !header.readUInt32BE(16) || !header.readUInt32BE(20)) throw new Error('Полученный файл не является корректным PNG со сведениями о размере.');
      return { status: 'ok', capturedAt: new Date().toISOString(), file: 'stages/' + stage.id + '/screen.png', width: header.readUInt32BE(16), height: header.readUInt32BE(20) };
    } catch (error) { return { status: 'failed', error: error.message }; }
    finally { try { await this.client.shell(this.model.serial, ['rm', '-f', temporary], { timeoutMs: 5000, allowFailure: true }); } catch { /* The exact temporary path is recorded in the ADB command log. */ } }
  }
  capture(key, options = {}) {
    if (!STAGES[key]) return Promise.reject(new Error('Неизвестный этап диагностики.'));
    if (this.busy || this.review || this.model.status !== 'active') return Promise.reject(new Error('Сессия занята, завершена или открыта только для просмотра.'));
    this.busy = true;
    this.captureTask = this.captureInternal(key, options).finally(() => { this.busy = false; this.captureTask = null; this.onChange(this); });
    return this.captureTask;
  }
  async captureInternal(key, options) {
    const stage = { id: String(this.model.stages.length + 1).padStart(2, '0') + '-' + key, key, title: STAGES[key], startedAt: new Date().toISOString(), status: 'collecting', results: [], observations: {} };
    await fs.mkdir(this.file('stages/' + stage.id)); this.model.stages.push(stage); await this.mark('capture-start', stage.id);
    const texts = {};
    try {
      const ready = await this.client.run(['get-state'], { serial: this.model.serial, timeoutMs: 5000, signal: options.signal });
      if (ready.stdout.trim() !== 'device') throw new Error('Исходный ADB-транспорт не готов: ' + this.model.serial);
      options.onProgress?.('screenshot', 0, 1); stage.screenshot = await this.screenshot(stage, options.signal); await this.persist();
      let jobs = this.jobBuilder(false);
      for (let index = 0; index < jobs.length; index++) {
        if (options.signal?.aborted) throw new CancelledError();
        const job = jobs[index]; options.onProgress?.(job.name, index, jobs.length);
        const relative = 'stages/' + stage.id + '/' + job.name + '.txt', record = { name: job.name, file: relative, startedAt: new Date().toISOString(), command: job.raw || job.args.join(' '), useSu: !!job.privileged && this.model.options.useSu };
        try {
          const result = await this.runJob(job, options.signal);
          await fs.writeFile(this.file(relative), result.stdout + (result.stderr ? '\n[stderr]\n' + result.stderr : ''), 'utf8');
          Object.assign(record, { status: statusOf(result), exitCode: result.code, truncated: !!result.truncated });
          if (record.status === 'ok') texts[job.name] = result.stdout;
          if (job.name === 'properties') {
            stage.properties = properties(result.stdout);
            const amlogic = this.model.options.amlogic === 'yes' || this.model.options.amlogic !== 'no' && looksAmlogic(stage.properties);
            stage.amlogicDetected = looksAmlogic(stage.properties); stage.amlogicProbes = amlogic;
            if (amlogic) jobs = [...jobs, ...this.jobBuilder(true).filter(j => j.name.startsWith('amlogic-'))];
          }
        } catch (error) {
          record.status = error instanceof CancelledError ? 'cancelled' : 'failed'; record.error = error.message;
          await fs.writeFile(this.file(relative), error.message, 'utf8');
        }
        record.endedAt = new Date().toISOString(); stage.results.push(record); await this.persist();
      }
      if (options.signal?.aborted) throw new CancelledError();
      stage.status = 'captured';
    } catch (error) { stage.status = error instanceof CancelledError ? 'cancelled' : 'failed'; stage.error = error.message; }
    try { stage.logicalDisplay = parseDisplay(texts.size || '', texts.density || ''); } catch { stage.logicalDisplay = null; }
    stage.evidence = evidence([texts.display, texts.sf, texts['drm-state'], ...Object.entries(texts).filter(([key]) => key.startsWith('amlogic-')).map(([, text]) => text)].filter(Boolean).join('\n'));
    stage.endedAt = new Date().toISOString(); await this.mark('capture-end', stage.id + ': ' + stage.status);
    if (stage.error) throw new Error('Этап сохранён частично: ' + stage.error);
    return stage;
  }
  async observe(stageId, observations) {
    const stage = this.model.stages.find(s => s.id === stageId); if (!stage) throw new Error('Этап не найден.');
    stage.observations = { ...stage.observations, ...observations }; await this.mark('observations', stageId); return stage;
  }
  async addPhoto(stageId, source) {
    const stage = this.model.stages.find(s => s.id === stageId); if (!stage) throw new Error('Этап не найден.');
    const extension = path.extname(source).toLowerCase(); if (!['.png', '.jpg', '.jpeg', '.webp'].includes(extension)) throw new Error('Поддерживаются PNG, JPG и WebP.');
    const file = 'photos/' + stageId + '-' + crypto.randomBytes(6).toString('hex') + extension;
    await fs.copyFile(source, this.file(file), nativeFs.constants.COPYFILE_EXCL);
    (stage.photos ||= []).push(file); await this.mark('photo-attached', stageId); return file;
  }
  async stop(reason = 'finished') {
    if (this.busy) throw new Error('Дождитесь завершения снимка или отмените его.');
    if (!this.review) {
      for (const [name, stream] of this.streams) this.model.recordings[name] = { ...this.model.recordings[name], ...await stream.stop() };
      this.model.status = reason; this.model.endedAt = new Date().toISOString(); await this.mark('session-stop', reason);
    }
  }
  async report() {
    if (this.busy) throw new Error('Сначала завершите снимок этапа.');
    await fs.mkdir(this.file('reports'), { recursive: true });
    const first = this.model.stages.find(s => s.key === '4k'), fhd = this.model.stages.find(s => s.key === 'fhd');
    const stages = this.model.stages;
    const filtered = {};
    // Files actively being written are not filtered: finish the session first for a final archive.
    if (this.model.status !== 'active' || this.review) {
      for (const [name, recording] of Object.entries(this.model.recordings)) filtered[name] = await filterLog(this.file(recording.file), this.file('reports/' + name + '-filtered.txt'));
    }
    if (first && fhd) {
      const a = first.results.find(r => r.name === 'kernel' && r.status === 'ok'), b = fhd.results.find(r => r.name === 'kernel' && r.status === 'ok');
      if (a && b) {
        const old = new Set((await fs.readFile(this.file(a.file), 'utf8')).split(/\r?\n/));
        const delta = (await fs.readFile(this.file(b.file), 'utf8')).split(/\r?\n/).filter(line => line && !old.has(line));
        await fs.writeFile(this.file('reports/kernel-fhd-added-lines.txt'), delta.join('\n'), 'utf8');
      }
    }
    const problems = stages.flatMap(s => s.results.filter(r => r.status !== 'ok' || r.truncated).map(r => ({ stage: s.id, command: r.name, status: r.status, truncated: r.truncated, error: r.error })));
    await fs.writeFile(this.file('reports/comparison.json'), JSON.stringify({ serial: this.model.serial, stages, recordings: this.model.recordings, filtered, problems }, null, 2), 'utf8');
    const out = ['# Диагностика перехода 4K → Full HD', '', `Транспорт: ${cell(this.model.serial)}. Сессия: ${cell(this.model.status)}.`, '',
      'Сценарий не переключает видеорежим, не меняет Android Settings и не записывает параметры драйвера. Для скриншотов создаётся и удаляется временный PNG в /data/local/tmp.', '',
      '## Условия эксперимента', '', ...Object.entries(this.model.metadata).map(([key, value]) => `- ${cell(key)}: ${cell(value)}`), '',
      '## Собранные этапы', '', '| Этап | Начало (ПК) | Статус | Скриншот Android |', '|---|---|---|---|'];
    if (this.model.status === 'active') out.splice(4, 0, '**Промежуточный отчёт: запись ещё активна либо её завершение после сбоя не подтверждено.**', '');
    for (const stage of stages) out.push(`| ${cell(stage.title)} (${stage.id}) | ${cell(stage.startedAt)} | ${cell(stage.status)} | ${stage.screenshot?.status === 'ok' ? `[${stage.screenshot.width}×${stage.screenshot.height}](${link(stage.screenshot.file)})` : cell(stage.screenshot?.error || 'не получен')} |`);
    if (!first || !fhd) out.push('', '**Сравнение неполное: нужны отдельные этапы рабочего 4K и проблемного Full HD.**');
    const p = first?.properties || stages[0]?.properties || {};
    out.push('', '## Платформа по getprop', '', '| Свойство | Полученное значение |', '|---|---|');
    for (const key of ['ro.product.model', 'ro.product.board', 'ro.board.platform', 'ro.hardware', 'ro.soc.model', 'ro.soc.manufacturer', 'ro.build.version.release', 'ro.build.fingerprint']) out.push(`| ${key} | ${cell(p[key] || 'не задано')} |`);
    out.push('', '## Логический размер Android', '', '| Этап | Physical size из wm | Override size | Physical density | Override density |', '|---|---|---|---|---|');
    for (const stage of stages) { const d = stage.logicalDisplay || {}; out.push(`| ${cell(stage.title)} | ${cell(d.physicalSize)} | ${cell(d.overrideSize || 'нет / не прочитан')} | ${cell(d.physicalDensity)} | ${cell(d.overrideDensity || 'нет / не прочитан')} |`); }
    out.push('', 'Поля wm не доказывают физическое разрешение матрицы или HDMI-тайминг. Сопоставьте их с дампами и данными драйвера.', '', '## Поля Display / SurfaceFlinger / драйвера', '', '| Поле | Рабочий 4K | Full HD |', '|---|---|---|');
    for (const key of ['activeMode', 'supportedModes', 'modeId', 'DisplayDeviceInfo', 'refreshRate', 'HWC', 'layerStack', 'DisplayPowerState', 'timing']) out.push(`| ${key} | ${cell(first?.evidence?.[key]?.slice(0, 4).join('\n') || 'не найдено')} | ${cell(fhd?.evidence?.[key]?.slice(0, 4).join('\n') || 'не найдено')} |`);
    out.push('', 'Показаны фрагменты реальных строк, до четырёх на поле; порядок и названия зависят от прошивки. Для полного сравнения используйте кнопку «Сравнить дампы» и исходные TXT.', '', '## Физическая матрица и скриншот', '');
    for (const stage of stages) {
      out.push(`### ${stage.title}`, '', `Наблюдения оператора: ${cell(JSON.stringify(stage.observations || {}))}`, '');
      if (stage.screenshot?.status === 'ok') out.push(`![Скриншот Android: ${stage.title}](${link(stage.screenshot.file)})`, '');
      for (const photo of stage.photos || []) out.push(`[Фото физической матрицы](${link(photo)})`, '');
      const o = stage.observations || {};
      if (['pattern', 'color-cycle'].includes(o.physical) && o.screenshot === 'normal') out.push('На физической матрице отмечен тестовый шаблон, а на скриншоте — нормальный интерфейс. Это основание исследовать различия путей захвата и вывода, HWC и последующие узлы; по одному скриншоту нельзя подтвердить исправность HWC или причину сбоя.', '');
      else if (o.screenshot === 'black') out.push('Чёрный скриншот неоднозначен: проверьте secure/DRM-контент, выбор дисплея и ошибки захвата. Он сам по себе не подтверждает сбой композиции.', '');
      else if (o.screenshot === 'pattern') out.push('Оператор отметил тестовый шаблон и на скриншоте. Нужно выяснить, какой компонент формирует захватываемый шаблон; источник пока не установлен.', '');
    }
    out.push('## Непрерывные логи и метки', '', '| Поток | Статус | Байт stdout | Завершение / ошибка |', '|---|---|---:|---|');
    for (const [name, r] of Object.entries(this.model.recordings)) out.push(`| [${name}](${link(r.file)}) | ${cell(r.status)} | ${cell(r.bytes)} | ${cell(r.error || (r.expectedStop ? 'остановлен пользователем' : 'код ' + r.exitCode))} |`);
    out.push('', 'Потоки пишутся напрямую в файлы, stdout и stderr отдельно. Проверьте статусы и время завершения: полнота записи перехода не гарантируется при обрыве/отказе доступа. Фильтр выделяет тематические строки, а не только ошибки; совпадение слова error/lock не является диагнозом.', '', '[Метки времени и действий](timeline.jsonl)', '');
    for (const [name, stat] of Object.entries(filtered)) out.push(`- [${name}: тематические строки](reports/${name}-filtered.txt): ${stat.matched} из ${stat.lines}.`);
    out.push('', 'Если поток завершился до переключения, непрерывная запись перехода не подтверждена. Снимки dmesg могут содержать старые записи или потерять их при обороте буфера. kernel-fhd-added-lines.txt, когда он создан, содержит строки, отсутствовавшие в первом дампе; это не точная временная граница.', '', '## Недоступные данные и ошибки команд', '', '| Этап | Команда | Статус | Обрезан вывод |', '|---|---|---|---|');
    for (const problem of problems) out.push(`| ${problem.stage} | ${problem.command} | ${problem.status} | ${problem.truncated ? 'да' : 'нет'} |`);
    if (!problems.length) out.push('| — | — | не обнаружены | — |');
    out.push('', 'Permission denied и отсутствие sysfs/debugfs/HAL-команд описывают доступность интерфейса, а не неисправность панели. su используется только по выбору пользователя; adbd root и монтирование debugfs не выполняются.', '', '## Границы заключения', '',
      'Причина появления таблицы этим отчётом автоматически не устанавливается. PLL, V-by-One/LVDS/eDP, T-CON, VPU/скейлер и HWC остаются направлениями проверки, пока нет подтверждающих данных.', '',
      'Эксперимент с wm size — отдельный этап после исходных логов. Он меняет логическую область Android и может сохраняться после перезагрузки; это не эквивалент штатного переключения через меню.', '',
      'Оригиналы отчёта могут содержать серийные номера, MAC/IP и данные приложений. Фотографии добавляются вручную; автоматической анонимизации нет.', '',
      'Архитектура графики: [AOSP SurfaceFlinger/WindowManager](https://source.android.com/docs/core/graphics/surfaceflinger-windowmanager). Вывод sysfs/debugfs зависит от конкретного драйвера и прошивки; чтение LCD debug/test иногда возвращает справку, а не текущее состояние.', '');
    const filename = this.file('REPORT_RU.md'); await fs.writeFile(filename, out.join('\n'), 'utf8'); return filename;
  }
  async archive(destination) {
    if (this.model.status === 'active' && !this.review) throw new Error('Сначала завершите запись логов.');
    await this.report(); return createZip(this.directory, destination);
  }
}
module.exports = { ResolutionSession, STAGES, RELEVANT, properties, looksAmlogic, evidence, statusOf, captureJobs, fileReadScript, filterLog };
