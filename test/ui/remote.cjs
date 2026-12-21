'use strict';
// Optional browser integration test. Install playwright-core outside the extension and set CHROME_PATH.
const { chromium } = require('playwright-core');
const path = require('node:path');
const assert = require('node:assert/strict');
const Module = require('node:module');
const load = Module._load;
Module._load = function (id, ...more) {
  return id === 'vscode' ? {} : load.call(this, id, ...more);
};
const { layout } = require('../../src/remote-ui');
Module._load = load;
const ui = path.join(__dirname, '../../src/web');
(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH, headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1140, height: 800 } });
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    // WebCodecs needs a secure context. Serve only synthetic content in memory.
    await page.route('https://studio.test/**', route =>
      route.fulfill({ contentType: 'text/html', body: '<!doctype html>' })
    );
    await page.goto('https://studio.test/');
    await page.setContent(
      '<!doctype html><meta charset="utf-8"><style>:root{--vscode-editor-background:#17191e;--vscode-editor-foreground:#eceff2;--vscode-sideBar-background:#20242a;--vscode-input-background:#15181d;--vscode-input-foreground:#eceff2;--vscode-descriptionForeground:#9ca8b6;--vscode-font-family:Segoe UI;--vscode-font-size:13px;--vscode-button-background:#1769bd;--vscode-button-foreground:white;--vscode-textLink-foreground:#62baff}</style>' +
        layout()
    );
    await page.addStyleTag({ path: path.join(ui, 'studio.css') });
    await page.evaluate(() => {
      window.out = [];
      window.acquireVsCodeApi = () => ({ postMessage: m => window.out.push(m) });
      window.paint = async (w, h) => {
        const c = document.createElement('canvas');
        c.width = w;
        c.height = h;
        const ctx = c.getContext('2d');
        ctx.fillStyle = '#15324a';
        ctx.fillRect(0, 0, w, h);
        ctx.fillStyle = '#a1defd';
        ctx.font = '36px sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText('Android · test', w / 2, h / 2);
        const blob = await new Promise(r => c.toBlob(r));
        window.postMessage({ type: 'frame', bytes: await blob.arrayBuffer(), ms: 140 }, '*');
      };
    });
    await page.addScriptTag({ path: path.join(ui, 'decoder.js') });
    await page.addScriptTag({ path: path.join(ui, 'remote.js') });
    await page.evaluate(async () => {
      window.postMessage({ type: 'identity', serial: 'MOCK_SERIAL' }, '*');
      await window.paint(1080, 1920);
    });
    await page.waitForSelector('#frame:visible', { timeout: 3000 });
    const box = await page.locator('#screen').boundingBox();
    const x = box.x + box.width / 2,
      y = box.y + box.height / 2;
    await page.mouse.click(box.x + 4, y);
    await page.mouse.click(x, y);
    await page.mouse.click(x, y, { delay: 510 });
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + 50, y + 80, { steps: 5 });
    await page.mouse.up();
    await page.mouse.wheel(0, 100);
    await page.keyboard.type('Test123');
    await page.keyboard.press('Enter');
    await page.mouse.click(x, y, { button: 'right' });
    await page.locator('#text').fill('Привет, мир 👋');
    await page.locator('#text').press('Control+Enter');
    await page.locator('[data-key="HOME"]').click();
    const messages = await page.evaluate(() => window.out);
    const actions = messages.filter(m => m.type === 'action').map(m => m.action);
    assert.deepEqual(actions[0], { type: 'tap', x: 0.5, y: 0.5 });
    assert.equal(actions[1].type, 'swipe');
    assert.ok(actions[1].ms >= 450);
    assert.equal(actions[2].type, 'swipe');
    assert.ok(actions[2].to.x > 0.5);
    assert.ok(actions.some(a => a.type === 'swipe' && a.to.y < a.y));
    for (const k of ['BACK', 'ENTER', 'HOME'])
      assert.ok(
        actions.some(a => a.key === k),
        k
      );
    assert.deepEqual(
      messages.filter(m => m.type === 'text').map(m => m.value),
      ['Test123', 'Привет, мир 👋']
    );
    if (process.env.STUDIO_UI_PREVIEW) await page.screenshot({ path: process.env.STUDIO_UI_PREVIEW });
    await page.setViewportSize({ width: 480, height: 740 });
    await page.evaluate(() => window.paint(3840, 2160));
    await page.waitForFunction(() => document.querySelector('#frame').naturalWidth === 3840);
    const b = await page.locator('#screen').boundingBox();
    await page.mouse.click(b.x + b.width * 0.75, b.y + b.height * 0.5);
    const a = await page.evaluate(() => window.out.filter(m => m.type === 'action').at(-1).action);
    assert.ok(Math.abs(a.x - 0.75) < 0.005 && Math.abs(a.y - 0.5) < 0.005);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await page.setViewportSize({ width: 1140, height: 800 });
    if (process.env.STUDIO_TEST_VP8)
      await page.evaluate(() => {
        const supported = VideoDecoder.isConfigSupported.bind(VideoDecoder);
        VideoDecoder.isConfigSupported = cfg =>
          cfg.codec === 'vp8' ? supported(cfg) : Promise.resolve({ supported: false });
      });
    await page.selectOption('#audio', 'raw');
    await page.click('#stream');
    await page.waitForFunction(() => window.out.some(m => m.type === 'startStream'), null, { timeout: 3500 });
    const codec = await page.evaluate(async () => {
      const request = window.out.find(m => m.type === 'startStream');
      if (request.audio !== 'raw') throw new Error('No PCM requested');
      const { id, codec } = request;
      const send = data => window.postMessage({ ...data, id }, '*');
      const canvas = document.createElement('canvas');
      canvas.width = 320;
      canvas.height = 180;
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#ff4422';
      ctx.fillRect(0, 0, 320, 180);
      send({ type: 'session', codec, width: 320, height: 180, nativeWidth: 3840, nativeHeight: 2160 });
      send({ type: 'audioData', codec: 'raw', bytes: new ArrayBuffer(1920), pts: 0 });
      const encoder = new VideoEncoder({
        output: chunk => {
          const bytes = new ArrayBuffer(chunk.byteLength);
          chunk.copyTo(bytes);
          send({ type: 'videoData', codec, key: true, pts: chunk.timestamp, bytes });
        },
        error: e => {
          throw e;
        }
      });
      encoder.configure({
        width: 320,
        height: 180,
        framerate: 30,
        bitrate: 1000000,
        latencyMode: 'realtime',
        ...(codec === 'h264' ? { codec: 'avc1.42E01E', avc: { format: 'annexb' } } : { codec: 'vp8' })
      });
      const f = new VideoFrame(canvas, { timestamp: 30000 });
      encoder.encode(f, { keyFrame: true });
      f.close();
      await encoder.flush();
      encoder.close();
      return codec;
    });
    await page.waitForSelector('#live:visible', { timeout: 5000 });
    assert.ok(
      await page.evaluate(
        () => document.querySelector('#live').getContext('2d').getImageData(16, 16, 1, 1).data[0] > 220
      )
    );
    const box2 = await page.locator('#screen').boundingBox();
    await page.mouse.click(box2.x + box2.width / 2, box2.y + box2.height / 2);
    const tap = await page.evaluate(() => window.out.filter(m => m.type === 'action').at(-1));
    assert.equal(tap.width, 3840);
    assert.equal(tap.height, 2160);
    assert.ok(Math.abs(tap.action.x - 0.5) < 0.005);
    await page.evaluate(() =>
      window.postMessage(
        { type: 'streamError', id: window.out.find(m => m.type === 'startStream').id, error: 'AudioEncoder' },
        '*'
      )
    );
    await page.waitForSelector('#muted:visible', { timeout: 3000 });
    await page.evaluate(() => window.paint(3840, 2160));
    await page.waitForSelector('#frame:visible', { timeout: 3000 });
    await page.click('#muted');
    await page.waitForFunction(() => window.out.some(m => m.type === 'startStream' && m.audio === 'off'), null, {
      timeout: 3000
    });
    await page.click('#stream');
    assert.ok(await page.evaluate(() => window.out.filter(m => m.type === 'stopStream').length === 2));
    console.log('WebCodecs · ' + codec + ', RAW audio, scaled input, ADB recovery and silent retry passed.');
    assert.deepEqual(errors, []);
    console.log(
      'Remote browser: letterbox, tap, hold, drag, scroll, keyboard, Unicode, buttons, resize and rotation passed.'
    );
  } finally {
    await browser.close();
  }
})().catch(e => {
  console.error(e);
  process.exitCode = 1;
});
