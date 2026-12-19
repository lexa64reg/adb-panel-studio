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
