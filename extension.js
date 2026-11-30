const vscode = require('vscode');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { getHtml } = require('./webview');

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
    prompt: 'Title for this saved text',
    value: titleFromText(text)
  });
  if (title === undefined) return false; // cancelled
  store.add(title.trim() || titleFromText(text), text, 'paste');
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
  }

  resolveWebviewView(view) {
    this.view = view;
    view.webview.options = { enableScripts: true };
    view.webview.html = getHtml(view.webview.cspSource);

    view.webview.onDidReceiveMessage(async (msg) => {
      switch (msg.type) {
        case 'ready':
          this.refresh();
          break;
        case 'save': {
          const text = String(msg.content || '');
          if (!text.trim()) {
            vscode.window.showWarningMessage('DevAssist: there is no text to save.');
            return;
          }
          const title = String(msg.title || '').trim() || titleFromText(text);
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
      items: this.store.search(this.lastQuery)
    });
  }
}

/* ------------------------------ Activation ----------------------------- */
function activate(context) {
  const store = new Store(path.join(context.globalStorageUri.fsPath, 'items'));
  const sidebar = new SidebarProvider(context, store);

  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider('devAssist.sidebar', sidebar),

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
