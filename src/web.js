'use strict';
const vscode = require('vscode');
const crypto = require('node:crypto');
function view(context, id, title, script, markup) {
  const root = vscode.Uri.joinPath(context.extensionUri, 'src', 'web');
  const panel = vscode.window.createWebviewPanel('adbPanel.' + id, title, vscode.ViewColumn.Active, {
    enableScripts: true,
    retainContextWhenHidden: true,
    localResourceRoots: [root]
  });
  const w = panel.webview;
  const nonce = crypto.randomBytes(20).toString('hex');
  const asset = name => w.asWebviewUri(vscode.Uri.joinPath(root, name));
  w.html = `<!doctype html><html lang="ru"><head><meta charset="utf-8">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src blob: data:; style-src ${w.cspSource}; script-src 'nonce-${nonce}';">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <link rel="stylesheet" href="${asset('studio.css')}"></head><body>${markup}
  ${script === 'remote' ? `<script nonce="${nonce}" src="${asset('decoder.js')}"></script>` : ''}
  <script nonce="${nonce}" src="${asset(script + '.js')}"></script></body></html>`;
  context.subscriptions.push(panel);
  return panel;
}
module.exports = { view };
