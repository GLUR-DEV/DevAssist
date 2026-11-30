const vscode = require('vscode');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { getHtml } = require('./webview');
const { SCOPES, findRepoRoot, captureChanges, previousVersion, githubRepo } = require('./git');
const gemini = require('./gemini');

/* ---------------------------- Storage layer ---------------------------- */
// Each saved item = <id>.txt (content) + an entry in index.json (metadata).
// Lives in VS Code's per-extension global storage folder on the local disk.
class Store {
  constructor(dir) {
    this.dir = dir;
    this.indexPath = path.join(dir, 'index.json');
    fs.mkdirSync(dir, { recursive: true });
  }

  _readIndex() {
    try {
      return JSON.parse(fs.readFileSync(this.indexPath, 'utf8'));
    } catch {
      return [];
    }
  }

  _writeIndex(items) {
    fs.writeFileSync(this.indexPath, JSON.stringify(items, null, 2), 'utf8');
  }

  filePath(id) {
    return path.join(this.dir, `${id}.txt`);
  }

  list() {
    return this._readIndex().sort((a, b) => b.createdAt - a.createdAt);
  }

  add(title, content, source) {
    const id = crypto.randomUUID();
    fs.writeFileSync(this.filePath(id), content, 'utf8');
    const items = this._readIndex();
    items.push({ id, title, source, createdAt: Date.now(), size: Buffer.byteLength(content) });
    this._writeIndex(items);
    return id;
  }

  getContent(id) {
    try {
      return fs.readFileSync(this.filePath(id), 'utf8');
    } catch {
      return '';
    }
  }

  remove(id) {
    this._writeIndex(this._readIndex().filter((i) => i.id !== id));
    try {
      fs.unlinkSync(this.filePath(id));
    } catch {
      /* already gone */
    }
  }

  // Case-insensitive search across titles and content.
  search(query) {
    const q = query.trim().toLowerCase();
    if (!q) return this.list().map((i) => ({ ...i, snippet: '' }));
    const results = [];
    for (const item of this.list()) {
      const content = this.getContent(item.id);
      const idx = content.toLowerCase().indexOf(q);
      const titleMatch = item.title.toLowerCase().includes(q);
      if (idx === -1 && !titleMatch) continue;
      let snippet = '';
      if (idx !== -1) {
        const start = Math.max(0, idx - 30);
        snippet = (start > 0 ? '…' : '') + content.slice(start, idx + q.length + 60).replace(/\s+/g, ' ');
      }
      results.push({ ...item, snippet });
    }
    return results;
  }
}

/* ------------------------------ Presets -------------------------------- */
// Read-only prompts shipped with the extension in <extension>/presets/*.txt.
// The file name (without .txt) is used as the title.
function listPresets(presetsDir) {
  let files = [];
  try {
    files = fs.readdirSync(presetsDir).filter((f) => f.toLowerCase().endsWith('.txt'));
  } catch {
    return [];
  }
  return files
    .map((f) => {
      const full = path.join(presetsDir, f);
      let size = 0;
      try { size = fs.statSync(full).size; } catch { /* ignore */ }
      return { id: f, title: path.basename(f, path.extname(f)), size };
    })
    .sort((a, b) => a.title.localeCompare(b.title));
}

/* ------------------------------ Settings ------------------------------- */
const API_KEY_SECRET = 'devAssist.apiKey';
const MODEL_KEY = 'devAssist.model';
const DEFAULT_MODEL = 'gemini-3.5-flash-lite';
const BASE_BRANCH_KEY = 'devAssist.baseBranch';
const SCOPE_KEY = 'devAssist.diffScope';
const CAPTURE_KEY = 'devAssist.captureMode';
const DEFAULTS = { baseBranch: 'main', diffScope: 'uncommittedNoUntracked', captureMode: 'onRun' };
const CAPTURE_MODES = ['onRun', 'live'];
const LARGE_DIFF = 500 * 1024; // ask before sending diffs bigger than this

function getSettings(context) {
  const g = (k, d) => context.globalState.get(k, d);
  return {
    model: g(MODEL_KEY, DEFAULT_MODEL),
    baseBranch: g(BASE_BRANCH_KEY, DEFAULTS.baseBranch),
    diffScope: g(SCOPE_KEY, DEFAULTS.diffScope),
    captureMode: g(CAPTURE_KEY, DEFAULTS.captureMode)
  };
}

function workspaceDir() {
  const f = vscode.workspace.workspaceFolders;
  return f && f.length ? f[0].uri.fsPath : null;
}

/* ------------------------- Git change memory -------------------------- */
// Holds the last captured changes. In "live" mode it is kept up to date by a
// file watcher; in "onRun" mode it is refreshed right before a preset runs.
class ChangeMemory {
  constructor(context, onChange) {
    this.context = context;
    this.onChange = onChange;
    this.snapshot = null; // result of captureChanges, or { error }
    this.watcher = undefined;
    this.timer = undefined;
  }

  async capture() {
    const s = getSettings(this.context);
    try {
      this.snapshot = await captureChanges(workspaceDir(), { scope: s.diffScope, baseBranch: s.baseBranch });
    } catch (err) {
      const root = await findRepoRoot(workspaceDir());
      this.snapshot = { inRepo: !!root, root, error: err.message };
    }
    this.onChange();
    return this.snapshot;
  }

  applyMode() {
    const live = getSettings(this.context).captureMode === 'live';
    if (live && !this.watcher) {
      this.watcher = vscode.workspace.createFileSystemWatcher('**/*');
      const schedule = () => {
        clearTimeout(this.timer);
        this.timer = setTimeout(() => this.capture(), 1000);
      };
      this.watcher.onDidChange(schedule);
      this.watcher.onDidCreate(schedule);
      this.watcher.onDidDelete(schedule);
    } else if (!live && this.watcher) {
      this.watcher.dispose();
      this.watcher = undefined;
      clearTimeout(this.timer);
    }
    return this.capture();
  }

  dispose() {
    if (this.watcher) this.watcher.dispose();
    clearTimeout(this.timer);
  }

  // Short status line for the sidebar.
  status() {
    const s = this.snapshot;
    const mode = getSettings(this.context).captureMode === 'live' ? 'live' : 'captured on Run';
    if (!s) return { inRepo: false, text: 'Checking for a git repository…' };
    if (!s.inRepo) return { inRepo: false, text: 'Not a git repository — presets run without change context.' };
    if (s.error) return { inRepo: true, text: 'Git repository · ' + s.error };
    const vs = s.scope === 'branch' ? `vs ${s.base}` : 'uncommitted';
    return { inRepo: true, text: `Git repository · ${s.branch || '(no branch)'} · ${s.files} changed file(s) ${vs} · ${mode}` };
  }
}

const CHANGELOG_PRESET = 'GenerateChangelog.txt';

// Reads "version" from package.json in the repo root (or the workspace folder).
async function detectVersion() {
  const dir = workspaceDir();
  if (!dir) return '';
  const root = (await findRepoRoot(dir)) || dir;
  try {
    const v = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version;
    return typeof v === 'string' ? v : '';
  } catch {
    return '';
  }
}

// Changelog prompt: metadata lines, the preset text, then the diff after "## Git diff".
function buildChangelogPrompt(presetText, snap, meta) {
  const lines = [`Version: ${meta.version}`, `Date: ${meta.date}`];
  if (meta.previous) lines.push(`Previous: ${meta.previous}`);
  if (meta.repo) lines.push(`Repo: ${meta.repo}`);
  let body = presetText.trim();
  if (!/^## Git diff\s*$/m.test(body)) body += '\n\n## Git diff';
  return lines.join('\n') + '\n\n' + body + '\n' + snap.diff;
}

// Splits "===FILE: name===" blocks (ending at the next marker or ===END===). [] when none.
function splitFiles(text) {
  const re = /^===FILE:\s*(.+?)\s*===\s*$/gm;
  const marks = [];
  let m;
  while ((m = re.exec(text))) marks.push({ name: m[1], start: m.index, bodyStart: re.lastIndex });
  return marks.map((mk, i) => {
    let end = i + 1 < marks.length ? marks[i + 1].start : text.length;
    const endMark = text.slice(mk.bodyStart, end).search(/^===END===\s*$/m);
    if (endMark !== -1) end = mk.bodyStart + endMark;
    const name = path.basename(mk.name).replace(/[^0-9A-Za-z._-]/g, '_') || `file${i + 1}.md`;
    return { name, content: text.slice(mk.bodyStart, end).trim() + '\n' };
  });
}

function localDate() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

function buildPrompt(presetText, snap) {
  let prompt = presetText.trim() +
    '\n\nRespond in plain text only. Do not wrap the answer in code fences and do not produce files or attachments.';
  if (snap && snap.inRepo && snap.diff) {
    const what = snap.scope === 'branch'
      ? `all changes on the current branch (${snap.branch}) compared to ${snap.base}, including uncommitted changes`
      : 'the uncommitted local changes compared to the latest commit';
    prompt += `\n\n--- CONTEXT: ${what}, as a unified git diff ---\n` + snap.diff;
  }
  return prompt;
}

async function runPreset(context, memory, presetsDir, preset, version) {
  const isChangelog = preset.id === CHANGELOG_PRESET;
  version = String(version || '').trim().replace(/^v/i, '');
  if (isChangelog && !version) {
    vscode.window.showWarningMessage('DevAssist: enter a version number before generating a changelog.');
    return;
  }
  const apiKey = await context.secrets.get(API_KEY_SECRET);
  if (!apiKey) {
    const pick = await vscode.window.showWarningMessage('DevAssist: set your API key first.', 'Open Settings');
    if (pick) vscode.commands.executeCommand('devAssist.openSettings');
    return;
  }
  const settings = getSettings(context);
  const presetText = fs.readFileSync(path.join(presetsDir, preset.id), 'utf8');

  const snap = settings.captureMode === 'live' && memory.snapshot ? memory.snapshot : await memory.capture();
  if (isChangelog) {
    // A changelog is generated from the diff, so it can't run without one.
    if (!snap.inRepo) return vscode.window.showWarningMessage('DevAssist: open a git repository to generate a changelog.');
    if (snap.error) return vscode.window.showWarningMessage(`DevAssist: could not read git changes — ${snap.error}`);
    if (!snap.diff) return vscode.window.showWarningMessage('DevAssist: no changes were found to build a changelog from.');
  } else if (snap.error) {
    const pick = await vscode.window.showWarningMessage(`DevAssist: could not read git changes — ${snap.error}`, 'Run without changes');
    if (!pick) return;
  } else if (!snap.inRepo || !snap.diff) {
    const why = !snap.inRepo ? 'This folder is not a git repository' : 'No changes were found';
    const pick = await vscode.window.showWarningMessage(`DevAssist: ${why}. Run "${preset.title}" without change context?`, 'Run anyway');
    if (!pick) return;
  }

  const prompt = isChangelog
    ? buildChangelogPrompt(presetText, snap, {
        version,
        date: localDate(),
        previous: await previousVersion(snap.root, version),
        repo: await githubRepo(snap.root)
      })
    : buildPrompt(presetText, snap.error ? null : snap);
  const bytes = Buffer.byteLength(prompt);
  if (bytes > LARGE_DIFF) {
    const pick = await vscode.window.showWarningMessage(
      `DevAssist: this request is ${(bytes / 1024).toFixed(0)} KB. Send it to ${settings.model} anyway?`,
      { modal: true },
      'Send'
    );
    if (pick !== 'Send') return;
  }

  let output;
  try {
    output = await vscode.window.withProgress(
      { location: vscode.ProgressLocation.Notification, title: `DevAssist: running "${preset.title}" on ${settings.model}…`, cancellable: true },
      (_p, token) => gemini.generate({ apiKey, model: settings.model, prompt, token })
    );
  } catch (err) {
    vscode.window.showErrorMessage(`DevAssist: ${err.message}`);
    return;
  }
  if (isChangelog) {
    // Save each ===FILE: name=== block to <repo>/output/v<version>/<name>, overwriting.
    const files = splitFiles(output);
    if (!files.length) {
      vscode.window.showErrorMessage('DevAssist: the model did not return any ===FILE: blocks, so nothing was saved. The raw reply is open in a new tab.');
      const raw = await vscode.workspace.openTextDocument({ content: output, language: 'plaintext' });
      await vscode.window.showTextDocument(raw, { preview: false });
      return;
    }
    const safe = version.replace(/[^0-9A-Za-z.+_-]/g, '_');
    const outDir = path.join(snap.root, 'output', `v${safe}`);
    const written = [];
    try {
      fs.mkdirSync(outDir, { recursive: true });
      for (const f of files) {
        const p = path.join(outDir, f.name);
        fs.writeFileSync(p, f.content, 'utf8');
        written.push(p);
      }
    } catch (err) {
      vscode.window.showErrorMessage(`DevAssist: could not save to ${outDir}: ${err.message}`);
      return;
    }
    for (const p of written) {
      const d = await vscode.workspace.openTextDocument(vscode.Uri.file(p));
      await vscode.window.showTextDocument(d, { preview: false });
    }
    vscode.window.showInformationMessage(
      `DevAssist: saved ${files.map((f) => f.name).join(' and ')} to output/v${safe}/`
    );
    return;
  }

  const doc = await vscode.workspace.openTextDocument({ content: output, language: 'plaintext' });
  await vscode.window.showTextDocument(doc, { preview: false });
}

/* ------------------------------ Helpers -------------------------------- */
function titleFromText(text) {
  const firstLine = text.trim().split(/\r?\n/)[0] || 'Untitled';
  return firstLine.length > 50 ? firstLine.slice(0, 50) + '…' : firstLine;
}

async function openItem(store, id) {
  const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(store.filePath(id)));
  await vscode.window.showTextDocument(doc, { preview: false });
}

async function confirmAndDelete(store, item) {
  const choice = await vscode.window.showWarningMessage(
    `Delete "${item.title}"? This cannot be undone.`,
    { modal: true },
    'Delete'
  );
  if (choice !== 'Delete') return false;
  store.remove(item.id);
  return true;
}

async function addFromFiles(store) {
  const uris = await vscode.window.showOpenDialog({
    canSelectMany: true,
    openLabel: 'Add to DevAssist',
    filters: { 'Text files': ['txt'] }
  });
  if (!uris || uris.length === 0) return 0;
  let count = 0;
  for (const uri of uris) {
    try {
      const content = fs.readFileSync(uri.fsPath, 'utf8');
      store.add(path.basename(uri.fsPath), content, 'file');
      count++;
    } catch (err) {
      vscode.window.showErrorMessage(`Could not read ${uri.fsPath}: ${err.message}`);
    }
  }
  if (count) vscode.window.showInformationMessage(`DevAssist: added ${count} file(s).`);
  return count;
}

async function addFromClipboard(store) {
  const text = await vscode.env.clipboard.readText();
  if (!text || !text.trim()) {
    vscode.window.showWarningMessage('DevAssist: the clipboard is empty.');
    return false;
  }
  const title = await vscode.window.showInputBox({
    prompt: 'Title for this saved text (required)',
    value: titleFromText(text),
    validateInput: (v) => (v.trim() ? undefined : 'A title is required.')
  });
  if (title === undefined) return false; // cancelled
  store.add(title.trim(), text, 'paste');
  vscode.window.showInformationMessage('DevAssist: saved clipboard text.');
  return true;
}

function toQuickPickItems(results) {
  return results.map((r) => ({
    label: r.title,
    description: new Date(r.createdAt).toLocaleString(),
    detail: r.snippet || undefined,
    id: r.id
  }));
}

/* --------------------------- Sidebar provider -------------------------- */
class SidebarProvider {
  constructor(context, store) {
    this.context = context;
    this.store = store;
    this.view = undefined;
    this.lastQuery = '';
    this.presetsDir = path.join(context.extensionPath, 'presets');
    this.memory = new ChangeMemory(context, () => this.refresh());
    context.subscriptions.push(this.memory);
  }

  async sendVersion() {
    if (this.view) this.view.webview.postMessage({ type: 'version', version: await detectVersion() });
  }

  async openSettings() {
    // Make sure the sidebar is visible, then show the settings form inside it.
    await vscode.commands.executeCommand('devAssist.sidebar.focus');
    if (!this.view) return;
    const apiKey = (await this.context.secrets.get(API_KEY_SECRET)) || '';
    this.view.webview.postMessage({ type: 'showSettings', apiKey, ...getSettings(this.context) });
  }

  resolveWebviewView(view) {
    this.view = view;
    view.webview.options = { enableScripts: true };
    view.webview.html = getHtml(view.webview.cspSource);

    view.webview.onDidReceiveMessage(async (msg) => {
      switch (msg.type) {
        case 'ready':
          this.refresh();
          if (!this.memory.snapshot) this.memory.applyMode();
          this.sendVersion();
          break;
        case 'save': {
          const text = String(msg.content || '');
          if (!text.trim()) {
            vscode.window.showWarningMessage('DevAssist: there is no text to save.');
            return;
          }
          const title = String(msg.title || '').trim();
          if (!title) {
            vscode.window.showWarningMessage('DevAssist: a title is required.');
            return;
          }
          this.store.add(title, text, 'paste');
          this.view.webview.postMessage({ type: 'saved' });
          this.refresh();
          break;
        }
        case 'upload':
          await addFromFiles(this.store);
          this.refresh();
          break;
        case 'search':
          this.lastQuery = String(msg.query || '');
          this.refresh();
          break;
        case 'open':
          await openItem(this.store, msg.id);
          break;
        case 'openPreset': {
          const preset = listPresets(this.presetsDir).find((p) => p.id === msg.id);
          if (!preset) return;
          const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(path.join(this.presetsDir, preset.id)));
          await vscode.window.showTextDocument(doc, { preview: false });
          break;
        }
        case 'runPreset': {
          const preset = listPresets(this.presetsDir).find((p) => p.id === msg.id);
          if (preset) await runPreset(this.context, this.memory, this.presetsDir, preset, msg.version);
          break;
        }
        case 'saveSettings': {
          const apiKey = String(msg.apiKey || '');
          const model = String(msg.model || '').trim() || DEFAULT_MODEL;
          if (apiKey) await this.context.secrets.store(API_KEY_SECRET, apiKey);
          else await this.context.secrets.delete(API_KEY_SECRET);
          await this.context.globalState.update(MODEL_KEY, model);
          await this.context.globalState.update(BASE_BRANCH_KEY, String(msg.baseBranch || '').trim() || DEFAULTS.baseBranch);
          await this.context.globalState.update(SCOPE_KEY, SCOPES.includes(msg.diffScope) ? msg.diffScope : DEFAULTS.diffScope);
          await this.context.globalState.update(CAPTURE_KEY, CAPTURE_MODES.includes(msg.captureMode) ? msg.captureMode : DEFAULTS.captureMode);
          this.memory.applyMode();
          this.view.webview.postMessage({ type: 'settingsSaved' });
          break;
        }
        case 'delete': {
          const item = this.store.list().find((i) => i.id === msg.id);
          if (item && (await confirmAndDelete(this.store, item))) this.refresh();
          break;
        }
      }
    });
  }

  refresh() {
    if (!this.view) return;
    this.view.webview.postMessage({
      type: 'items',
      items: this.store.search(this.lastQuery),
      presets: listPresets(this.presetsDir),
      git: this.memory.status()
    });
  }
}

/* ------------------------------ Activation ----------------------------- */
function activate(context) {
  const store = new Store(path.join(context.globalStorageUri.fsPath, 'items'));
  const sidebar = new SidebarProvider(context, store);

  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider('devAssist.sidebar', sidebar),

    vscode.commands.registerCommand('devAssist.openSettings', () => sidebar.openSettings()),

    vscode.workspace.onDidChangeWorkspaceFolders(() => {
      sidebar.memory.capture();
      sidebar.sendVersion();
    }),

    vscode.commands.registerCommand('devAssist.addFromFile', async () => {
      await addFromFiles(store);
      sidebar.refresh();
    }),

    vscode.commands.registerCommand('devAssist.addFromClipboard', async () => {
      await addFromClipboard(store);
      sidebar.refresh();
    }),

    vscode.commands.registerCommand('devAssist.list', async () => {
      const items = store.list();
      if (!items.length) return vscode.window.showInformationMessage('DevAssist: nothing saved yet.');
      const pick = await vscode.window.showQuickPick(toQuickPickItems(items.map((i) => ({ ...i, snippet: '' }))), {
        placeHolder: 'Select a saved text to open'
      });
      if (pick) await openItem(store, pick.id);
    }),

    vscode.commands.registerCommand('devAssist.search', async () => {
      const query = await vscode.window.showInputBox({ prompt: 'Search saved text (titles and contents)' });
      if (!query) return;
      const results = store.search(query);
      if (!results.length) return vscode.window.showInformationMessage(`DevAssist: no matches for "${query}".`);
      const pick = await vscode.window.showQuickPick(toQuickPickItems(results), {
        placeHolder: `${results.length} match(es) — select one to open`,
        matchOnDetail: true
      });
      if (pick) await openItem(store, pick.id);
    }),

    vscode.commands.registerCommand('devAssist.delete', async () => {
      const items = store.list();
      if (!items.length) return vscode.window.showInformationMessage('DevAssist: nothing saved yet.');
      const pick = await vscode.window.showQuickPick(toQuickPickItems(items.map((i) => ({ ...i, snippet: '' }))), {
        placeHolder: 'Select a saved text to delete'
      });
      if (pick && (await confirmAndDelete(store, items.find((i) => i.id === pick.id)))) sidebar.refresh();
    })
  );
}

function deactivate() {}

module.exports = { activate, deactivate };
