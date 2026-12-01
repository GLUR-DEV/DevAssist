const vscode = require('vscode');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { getHtml } = require('./webview');
const {
  UNCOMMITTED, findRepoRoot, currentBranch, listCommits, diffFor, versionFor, previousVersion, githubRepo
  , pushState, tagTarget, remoteHasTag, createAndPushTag, hasLocalChanges, headHash, commitFile, commitFiles, pushBranch, trackedFiles, readFileAt
} = require('./git');
const { PROVIDERS, getProvider, generate } = require('./providers');
const { createRelease } = require('./github');

/* ------------------------------- Logging ------------------------------- */
// "DevAssist" output channel (View > Output). Records why the automation ran or was skipped.
let channel;
function log(msg) {
  if (!channel) return;
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  channel.appendLine(`[${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}] ${msg}`);
}
const shortHash = (h) => String(h || '').slice(0, 7);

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
const LEGACY_API_KEY_SECRET = 'devAssist.apiKey'; // pre-0.6 single key (Gemini)
const LEGACY_MODEL_KEY = 'devAssist.model'; // pre-0.6 single model (Gemini)
const PROVIDER_KEY = 'devAssist.provider';
const MODELS_KEY = 'devAssist.models'; // { [providerId]: model }
const CUSTOM_URL_KEY = 'devAssist.customBaseUrl';
const AUTOTAG_KEY = 'devAssist.autoTag';
const AUTORELEASE_KEY = 'devAssist.autoRelease';
const RELEASE_TITLE_KEY = 'devAssist.releaseTitle'; // 'version' | 'commit'
const RELEASE_TITLES = ['version', 'commit'];
const AUTOREADME_KEY = 'devAssist.autoReadme';
// What the auto flow does with a generated release log / README:
// 'view' = open in an untitled tab, nothing saved; 'commit' = save + commit; 'push' = save + commit + push.
const OUTPUT_MODES = ['view', 'commit', 'push'];
const RELEASELOG_MODE_KEY = 'devAssist.releaseLogMode'; // default 'commit'
const README_MODE_KEY = 'devAssist.readmeMode'; // default 'push'
const apiKeySecret = (providerId) => `devAssist.apiKey.${providerId}`;
const ATTACHMENTS_KEY = 'devAssist.attachments'; // { [presetId]: 'diff' | 'none' }
const ATTACHMENT_TYPES = ['none', 'diff', 'project'];
const RELEASE_PRESET = 'Change&ReleaseLog.txt'; // needs a version and must return ===FILE: blocks
const README_PRESET = 'UpdateReadMe.txt'; // gets the current README.md + the diff, returns the new README
const CREATE_README_PRESET = 'CreateReadMe.txt'; // gets the whole project, returns a new README
const PROJECT_MAX_FILE = 100 * 1024; // skip single files bigger than this
const PROJECT_MAX_TOTAL = 400 * 1024; // stop adding file contents beyond this
const PROJECT_SKIP_PATH = /(^|\/)(package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|README\.md|LICENSE[^/]*)$|\.lock$|(^|\/)(node_modules|output)\//i;
const PROJECT_SKIP_EXT = /\.(png|jpe?g|gif|webp|bmp|ico|icns|svg|woff2?|ttf|otf|eot|zip|gz|tgz|7z|rar|vsix|pdf|mp[34]|mov|wav|ogg|exe|dll|so|dylib|class|jar|min\.js|map)$/i;
const LARGE_DIFF = 500 * 1024; // ask before sending requests bigger than this

// Moves the pre-0.6 single API key / model over to the Gemini provider (runs once).
async function migrateSettings(context) {
  const oldKey = await context.secrets.get(LEGACY_API_KEY_SECRET);
  if (oldKey) {
    if (!(await context.secrets.get(apiKeySecret('gemini')))) await context.secrets.store(apiKeySecret('gemini'), oldKey);
    await context.secrets.delete(LEGACY_API_KEY_SECRET);
  }
  const oldModel = context.globalState.get(LEGACY_MODEL_KEY);
  if (oldModel) {
    const models = context.globalState.get(MODELS_KEY, {});
    if (!models.gemini) await context.globalState.update(MODELS_KEY, { ...models, gemini: oldModel });
    await context.globalState.update(LEGACY_MODEL_KEY, undefined);
  }
}

function getAiSettings(context) {
  const provider = getProvider(context.globalState.get(PROVIDER_KEY, 'gemini'));
  const models = context.globalState.get(MODELS_KEY, {});
  return {
    provider: provider.id,
    providerLabel: provider.label,
    model: models[provider.id] || provider.defaultModel,
    baseUrl: context.globalState.get(CUSTOM_URL_KEY, '')
  };
}

function outputMode(value, fallback) {
  return OUTPUT_MODES.includes(value) ? value : fallback;
}

function getAutomation(context) {
  const autoTag = !!context.globalState.get(AUTOTAG_KEY, false);
  const releaseTitle = context.globalState.get(RELEASE_TITLE_KEY, 'version');
  return {
    autoTag,
    autoRelease: autoTag && !!context.globalState.get(AUTORELEASE_KEY, false),
    releaseTitle: RELEASE_TITLES.includes(releaseTitle) ? releaseTitle : 'version',
    autoReadme: autoTag && !!context.globalState.get(AUTOREADME_KEY, false),
    releaseLogMode: outputMode(context.globalState.get(RELEASELOG_MODE_KEY), 'commit'),
    readmeMode: outputMode(context.globalState.get(README_MODE_KEY), 'push')
  };
}

function getAttachments(context) {
  return context.globalState.get(ATTACHMENTS_KEY, {});
}

function workspaceDir() {
  const f = vscode.workspace.workspaceFolders;
  return f && f.length ? f[0].uri.fsPath : null;
}

/* ------------------------------ Git state ------------------------------ */
// Repo detection + commit list for the sidebar dropdown.
async function readGitState() {
  const root = await findRepoRoot(workspaceDir());
  if (!root) return { inRepo: false, commits: [] };
  return { inRepo: true, root, branch: await currentBranch(root), commits: await listCommits(root) };
}

function gitStatusText(state) {
  if (!state) return { inRepo: false, text: 'Checking for a git repository…' };
  if (!state.inRepo) return { inRepo: false, text: 'Not a git repository — "git diff" attachments are unavailable.' };
  return { inRepo: true, text: `Git repository · ${state.branch || '(no branch)'} · ${state.commits.length} commit(s)` };
}

/* ------------------------------ Prompting ------------------------------ */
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

const PLAIN_TEXT_NOTE =
  'Respond in plain text only. Do not wrap the answer in code fences and do not produce files or attachments.';

// "none": the preset on its own. "diff": metadata lines, the preset, then the diff after "## Git diff".
// A trailing "## Git diff" heading in the preset is reused (or dropped when nothing is attached).
const DIFF_HEADING = /\n?^## Git diff\s*$(?![\s\S]*^## Git diff\s*$)/m;

function buildPrompt(presetText, ctx) {
  let body = presetText.trim();
  const wantsFiles = body.includes('===FILE:');
  const hasHeading = DIFF_HEADING.test(body);
  if (hasHeading) body = body.replace(DIFF_HEADING, '').trim();
  if (!wantsFiles) body += '\n\n' + PLAIN_TEXT_NOTE;
  if (!ctx) return body;

  const meta = [];
  if (ctx.version) meta.push(`Version: ${ctx.version}`);
  meta.push(`Date: ${localDate()}`);
  if (ctx.previous) meta.push(`Previous: ${ctx.previous}`);
  if (ctx.repo) meta.push(`Repo: ${ctx.repo}`);
  let tail = '';
  if (ctx.readme) tail += '\n\n=====BEGIN README=====\n' + ctx.readme.replace(/\s+$/, '') + '\n=====END README=====';
  if (ctx.project) tail += '\n\n## Project files\n' + ctx.project;
  if (ctx.diff !== undefined) tail += '\n\n## Git diff\n' + ctx.diff;
  return meta.join('\n') + '\n\n' + body + tail;
}

async function openUntitled(text) {
  const doc = await vscode.workspace.openTextDocument({ content: text, language: 'plaintext' });
  await vscode.window.showTextDocument(doc, { preview: false });
}

// Asks before sending a very large request. Returns false when the person declines.
async function confirmLarge(prompt, model) {
  const bytes = Buffer.byteLength(prompt);
  if (bytes <= LARGE_DIFF) return true;
  const pick = await vscode.window.showWarningMessage(
    `DevAssist: this request is ${(bytes / 1024).toFixed(0)} KB. Send it to ${model} anyway?`,
    { modal: true },
    'Send'
  );
  return pick === 'Send';
}

// Models sometimes wrap the whole README in a ```markdown fence even when told not to.
function stripOuterFence(text) {
  const t = text.trim();
  const m = /^```(?:markdown|md)?[ \t]*\r?\n([\s\S]*?)\r?\n```$/.exec(t);
  return m ? m[1] : t;
}

// Collects the project's git-tracked text files into one prompt section.
// `ref` = a commit hash, or null for the working tree. Lockfiles, binaries, README.md and
// oversized files are listed but their contents are left out.
async function collectProject(root, ref) {
  const all = (await trackedFiles(root, ref)).sort((a, b) => a.path.localeCompare(b.path));
  const wanted = all
    .filter((f) => !PROJECT_SKIP_PATH.test(f.path) && !PROJECT_SKIP_EXT.test(f.path) && f.size <= PROJECT_MAX_FILE)
    .sort((a, b) => (b.path === 'package.json') - (a.path === 'package.json') || a.size - b.size);
  const included = new Map();
  let total = 0;
  for (const f of wanted) {
    if (total + f.size > PROJECT_MAX_TOTAL) continue;
    let text;
    try { text = await readFileAt(root, ref, f.path); } catch { continue; }
    if (text.includes('\0')) continue; // binary
    included.set(f.path, text);
    total += Buffer.byteLength(text);
  }
  const list = all.map((f) => '- ' + f.path + (included.has(f.path) ? '' : ' (content omitted)')).join('\n');
  const blocks = all
    .filter((f) => included.has(f.path))
    .map((f) => `=====BEGIN FILE: ${f.path}=====\n${included.get(f.path).replace(/\s+$/, '')}\n=====END FILE=====`);
  return {
    count: included.size,
    omitted: all.length - included.size,
    text: `Tracked files (${all.length}; ${included.size} with contents):\n${list}\n\n${blocks.join('\n\n')}`
  };
}

// Normalizes a generated README: unwraps an outer fence, matches the old file's line endings, ends with a newline.
function fitReadme(output, previous) {
  const crlf = !!previous && previous.includes('\r\n');
  let t = stripOuterFence(output).replace(/\r?\n/g, crlf ? '\r\n' : '\n');
  if (t.trim() && !t.endsWith('\n')) t += crlf ? '\r\n' : '\n';
  return t;
}

// Saves a README generated by CreateReadMe.txt to <base>/README.md, asking before replacing one.
async function saveCreatedReadme(base, output) {
  if (!base) {
    vscode.window.showWarningMessage('DevAssist: open a folder to save README.md. The generated README is open in a new tab.');
    return openUntitled(output);
  }
  const target = path.join(base, 'README.md');
  let previous = null;
  try { previous = fs.readFileSync(target, 'utf8'); } catch { /* none yet */ }
  const text = fitReadme(output, previous);
  if (!text.trim()) {
    vscode.window.showErrorMessage('DevAssist: the model returned an empty README. The raw reply is open in a new tab.');
    return openUntitled(output);
  }
  if (previous !== null) {
    const pick = await vscode.window.showWarningMessage('DevAssist: README.md already exists. Replace it with the generated one?', { modal: true }, 'Replace');
    if (pick !== 'Replace') {
      vscode.window.showInformationMessage('DevAssist: README.md was left unchanged. The generated README is open in a new tab.');
      return openUntitled(text);
    }
  }
  try {
    fs.writeFileSync(target, text, 'utf8');
  } catch (err) {
    vscode.window.showErrorMessage(`DevAssist: could not write README.md — ${err.message}`);
    return openUntitled(text);
  }
  const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(target));
  await vscode.window.showTextDocument(doc, { preview: false });
  vscode.window.showInformationMessage(`DevAssist: ${previous === null ? 'created' : 'replaced'} README.md.`);
}

async function runPreset(context, presetsDir, preset, selection) {
  const ai = getAiSettings(context);
  const apiKey = await context.secrets.get(apiKeySecret(ai.provider));
  if (!apiKey || !ai.model) {
    const what = !apiKey ? `an API key for ${ai.providerLabel}` : `a model for ${ai.providerLabel}`;
    const pick = await vscode.window.showWarningMessage(`DevAssist: set ${what} first.`, 'Open Settings');
    if (pick) vscode.commands.executeCommand('devAssist.openSettings');
    return;
  }
  const model = ai.model;
  const presetText = fs.readFileSync(path.join(presetsDir, preset.id), 'utf8');
  const isCreateReadme = preset.id === CREATE_README_PRESET;
  const stored = getAttachments(context)[preset.id];
  const attachment = isCreateReadme ? 'project' : stored === 'diff' || stored === 'project' ? stored : 'none';
  const isRelease = preset.id === RELEASE_PRESET;

  let ctx = null;
  let root = await findRepoRoot(workspaceDir());
  if (attachment === 'diff') {
    if (!root) return vscode.window.showWarningMessage(`DevAssist: "${preset.title}" attaches a git diff, but this folder is not a git repository.`);
    selection = selection || UNCOMMITTED;
    const commits = await listCommits(root);
    let diff;
    try {
      diff = await diffFor(root, selection);
    } catch (err) {
      return vscode.window.showErrorMessage(`DevAssist: could not read the git diff — ${err.message}`);
    }
    if (!diff) {
      const what = selection === UNCOMMITTED ? 'There are no uncommitted changes' : 'The selected commit has no changes';
      return vscode.window.showWarningMessage(`DevAssist: ${what} to send.`);
    }
    const version = await versionFor(root, selection, commits);
    if (isRelease && !version) {
      return vscode.window.showWarningMessage(
        'DevAssist: no version found. Put "vX.Y.Z" in the commit message or set "version" in package.json.'
      );
    }
    ctx = {
      diff,
      version,
      previous: await previousVersion(root, selection, commits, version),
      repo: await githubRepo(root)
    };
    if (preset.id === README_PRESET) {
      try { ctx.readme = fs.readFileSync(path.join(root, 'README.md'), 'utf8'); } catch { /* no README: sent without one */ }
    }
  } else if (attachment === 'project') {
    if (!root) return vscode.window.showWarningMessage(`DevAssist: "${preset.title}" attaches the project's git-tracked files, but this folder is not a git repository.`);
    let proj;
    try {
      proj = await collectProject(root, null);
    } catch (err) {
      return vscode.window.showErrorMessage(`DevAssist: could not read the project files — ${err.message}`);
    }
    if (!proj.count) return vscode.window.showWarningMessage('DevAssist: no readable tracked files were found to send.');
    ctx = { project: proj.text, version: await versionFor(root, UNCOMMITTED, []), repo: await githubRepo(root) };
  }

  const prompt = buildPrompt(presetText, ctx);
  if (!(await confirmLarge(prompt, model))) return;

  let output;
  try {
    output = await vscode.window.withProgress(
      { location: vscode.ProgressLocation.Notification, title: `DevAssist: running "${preset.title}" on ${model} (${ai.providerLabel})…`, cancellable: true },
      (_p, token) => generate({ provider: ai.provider, baseUrl: ai.baseUrl, apiKey, model, prompt, token })
    );
  } catch (err) {
    vscode.window.showErrorMessage(`DevAssist: ${err.message}`);
    return;
  }

  if (isCreateReadme) return saveCreatedReadme(root || workspaceDir(), output);

  // Replies with ===FILE: blocks are saved to <repo>/output/v<version>/ (or output/ without a version).
  const files = splitFiles(output);
  const base = root || workspaceDir();
  if (!files.length || !base) {
    if (isRelease) {
      vscode.window.showErrorMessage('DevAssist: the model did not return any ===FILE: blocks, so nothing was saved. The raw reply is open in a new tab.');
    } else if (files.length) {
      vscode.window.showWarningMessage('DevAssist: open a folder to save the returned files. The raw reply is open in a new tab.');
    }
    return openUntitled(output);
  }
  const safe = ctx && ctx.version ? 'v' + ctx.version.replace(/[^0-9A-Za-z.+_-]/g, '_') : '';
  const outDir = path.join(base, 'output', safe);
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
    `DevAssist: saved ${files.map((f) => f.name).join(', ')} to output/${safe ? safe + '/' : ''}`
  );
}

/* ------------------------ Autotag / auto release ----------------------- */
// Watches the repo's refs. When the latest commit equals its upstream (it has been pushed),
// tags it vX.Y.Z, pushes the tag, then (each optional): generates the release log and applies its
// output mode, publishes a GitHub release from the generated RELEASE_NOTES.md, and updates README.md.
class AutoRelease {
  constructor(context) {
    this.context = context;
    this.watcher = undefined;
    this.timer = undefined;
    this.busy = false;
    this.handled = new Set(); // commit hashes already processed this session
  }

  async start() {
    this.stop();
    const auto = getAutomation(this.context);
    if (!auto.autoTag) {
      log('Automation is off (Autotag is not ticked), so nothing is being watched.');
      return;
    }
    const root = await findRepoRoot(workspaceDir());
    if (!root) {
      log('Autotag is on, but the workspace is not a git repository, so nothing is being watched.');
      return;
    }
    this.root = root;
    log(`Watching ${root} — autotag: on, auto releaselog: ${auto.autoRelease ? 'on' : 'off'} (title: ${auto.releaseTitle}, mode: ${auto.releaseLogMode}), autoupdate readme: ${auto.autoReadme ? 'on' : 'off'} (mode: ${auto.readmeMode}).`);
    // Pushing updates refs/remotes/<remote>/<branch>; committing updates HEAD's branch ref.
    const pattern = new vscode.RelativePattern(root, '.git/{HEAD,packed-refs,refs/heads/**,refs/remotes/**}');
    this.watcher = vscode.workspace.createFileSystemWatcher(pattern);
    const schedule = () => {
      clearTimeout(this.timer);
      this.timer = setTimeout(() => this.check(), 1500);
    };
    this.watcher.onDidChange(schedule);
    this.watcher.onDidCreate(schedule);
    this.watcher.onDidDelete(schedule);
    schedule();
  }

  stop() {
    if (this.watcher) this.watcher.dispose();
    this.watcher = undefined;
    clearTimeout(this.timer);
  }

  dispose() {
    this.stop();
  }

  async check() {
    if (this.busy) {
      log('Check skipped: a previous check is still running.');
      return;
    }
    if (!getAutomation(this.context).autoTag || !this.root) return;
    this.busy = true;
    try {
      const root = this.root;
      const st = await pushState(root);
      if (!st) {
        log('Check skipped: could not read push state (detached HEAD, no commits, or no remote branch known).');
        return;
      }
      if (!st.pushed) {
        log(`Check skipped: HEAD ${shortHash(st.hash)} on ${st.branch} has not been pushed to ${st.remote} yet.`);
        return;
      }
      if (this.handled.has(st.hash)) {
        log(`Check skipped: commit ${shortHash(st.hash)} was already processed in this session (reload the window to retry).`);
        return;
      }
      this.handled.add(st.hash);
      log(`Checking pushed commit ${shortHash(st.hash)} on ${st.remote}/${st.branch}.`);

      const commits = await listCommits(root);
      const version = await versionFor(root, st.hash, commits);
      if (!version) {
        log('Skipped: no vX.Y.Z in the commit message and no "version" in package.json, so there is nothing to tag.');
        return;
      }
      const tag = `v${version}`;

      const existing = await tagTarget(root, tag);
      if (existing && existing !== st.hash) {
        log(`Skipped: tag ${tag} already exists locally on a different commit (${shortHash(existing)}).`);
        vscode.window.showWarningMessage(`DevAssist: tag ${tag} already exists on another commit, so the latest commit was not tagged.`);
        return;
      }
      if (await remoteHasTag(root, st.remote, tag)) {
        log(`Skipped: tag ${tag} is already on ${st.remote}, so the release and README steps do not run.`);
        return;
      }
      try {
        await createAndPushTag(root, st.remote, tag, st.hash, !!existing);
      } catch (err) {
        log(`Failed to create or push tag ${tag}: ${err.message}`);
        vscode.window.showErrorMessage(`DevAssist: could not create or push tag ${tag} — ${err.message}`);
        return;
      }
      log(`Tagged ${shortHash(st.hash)} as ${tag} and pushed it to ${st.remote}.`);
      vscode.window.showInformationMessage(`DevAssist: tagged the latest commit ${tag} and pushed it to ${st.remote}.`);

      const auto = getAutomation(this.context);
      const subject = (commits.find((c) => c.hash === st.hash) || {}).subject || '';
      const run = { head: st.hash }; // the HEAD we expect; moves forward when we commit
      if (auto.autoRelease) {
        const notes = await this.releaseLog(root, st, tag, version, commits, run, auto.releaseLogMode);
        if (notes) await this.release(root, tag, notes, subject);
        else log('GitHub release skipped: no release notes were produced.');
      } else log('Release step skipped: Auto releaselog is off.');
      if (auto.autoReadme) await this.updateReadme(root, st, tag, version, commits, run, auto.readmeMode);
      else log('README step skipped: Autoupdate readme is off.');
    } catch (err) {
      log(`Unexpected error: ${err && err.stack ? err.stack : err}`);
    } finally {
      this.busy = false;
    }
  }

  async release(root, tag, body, subject) {
    const repo = await githubRepo(root);
    if (!repo) {
      log('Release skipped: the origin remote is not a GitHub repository.');
      vscode.window.showWarningMessage('DevAssist: no GitHub release created — the origin remote is not a GitHub repository.');
      return;
    }
    let session;
    try {
      session = await vscode.authentication.getSession('github', ['repo'], { createIfNone: true });
    } catch (err) {
      log(`Release skipped: GitHub sign-in failed (${err.message}).`);
      vscode.window.showWarningMessage(`DevAssist: no GitHub release created — GitHub sign-in failed (${err.message}).`);
      return;
    }
    try {
      // Title: the tag (vX.Y.Z) by default, or the tagged commit's full subject line.
      const name = getAutomation(this.context).releaseTitle === 'commit' && subject ? subject : tag;
      const url = await createRelease({ token: session.accessToken, repo, tag, name, body });
      log(`Published GitHub release ${tag} titled "${name}"${url ? ': ' + url : ''}.`);
      const pick = await vscode.window.showInformationMessage(`DevAssist: published GitHub release ${tag}.`, 'Open');
      if (pick && url) vscode.env.openExternal(vscode.Uri.parse(url));
    } catch (err) {
      log(`Failed to create GitHub release ${tag}: ${err.message}`);
      vscode.window.showErrorMessage(`DevAssist: could not create GitHub release ${tag} — ${err.message}`);
    }
  }
}

/* ------------------------------ Auto release log ------------------------------ */
// Runs Change&ReleaseLog.txt on the tagged commit's diff, then applies `mode`:
//   view   — open each returned file in an untitled tab, nothing saved
//   commit — save to output/vX.Y.Z/ and commit
//   push   — save to output/vX.Y.Z/, commit and push
// Returns the RELEASE_NOTES.md text (used for the GitHub release in every mode), or null.
AutoRelease.prototype.releaseLog = async function (root, st, tag, version, commits, run, mode) {
  const skip = (m) => {
    log(`Release log skipped: ${m}`);
    vscode.window.showWarningMessage(`DevAssist: release log not generated — ${m}`);
    return null;
  };
  log(`Release log step started (mode: ${mode}).`);
  const ai = getAiSettings(this.context);
  const apiKey = await this.context.secrets.get(apiKeySecret(ai.provider));
  if (!apiKey || !ai.model) return skip(`set ${!apiKey ? 'an API key' : 'a model'} for ${ai.providerLabel} in Settings.`);
  let presetText;
  try {
    presetText = fs.readFileSync(path.join(this.context.extensionPath, 'presets', RELEASE_PRESET), 'utf8');
  } catch {
    return skip(`presets/${RELEASE_PRESET} was not found.`);
  }
  let diff;
  try {
    diff = await diffFor(root, st.hash);
  } catch (err) {
    return skip(`could not read the git diff (${err.message}).`);
  }
  if (!diff) return skip('the tagged commit has no changes to send.');

  const prompt = buildPrompt(presetText, {
    diff,
    version,
    previous: await previousVersion(root, st.hash, commits, version),
    repo: await githubRepo(root)
  });
  log(`Sending ${(Buffer.byteLength(prompt) / 1024).toFixed(0)} KB to ${ai.model} (${ai.providerLabel}).`);
  if (!(await confirmLarge(prompt, ai.model))) return skip('the large-request prompt was declined.');

  let output;
  try {
    output = await vscode.window.withProgress(
      { location: vscode.ProgressLocation.Notification, title: `DevAssist: generating the release log on ${ai.model} (${ai.providerLabel})…`, cancellable: true },
      (_p, token) => generate({ provider: ai.provider, baseUrl: ai.baseUrl, apiKey, model: ai.model, prompt, token })
    );
  } catch (err) {
    log(`Release log failed: the model request failed (${err.message}).`);
    vscode.window.showErrorMessage(`DevAssist: could not generate the release log — ${err.message}`);
    return null;
  }
  const files = splitFiles(output);
  const notesFile = files.find((f) => f.name === 'RELEASE_NOTES.md');
  if (!notesFile) {
    log('Release log failed: the reply had no ===FILE: RELEASE_NOTES.md=== block. The raw reply is open in a new tab.');
    vscode.window.showErrorMessage('DevAssist: the release log reply had no RELEASE_NOTES.md block, so nothing was saved. The raw reply is open in a new tab.');
    await openUntitled(output);
    return null;
  }
  log(`Model returned ${files.length} file(s): ${files.map((f) => f.name).join(', ')}.`);

  if (mode === 'view') {
    for (const f of files) await openUntitled(f.content);
    log('Release log opened in untitled tab(s); nothing was saved.');
    return notesFile.content;
  }

  // HEAD moved while the model was working: committing/pushing now could publish unrelated commits.
  try {
    if ((await headHash(root)) !== run.head) {
      log('Release log not saved: new commits were made while it was generating.');
      vscode.window.showWarningMessage('DevAssist: release log not saved — new commits were made while it was generating.');
      return notesFile.content;
    }
  } catch (err) {
    log(`Release log not saved: ${err.message}`);
    return notesFile.content;
  }

  const safe = 'v' + version.replace(/[^0-9A-Za-z.+_-]/g, '_');
  const outDir = path.join(root, 'output', safe);
  const rel = [];
  try {
    fs.mkdirSync(outDir, { recursive: true });
    for (const f of files) {
      const p = path.join(outDir, f.name);
      fs.writeFileSync(p, f.content, 'utf8');
      rel.push(path.relative(root, p).split(path.sep).join('/'));
    }
  } catch (err) {
    log(`Release log failed: could not save to ${outDir} (${err.message}).`);
    vscode.window.showErrorMessage(`DevAssist: could not save the release log to ${outDir}: ${err.message}`);
    return notesFile.content;
  }
  log(`Saved ${rel.join(', ')}.`);

  let hash;
  try {
    hash = await commitFiles(root, rel, `Add release log for ${tag}`);
  } catch (err) {
    log(`Release log failed: the commit failed (${err.message}). If output/ is in .gitignore, un-ignore it or use View.`);
    vscode.window.showErrorMessage(`DevAssist: the release log was saved but the commit failed — ${err.message}`);
    return notesFile.content;
  }
  if (!hash) {
    log('Release log is identical to what is already committed; nothing to commit.');
    return notesFile.content;
  }
  run.head = hash;
  this.handled.add(hash); // don't treat our own commit as a new release
  log(`Committed release log as ${shortHash(hash)}.`);
  if (mode === 'push') {
    try {
      await pushBranch(root, st.remote, st.branch);
      log(`Release log pushed to ${st.remote}/${st.branch}.`);
    } catch (err) {
      log(`Release log failed: the push failed (${err.message}). The commit exists locally.`);
      vscode.window.showErrorMessage(`DevAssist: the release log was committed locally, but the push failed — ${err.message}`);
      return notesFile.content;
    }
  }
  vscode.window.showInformationMessage(`DevAssist: release log ${mode === 'push' ? 'committed and pushed' : 'committed'} (output/${safe}/).`);
  return notesFile.content;
};

/* ----------------------------- Autoupdate README ---------------------------- */
// Runs UpdateReadMe.txt (current README.md + the tagged commit's diff) and replaces README.md with the
// reply. When README.md doesn't exist, runs CreateReadMe.txt on the whole project instead.
// Then, per `mode`: 'view' opens it in an untitled tab (nothing saved), 'commit' saves + commits,
// 'push' saves + commits + pushes.
AutoRelease.prototype.updateReadme = async function (root, st, tag, version, commits, run, mode) {
  const warn = (m) => {
    log(`README step skipped: ${m}`);
    vscode.window.showWarningMessage(`DevAssist: README not updated — ${m}`);
  };
  log(`README step started (mode: ${mode}).`);
  const readmePath = path.join(root, 'README.md');
  let current = null;
  try { current = fs.readFileSync(readmePath, 'utf8'); } catch { /* missing: it will be created */ }
  const creating = current === null;
  log(creating ? 'README.md not found in the repo root; it will be created from the whole project (CreateReadMe).' : 'README.md found; updating it from the commit diff (UpdateReadMe).');
  if (!creating && mode !== 'view') {
    try {
      if (await hasLocalChanges(root, 'README.md')) {
        warn('README.md has uncommitted changes. Commit or discard them first.');
        return;
      }
    } catch (err) {
      warn(err.message);
      return;
    }
  }

  const ai = getAiSettings(this.context);
  const apiKey = await this.context.secrets.get(apiKeySecret(ai.provider));
  if (!apiKey || !ai.model) {
    warn(`set ${!apiKey ? 'an API key' : 'a model'} for ${ai.providerLabel} in Settings.`);
    return;
  }
  const presetName = creating ? CREATE_README_PRESET : README_PRESET;
  let presetText;
  try {
    presetText = fs.readFileSync(path.join(this.context.extensionPath, 'presets', presetName), 'utf8');
  } catch {
    warn(`presets/${presetName} was not found.`);
    return;
  }

  let ctx;
  if (creating) {
    let proj;
    try {
      proj = await collectProject(root, st.hash); // the tagged commit, not uncommitted edits
    } catch (err) {
      warn(`could not read the project files (${err.message}).`);
      return;
    }
    if (!proj.count) {
      warn('no readable tracked files were found.');
      return;
    }
    ctx = { project: proj.text, version, repo: await githubRepo(root) };
  } else {
    let diff;
    try {
      diff = await diffFor(root, st.hash);
    } catch (err) {
      warn(`could not read the git diff (${err.message}).`);
      return;
    }
    if (!diff) {
      warn('the tagged commit has no changes to send.');
      return;
    }
    ctx = {
      diff,
      version,
      previous: await previousVersion(root, st.hash, commits, version),
      repo: await githubRepo(root),
      readme: current
    };
  }
  const prompt = buildPrompt(presetText, ctx);
  log(`Sending ${(Buffer.byteLength(prompt) / 1024).toFixed(0)} KB to ${ai.model} (${ai.providerLabel}).`);
  if (!(await confirmLarge(prompt, ai.model))) {
    log('README step cancelled: the large-request prompt was declined.');
    return;
  }

  let output;
  try {
    output = await vscode.window.withProgress(
      { location: vscode.ProgressLocation.Notification, title: `DevAssist: ${creating ? 'creating' : 'updating'} README.md on ${ai.model} (${ai.providerLabel})…`, cancellable: true },
      (_p, token) => generate({ provider: ai.provider, baseUrl: ai.baseUrl, apiKey, model: ai.model, prompt, token })
    );
  } catch (err) {
    log(`README step failed: the model request failed (${err.message}).`);
    vscode.window.showErrorMessage(`DevAssist: could not ${creating ? 'create' : 'update'} README.md — ${err.message}`);
    return;
  }
  log(`Model replied with ${output.length} characters.`);
  const next = fitReadme(output, current);
  if (!next.trim()) {
    warn('the model returned an empty README.');
    return;
  }

  if (mode === 'view') {
    await openUntitled(next);
    log('README step finished: opened in an untitled tab; nothing was saved.');
    return;
  }

  // HEAD moved while the model was working: committing/pushing now could publish unrelated commits.
  try {
    if ((await headHash(root)) !== run.head) {
      warn('new commits were made while it was generating, so nothing was written.');
      return;
    }
  } catch (err) {
    warn(err.message);
    return;
  }

  try {
    fs.writeFileSync(readmePath, next, 'utf8');
  } catch (err) {
    log(`README step failed: could not write README.md (${err.message}).`);
    vscode.window.showErrorMessage(`DevAssist: could not write README.md — ${err.message}`);
    return;
  }
  log('Wrote README.md.');
  let hash;
  try {
    hash = await commitFile(root, 'README.md', `${creating ? 'Add' : 'Update'} README for ${tag}`);
  } catch (err) {
    log(`README step failed: the commit failed (${err.message}).`);
    vscode.window.showErrorMessage(`DevAssist: README.md was written but the commit failed — ${err.message}`);
    return;
  }
  if (!hash) {
    log('README.md is identical to the committed version; nothing to commit.');
    vscode.window.showInformationMessage('DevAssist: README.md is already up to date.');
    return;
  }
  this.handled.add(hash); // don't treat our own commit as a new release
  run.head = hash;
  log(`Committed README.md as ${shortHash(hash)}.`);
  if (mode !== 'push') {
    log('README step finished: committed locally (not pushed).');
    vscode.window.showInformationMessage(`DevAssist: README.md ${creating ? 'created' : 'updated'} and committed.`);
    return;
  }
  log(`Pushing to ${st.remote}/${st.branch}.`);
  try {
    await pushBranch(root, st.remote, st.branch);
  } catch (err) {
    log(`README step failed: the push failed (${err.message}). The commit exists locally.`);
    vscode.window.showErrorMessage(`DevAssist: README.md was committed locally, but the push failed — ${err.message}`);
    return;
  }
  log('README step finished: pushed.');
  vscode.window.showInformationMessage(`DevAssist: README.md ${creating ? 'created' : 'updated'}, committed and pushed to ${st.remote}/${st.branch}.`);
};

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
    this.gitState = null;
    this.onSettingsSaved = () => {};
  }

  // Re-reads repo detection and the commit list, then updates the sidebar.
  async refreshGit() {
    this.gitState = await readGitState();
    this.refresh();
  }

  async openSettings() {
    // Make sure the sidebar is visible, then show the settings form inside it.
    await vscode.commands.executeCommand('devAssist.sidebar.focus');
    if (!this.view) return;
    const g = this.context.globalState;
    const keys = {};
    for (const p of PROVIDERS) keys[p.id] = (await this.context.secrets.get(apiKeySecret(p.id))) || '';
    this.view.webview.postMessage({
      type: 'showSettings',
      providers: PROVIDERS.map((p) => ({ id: p.id, label: p.label, defaultModel: p.defaultModel })),
      provider: getAiSettings(this.context).provider,
      keys,
      models: g.get(MODELS_KEY, {}),
      baseUrl: g.get(CUSTOM_URL_KEY, ''),
      ...getAutomation(this.context)
    });
  }

  resolveWebviewView(view) {
    this.view = view;
    view.webview.options = { enableScripts: true };
    view.webview.html = getHtml(view.webview.cspSource);
    view.onDidChangeVisibility(() => { if (view.visible) this.refreshGit(); });

    view.webview.onDidReceiveMessage(async (msg) => {
      switch (msg.type) {
        case 'ready':
          this.refresh();
          this.refreshGit();
          break;
        case 'refreshGit':
          await this.refreshGit();
          break;
        case 'setAttachment': {
          if (!ATTACHMENT_TYPES.includes(msg.value)) return;
          const map = { ...getAttachments(this.context), [msg.id]: msg.value };
          await this.context.globalState.update(ATTACHMENTS_KEY, map);
          break;
        }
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
          if (preset) await runPreset(this.context, this.presetsDir, preset, String(msg.commit || UNCOMMITTED));
          this.refreshGit();
          break;
        }
        case 'saveSettings': {
          const g = this.context.globalState;
          const keys = msg.keys || {};
          const models = {};
          for (const p of PROVIDERS) {
            const k = String(keys[p.id] || '');
            if (k) await this.context.secrets.store(apiKeySecret(p.id), k);
            else await this.context.secrets.delete(apiKeySecret(p.id));
            const m = String((msg.models || {})[p.id] || '').trim();
            if (m && m !== p.defaultModel) models[p.id] = m;
          }
          await g.update(PROVIDER_KEY, getProvider(msg.provider).id);
          await g.update(MODELS_KEY, models);
          await g.update(CUSTOM_URL_KEY, String(msg.baseUrl || '').trim());
          await g.update(AUTOTAG_KEY, !!msg.autoTag);
          await g.update(AUTORELEASE_KEY, !!msg.autoTag && !!msg.autoRelease);
          await g.update(RELEASE_TITLE_KEY, RELEASE_TITLES.includes(msg.releaseTitle) ? msg.releaseTitle : 'version');
          await g.update(AUTOREADME_KEY, !!msg.autoTag && !!msg.autoReadme);
          await g.update(RELEASELOG_MODE_KEY, outputMode(msg.releaseLogMode, 'commit'));
          await g.update(README_MODE_KEY, outputMode(msg.readmeMode, 'push'));
          log(`Settings saved — provider: ${getProvider(msg.provider).id}, autotag: ${!!msg.autoTag}, auto releaselog: ${!!msg.autoTag && !!msg.autoRelease}, release title: ${msg.releaseTitle}, autoupdate readme: ${!!msg.autoTag && !!msg.autoReadme}, release log mode: ${outputMode(msg.releaseLogMode, 'commit')}, readme mode: ${outputMode(msg.readmeMode, 'push')}.`);
          this.onSettingsSaved();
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
      attachments: getAttachments(this.context),
      git: {
        ...gitStatusText(this.gitState),
        commits: this.gitState ? this.gitState.commits.map((c) => ({ hash: c.hash, label: `${c.short} ${c.subject}` })) : []
      }
    });
  }
}

/* ------------------------------ Activation ----------------------------- */
function activate(context) {
  channel = vscode.window.createOutputChannel('DevAssist');
  context.subscriptions.push(channel);
  log(`DevAssist ${context.extension ? context.extension.packageJSON.version : ''} activated.`);
  const store = new Store(path.join(context.globalStorageUri.fsPath, 'items'));
  const sidebar = new SidebarProvider(context, store);
  migrateSettings(context);
  const release = new AutoRelease(context);
  sidebar.onSettingsSaved = () => release.start();
  release.start();
  context.subscriptions.push(release);

  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider('devAssist.sidebar', sidebar),

    vscode.commands.registerCommand('devAssist.openSettings', () => sidebar.openSettings()),

    vscode.workspace.onDidChangeWorkspaceFolders(() => {
      sidebar.refreshGit();
      release.start();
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
