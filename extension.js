'use strict';

const vscode = require('vscode');
const { randomUUID } = require('node:crypto');
const providers = require('./lib/providers');
const { runAgent } = require('./lib/agent');
const { createTools } = require('./lib/local-tools');
const { createCheckpoints } = require('./lib/checkpoints');

const SECRET_PREFIX = 'dshremf.key.';
const HISTORY_LIMIT = 40;

const SYSTEM_PROMPT = [
  'You are dshremf, a coding assistant inside VS Code.',
  'Answer in the language of the user. Be concrete and short.',
  'Never claim a check or a test passed unless a tool result says so.',
  'When you show code, use fenced blocks with a language tag.'
].join(' ');

function workspaceRoot() {
  const folder = vscode.workspace.workspaceFolders?.[0];
  return folder ? folder.uri.fsPath : null;
}

function readConfig() {
  const config = vscode.workspace.getConfiguration('dshremf');
  return {
    provider: config.get('provider', 'openrouter'),
    model: config.get('model', ''),
    baseUrl: config.get('baseUrl', ''),
    agentMode: config.get('agentMode', true),
    maxSteps: Math.min(Math.max(Number(config.get('maxSteps', 20)) || 20, 1), 200),
    fullAccess: config.get('fullAccess', false)
  };
}

async function updateConfig(key, value) {
  await vscode.workspace.getConfiguration('dshremf').update(key, value, vscode.ConfigurationTarget.Global);
}

function htmlFor(webview, nonce) {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'; img-src data:;">
<style nonce="${nonce}">
:root { color-scheme: light dark; }
* { box-sizing: border-box; }
body { margin: 0; padding: 8px; font-family: var(--vscode-font-family); font-size: var(--vscode-font-size); color: var(--vscode-foreground); background: var(--vscode-sideBar-background); }
.bar { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; margin-bottom: 8px; }
.badge { font-size: 11px; padding: 2px 6px; border: 1px solid var(--vscode-panel-border); border-radius: 10px; opacity: .9; }
.badge.warn { border-color: var(--vscode-editorWarning-foreground); color: var(--vscode-editorWarning-foreground); }
button { font: inherit; font-size: 11px; padding: 3px 8px; color: var(--vscode-button-foreground); background: var(--vscode-button-background); border: 0; border-radius: 3px; cursor: pointer; }
button.secondary { color: var(--vscode-button-secondaryForeground); background: var(--vscode-button-secondaryBackground); }
button:disabled { opacity: .5; cursor: default; }
#log { min-height: 120px; max-height: none; overflow-y: auto; display: flex; flex-direction: column; gap: 8px; padding-bottom: 8px; }
.msg { padding: 6px 8px; border-radius: 6px; white-space: pre-wrap; overflow-wrap: anywhere; }
.msg.user { background: var(--vscode-input-background); border-left: 2px solid var(--vscode-focusBorder); }
.msg.assistant { background: var(--vscode-editor-background); border: 1px solid var(--vscode-panel-border); }
.msg.error { background: var(--vscode-inputValidation-errorBackground); border: 1px solid var(--vscode-inputValidation-errorBorder); color: var(--vscode-inputValidation-errorForeground); }
.meta { display: block; margin-top: 4px; font-size: 10px; opacity: .65; }
#activity { font-size: 11px; opacity: .75; min-height: 14px; margin: 4px 0; }
#input { width: 100%; min-height: 56px; resize: vertical; font: inherit; color: var(--vscode-input-foreground); background: var(--vscode-input-background); border: 1px solid var(--vscode-input-border, var(--vscode-panel-border)); border-radius: 4px; padding: 6px; }
.row { display: flex; gap: 6px; margin-top: 6px; justify-content: flex-end; }
.hint { font-size: 10px; opacity: .6; margin-top: 6px; white-space: pre-wrap; }
</style>
</head>
<body>
<div class="bar">
  <span class="badge" id="provider">provider</span>
  <span class="badge" id="model">model</span>
  <span class="badge" id="mode">agent</span>
  <span class="badge warn" id="key-state" hidden>no key</span>
  <button class="secondary" id="key">Key</button>
  <button class="secondary" id="agent-toggle">Agent</button>
  <button class="secondary" id="rewind">Rewind</button>
  <button class="secondary" id="clear">Clear</button>
</div>
<div id="log"></div>
<div id="activity"></div>
<textarea id="input" placeholder="Ask about this folder…"></textarea>
<div class="row">
  <button class="secondary" id="stop" disabled>Stop</button>
  <button id="send">Send</button>
</div>
<div class="hint" id="hint"></div>
<script nonce="${nonce}">
const vscode = acquireVsCodeApi();
const log = document.getElementById('log');
const input = document.getElementById('input');
const send = document.getElementById('send');
const stop = document.getElementById('stop');
const activity = document.getElementById('activity');
const hint = document.getElementById('hint');
const keyState = document.getElementById('key-state');
const modeBadge = document.getElementById('mode');
let busy = false;

function add(kind, text, meta) {
  const el = document.createElement('div');
  el.className = 'msg ' + kind;
  el.textContent = text;
  if (meta) { const m = document.createElement('span'); m.className = 'meta'; m.textContent = meta; el.appendChild(m); }
  log.appendChild(el);
  el.scrollIntoView({ block: 'end' });
}
function setBusy(value) {
  busy = value;
  send.disabled = value;
  stop.disabled = !value;
}
function status(message) {
  document.getElementById('provider').textContent = message.provider;
  document.getElementById('model').textContent = message.model;
  modeBadge.textContent = message.agentMode ? 'agent' : 'chat';
  modeBadge.style.opacity = message.agentMode ? '1' : '.6';
  keyState.hidden = message.hasKey;
  hint.textContent = message.hint || '';
}
send.addEventListener('click', () => {
  const text = input.value.trim();
  if (!text || busy) return;
  add('user', text);
  input.value = '';
  activity.textContent = '';
  vscode.postMessage({ type: 'send', text });
});
input.addEventListener('keydown', event => {
  if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); send.click(); }
});
stop.addEventListener('click', () => vscode.postMessage({ type: 'stop' }));
document.getElementById('clear').addEventListener('click', () => { log.textContent = ''; activity.textContent = ''; vscode.postMessage({ type: 'clear' }); });
document.getElementById('rewind').addEventListener('click', () => vscode.postMessage({ type: 'rewind' }));
document.getElementById('key').addEventListener('click', () => vscode.postMessage({ type: 'setKey' }));
document.getElementById('agent-toggle').addEventListener('click', () => vscode.postMessage({ type: 'toggleAgent' }));
window.addEventListener('message', event => {
  const message = event.data || {};
  switch (message.type) {
    case 'status': status(message); break;
    case 'assistant': add('assistant', message.text, message.meta); setBusy(false); break;
    case 'error': add('error', message.text); setBusy(false); break;
    case 'busy': setBusy(!!message.value); break;
    case 'activity': activity.textContent = message.text || ''; break;
    case 'cleared': log.textContent = ''; activity.textContent = ''; break;
  }
});
vscode.postMessage({ type: 'ready' });
</script>
</body>
</html>`;
}

class ChatViewProvider {
  constructor(context, checkpoints) {
    this.context = context;
    this.checkpoints = checkpoints;
    this.view = null;
    this.history = [];
    this.busy = false;
    this.abort = null;
  }

  resolveWebviewView(view) {
    this.view = view;
    view.webview.options = { enableScripts: true };
    const nonce = randomUUID().replace(/-/g, '');
    view.webview.html = htmlFor(view.webview, nonce);
    view.webview.onDidReceiveMessage(message => { void this.onMessage(message); });
    view.onDidDispose(() => { this.view = null; });
  }

  post(message) {
    void this.view?.webview.postMessage(message);
  }

  async postStatus() {
    const config = readConfig();
    let target = null;
    try { target = providers.resolveTarget(config); } catch { target = null; }
    const hasKey = config.provider === 'ollama' || !!await this.context.secrets.get(SECRET_PREFIX + config.provider);
    this.post({
      type: 'status',
      provider: config.provider,
      model: target?.model || 'not configured',
      agentMode: config.agentMode,
      hasKey,
      hint: hasKey ? '' : 'Set a provider API key with the Key button. Keys are stored in VS Code SecretStorage.'
    });
  }

  async onMessage(message) {
    switch (message?.type) {
      case 'ready': await this.postStatus(); break;
      case 'send': await this.send(String(message.text || '')); break;
      case 'stop': this.abort?.abort(); break;
      case 'clear': this.history = []; this.post({ type: 'cleared' }); break;
      case 'setKey': await this.commandSetKey(); await this.postStatus(); break;
      case 'toggleAgent': await updateConfig('agentMode', !readConfig().agentMode); await this.postStatus(); break;
      case 'rewind': await rewindOpen(this.checkpoints); break;
    }
  }

  async send(text) {
    if (this.busy) return;
    if (!text.trim()) return;
    const root = workspaceRoot();
    if (!root) { this.post({ type: 'error', text: 'Open a folder before asking for changes.' }); return; }
    let target;
    try { target = providers.resolveTarget(readConfig()); } catch (error) { this.post({ type: 'error', text: error.message }); return; }
    const config = readConfig();
    const apiKey = config.provider === 'ollama' ? '' : await this.context.secrets.get(SECRET_PREFIX + config.provider);
    if (config.provider !== 'ollama' && !apiKey) {
      this.post({ type: 'error', text: 'No API key for ' + config.provider + '. Use the Key button first.' });
      return;
    }
    this.busy = true;
    this.abort = new AbortController();
    this.post({ type: 'busy', value: true });
    const prior = this.history.slice(-HISTORY_LIMIT);
    try {
      let textOut;
      let meta;
      if (config.agentMode) {
        const runId = 'run-' + Date.now().toString(36) + '-' + randomUUID().slice(0, 8);
        let steps = 0;
        const tools = createTools({
          root,
          allowShell: false,
          confirmRun: request => confirmCommand(request, config),
          confirmWrite: request => confirmWrite(request, config),
          beforeWrite: async ({ absolute, content }) => {
            steps += 1;
            this.checkpoints.capture({ root, runId, step: steps, model: target.model, title: text.slice(0, 80), files: [{ absolute, content }] });
          },
          signal: this.abort.signal
        });
        const result = await runAgent({
          goal: text,
          history: prior,
          fullAccess: config.fullAccess,
          maxSteps: config.maxSteps,
          budgetUsd: 1,
          ask: async ({ messages, signal }) => {
            const answer = await providers.complete({ target, apiKey, messages, signal });
            return { content: answer.content, cost: { spent_usd: 0 }, execution: { model: answer.model } };
          },
          tools,
          onEvent: event => {
            if (event.type === 'step') this.post({ type: 'activity', text: 'step ' + event.step + ' of ' + event.maxSteps });
            else if (event.type === 'action') this.post({ type: 'activity', text: 'tool: ' + event.action.tool + (event.action.path ? ' ' + event.action.path : '') });
            else if (event.type === 'notice') this.post({ type: 'activity', text: event.text });
          },
          signal: this.abort.signal
        });
        textOut = result.text;
        meta = 'steps ' + result.steps + ' · ' + result.status;
      } else {
        const messages = [{ role: 'system', content: SYSTEM_PROMPT }, ...prior, { role: 'user', content: text }];
        const answer = await providers.complete({ target, apiKey, messages, signal: this.abort.signal });
        textOut = answer.content;
        meta = answer.model;
      }
      this.history.push({ role: 'user', content: text }, { role: 'assistant', content: textOut });
      this.history = this.history.slice(-HISTORY_LIMIT * 2);
      this.post({ type: 'assistant', text: textOut, meta });
    } catch (error) {
      this.post({ type: 'error', text: error?.message || String(error) });
    } finally {
      this.busy = false;
      this.abort = null;
      this.post({ type: 'busy', value: false });
      this.post({ type: 'activity', text: '' });
    }
  }

  async commandSetKey() {
    const providersList = providers.PROVIDERS.map(name => ({ label: name, description: name === 'ollama' ? 'no key required' : providers.DEFAULTS[name].baseUrl }));
    const pick = await vscode.window.showQuickPick(providersList, { placeHolder: 'Provider for the API key' });
    if (!pick) return;
    if (pick.label === 'ollama') {
      vscode.window.showInformationMessage('Ollama runs locally and needs no API key.');
      return;
    }
    const value = await vscode.window.showInputBox({ prompt: 'API key for ' + pick.label, password: true, ignoreFocusOut: true });
    if (value === undefined) return;
    if (!value.trim()) {
      await this.context.secrets.delete(SECRET_PREFIX + pick.label);
      vscode.window.showInformationMessage('Removed the ' + pick.label + ' key.');
      return;
    }
    await this.context.secrets.store(SECRET_PREFIX + pick.label, value.trim());
    vscode.window.showInformationMessage('Stored the ' + pick.label + ' key in SecretStorage.');
  }
}

async function confirmWrite(request, config) {
  if (config.fullAccess) return true;
  const content = typeof request?.content === 'string' ? request.content : '';
  const detail = (request?.operation || 'write') + ' ' + request?.path + '\n\n' + (content.length > 600 ? content.slice(0, 600) + '…' : content);
  const pick = await vscode.window.showWarningMessage('dshremf wants to write a file', { modal: true, detail }, 'Apply');
  return pick === 'Apply';
}

async function confirmCommand(request, config) {
  if (config.fullAccess) return true;
  const label = typeof request?.command === 'string' ? request.command : JSON.stringify(request ?? {});
  const pick = await vscode.window.showWarningMessage('dshremf wants to run a command', { modal: true, detail: label.slice(0, 600) }, 'Run');
  return pick === 'Run';
}

async function restoreRun(checkpoints, root, run, step) {
  const result = await checkpoints.restore({
    root,
    runId: run.id,
    step,
    inspect: async absolute => vscode.workspace.textDocuments.find(document => document.uri.fsPath === absolute) || null,
    confirm: async ({ path: relative, deletion, conflict }) => {
      const prompt = deletion
        ? 'Rewind will delete ' + relative + ' (it did not exist before).'
        : 'Rewind will restore ' + relative + (conflict ? ' (it changed since the edit).' : '.');
      const pick = await vscode.window.showWarningMessage(prompt, { modal: true }, 'Restore');
      return pick === 'Restore';
    },
    applyBuffer: async (absolute, text, document) => {
      if (!document || text === null) return;
      const edit = new vscode.WorkspaceEdit();
      const full = new vscode.Range(document.positionAt(0), document.positionAt(document.getText().length));
      edit.replace(document.uri, full, text);
      await vscode.workspace.applyEdit(edit);
      await document.save();
    }
  });
  vscode.window.showInformationMessage('Rewind: restored ' + result.restored + ', skipped ' + result.skipped + '.');
}

async function rewindLast(checkpoints) {
  const root = workspaceRoot();
  if (!root) return;
  const runs = checkpoints.list(root);
  if (!runs.length) { vscode.window.showInformationMessage('No checkpoints yet. They appear after dshremf edits a file.'); return; }
  const run = runs[0];
  await restoreRun(checkpoints, root, run, run.steps[0].step);
}

async function rewindOpen(checkpoints) {
  const root = workspaceRoot();
  if (!root) return;
  const runs = checkpoints.list(root);
  if (!runs.length) { vscode.window.showInformationMessage('No checkpoints yet. They appear after dshremf edits a file.'); return; }
  const runPick = await vscode.window.showQuickPick(
    runs.map(run => ({ label: run.title || 'Agent run', description: new Date(run.time).toISOString(), detail: run.steps.length + ' step(s)', run })),
    { placeHolder: 'Run to rewind' }
  );
  if (!runPick) return;
  const stepPick = await vscode.window.showQuickPick(
    runPick.run.steps.map(step => ({ label: 'step ' + step.step, description: step.files.join(', '), step })),
    { placeHolder: 'Restore from this step (and later steps)' }
  );
  if (!stepPick) return;
  await restoreRun(checkpoints, root, runPick.run, stepPick.step.step);
}

function activate(context) {
  const checkpoints = createCheckpoints(context.globalStorageUri?.fsPath);
  if (context.globalStorageUri?.fsPath) {
    try { checkpoints.prune(); } catch { /* Rewind fails closed if storage is unsafe. */ }
  }
  const view = new ChatViewProvider(context, checkpoints);

  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider('dshremf.chat', view, { webviewOptions: { retainContextWhenHidden: true } }),
    vscode.commands.registerCommand('dshremf.openChat', async () => {
      await vscode.commands.executeCommand('dshremf.chat.focus');
    }),
    vscode.commands.registerCommand('dshremf.setApiKey', async () => { await view.commandSetKey(); await view.postStatus(); }),
    vscode.commands.registerCommand('dshremf.selectModel', async () => {
      const config = readConfig();
      const target = providers.resolveTarget(config);
      const value = await vscode.window.showInputBox({ prompt: 'Model id for ' + config.provider, value: target.model, ignoreFocusOut: true });
      if (value === undefined) return;
      await updateConfig('model', value.trim());
      await view.postStatus();
    }),
    vscode.commands.registerCommand('dshremf.rewindLast', async () => rewindLast(checkpoints)),
    vscode.commands.registerCommand('dshremf.rewindOpen', async () => rewindOpen(checkpoints)),
    vscode.workspace.onDidChangeConfiguration(event => {
      if (event.affectsConfiguration('dshremf')) void view.postStatus();
    })
  );
}

function deactivate() {}

module.exports = { activate, deactivate };
