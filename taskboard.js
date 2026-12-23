// Lets Task Board (a desktop app) put a prompt into the Claude Code chat that is open in this window.
// The prompt is only placed in the message box. It is never sent.
//
// Every window listens on its own named pipe, which other PCs and websites cannot reach:
//   \\.\pipe\taskboard-prompts-<process id>
// One request per connection, one line of JSON each way:
//   { type: 'hello' }                      -> { protocol, version, folders, open, chat }
//   { type: 'prompt', text, step, wait }   -> { result: 'placed' | 'no-chat' | 'not-in-front' | 'failed' }
const vscode = require('vscode');
const net = require('net');

const PROTOCOL = 1;
const FOCUS_CHAT = 'claude-vscode.focus'; // goes to the chat that was used last
const MAX_REQUEST = 1024 * 1024;
const CHAT_LOAD_MS = 2000; // a chat that VS Code only now shows does not take text before it has loaded

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const claudeTabs = () => vscode.window.tabGroups.all.flatMap((group) => group.tabs)
  .filter((tab) => tab.input instanceof vscode.TabInputWebview && /claudeVSCodePanel$/.test(tab.input.viewType));

class TaskBoardLink {
  constructor(version, log) {
    this.version = version;
    this.log = log;
    this.shownSince = new WeakMap(); // Claude Code tab -> when it was first seen in front
    this.queue = Promise.resolve();
    this.noteShownTabs();
    this.tabWatcher = vscode.window.tabGroups.onDidChangeTabs(() => this.noteShownTabs());
    this.server = net.createServer((socket) => this.serve(socket));
    this.server.on('error', (err) => log(`Task Board link: ${err.message}`));
    if (process.platform === 'win32') this.server.listen(`\\\\.\\pipe\\taskboard-prompts-${process.pid}`);
  }

  dispose() {
    this.tabWatcher.dispose();
    if (this.note) this.note.dispose();
    this.server.close();
  }

  noteShownTabs() {
    for (const tab of claudeTabs()) if (tab.isActive && !this.shownSince.has(tab)) this.shownSince.set(tab, Date.now());
  }

  serve(socket) {
    let received = '';
    let answered = false;
    const state = { gone: false }; // Task Board stopped waiting, so the prompt must not appear later
    socket.setEncoding('utf8');
    socket.on('error', () => {});
    socket.on('close', () => { state.gone = true; });
    socket.on('data', (data) => {
      if (answered) return;
      received += data;
      const end = received.indexOf('\n');
      if (end < 0) {
        if (received.length > MAX_REQUEST) socket.destroy();
        return;
      }
      answered = true;
      this.answer(received.slice(0, end), state).then(
        (reply) => socket.end(`${JSON.stringify(reply)}\n`),
        (err) => {
          this.log(`Task Board link: ${err.message}`);
          socket.end(`${JSON.stringify({ result: 'failed' })}\n`);
        });
    });
  }

  async answer(line, state) {
    const request = JSON.parse(line);
    if (request.type === 'hello') return this.describe();
    if (request.type !== 'prompt' || typeof request.text !== 'string' || !request.text) return { result: 'failed' };
    // One at a time, because each one uses the clipboard
    const work = this.queue.then(() => this.place(request, state));
    this.queue = work.catch(() => {});
    const result = await work;
    this.log(`Prompt from Task Board: ${result}.`);
    return { result };
  }

  async describe() {
    const folders = (vscode.workspace.workspaceFolders || []).filter((f) => f.uri.scheme === 'file').map((f) => f.uri.fsPath);
    const file = vscode.workspace.workspaceFile;
    // What to open to bring this window forward. An unsaved workspace has nothing.
    const open = file ? (file.scheme === 'file' ? file.fsPath : null) : folders[0] || null;
    return { protocol: PROTOCOL, version: this.version, folders, open, chat: await this.hasChat() };
  }

  async hasChat() {
    return claudeTabs().length > 0 && (await vscode.commands.getCommands(true)).includes(FOCUS_CHAT);
  }

  async place(request, state) {
    const until = Date.now() + Math.min(Number(request.wait) || 0, 60000);
    while (!vscode.window.state.focused) {
      if (state.gone || Date.now() >= until) return 'not-in-front';
      await sleep(100);
    }
    if (!(await this.hasChat())) return 'no-chat';

    await vscode.commands.executeCommand(FOCUS_CHAT, 'fromElsewhere'); // without the text selected in an editor
    await sleep(400);
    this.noteShownTabs();
    const newest = Math.max(0, ...claudeTabs().filter((t) => t.isActive).map((t) => this.shownSince.get(t) || 0));
    await sleep(Math.max(0, newest + CHAT_LOAD_MS - Date.now()));
    if (state.gone || !vscode.window.state.focused) return 'not-in-front';

    // VS Code can only paste into the message box. The blank line separates the prompt from text that is already there.
    const text = `\n\n${request.text.replace(/\r\n?/g, '\n')}`;
    const clipboard = vscode.env.clipboard;
    const before = await clipboard.readText();
    await clipboard.writeText(text);
    try {
      await vscode.commands.executeCommand('editor.action.clipboardPasteAction');
      await sleep(1000);
    } finally {
      // Not when something else was copied in the meantime
      const now = await clipboard.readText();
      if (before && now.replace(/\r\n?/g, '\n') === text) await clipboard.writeText(before);
    }
    this.showNote(String(request.step || '').replace(/\s+/g, ' ').trim());
    return 'placed';
  }

  // At the bottom of the window for a few seconds. VS Code cannot tell whether the text really arrived.
  showNote(step) {
    if (this.note) this.note.dispose();
    const note = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 1000);
    note.text = `$(check) Prompt added from Task Board${step ? `: ${step.length > 40 ? `${step.slice(0, 39)}…` : step}` : ''}. Review it before you send it.`;
    note.tooltip = 'Is it not there? While Claude waits for your answer to a question, the prompt cannot be added. Answer it, then run the prompt again.';
    note.show();
    this.note = note;
    setTimeout(() => note.dispose(), 10000);
  }
}

module.exports = { TaskBoardLink };
