const vscode = require('vscode');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { getHtml } = require('./webview');
const {
  UNCOMMITTED, findRepoRoot, currentBranch, listCommits, diffFor, versionFromText, versionFor, previousVersion, githubRepo
  , pushState, pushedAt, tagTarget, isPushed, remoteTags, versionTags, createAndPushTag, hasLocalChanges, headHash, commitFile, commitFiles, pushBranch, trackedFiles, readFileAt, changesSincePush
  , findRepos, diffRange, git, compareVersions, branchTag, taggedVersions, filledVersion
} = require('./git');
const { PROVIDERS, getProvider, generate } = require('./providers');
const { findClaude, authStatus, AUTH_ENV } = require('./claudecode');
const { createRelease, listReleases, updateReleaseNotes } = require('./github');
const azure = require('./azure');
const profile = require('./profile');
const portfolio = require('./portfolio');
const codemap = require('./codemap');
const { previewHtml } = require('./codemap/preview');
const screenshots = require('./screenshots');
const { findBrowser } = require('./browser');
const { TaskBoardLink } = require('./taskboard');
const cleaner = require('./cleaner');
const comments = require('./comments');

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

  // <id>.json sits next to <id>.txt and holds the prompt's provider, model and attachments.
  jsonPath(id) {
    return path.join(this.dir, `${id}.json`);
  }

  list() {
    return this._readIndex().sort((a, b) => b.createdAt - a.createdAt);
  }

  add(title, content, source, config) {
    const id = crypto.randomUUID();
    fs.writeFileSync(this.filePath(id), content, 'utf8');
    if (config) fs.writeFileSync(this.jsonPath(id), JSON.stringify(promptConfigJson(config), null, 2) + '\n', 'utf8');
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
    for (const file of [this.filePath(id), this.jsonPath(id)]) {
      try {
        fs.unlinkSync(file);
      } catch {
        /* already gone */
      }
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
// The file name (without .txt) is used as the title. Each preset may have a JSON file with the same
// name (CreateReadMe.txt -> CreateReadMe.json; case and punctuation are ignored) that defines its parameters:
//   {
//     "attachments": ["diff", "project"],  // attachments the preset can use: "diff", "project" (and "none" to also offer no attachment)
//                                          // ["diff", "project"] gives 3 dropdown items: Git diff, Project files, Git diff + project files;
//                                          // a single attachment locks the dropdown. At most 2 attachments are ever combined.
//                                          // ["profile"] is for the profile README presets: your public GitHub profile and repositories;
//                                          // ["changelogs"] is for PortfolioHighlights: the project's changelogs on your portfolio website
//     "defaultAttachment": "diff",         // used until the person picks another: one of the dropdown items, e.g. "diff", "project", "diff+project"
//     "provider": "",                      // default AI provider for this preset ("" = the one in Settings)
//     "model": ""                          // default model for this preset ("" = the one set for the provider)
//   }
// Without a JSON file every choice is offered, the default is "none", and Settings decide provider and model.
// Turns a preset JSON's "attachments" list into the dropdown items. Only "diff" and "project" are real
// attachments, so at most two can ever be combined: ["diff","project"] -> diff, project, diff+project.
function attachmentChoices(list) {
  for (const own of ['profile', 'changelogs']) if (list.includes(own)) return [own]; // never combined with a repository's own diff or files
  const real = ['diff', 'project'].filter((a) => list.includes(a)).sort((a, b) => list.indexOf(a) - list.indexOf(b));
  const choices = [];
  if (list.includes('none')) choices.push('none');
  choices.push(...real);
  if (real.length === 2) choices.push(ATTACH_BOTH);
  return choices;
}

function readPresetConfig(presetsDir, files, txtName) {
  const cfg = { attachments: ATTACHMENT_CHOICES.slice(), defaultAttachment: 'none', provider: '', model: '' };
  const want = presetKey(path.basename(txtName, path.extname(txtName)) + '.json');
  const jf = files.find((f) => presetKey(f) === want);
  if (!jf) return cfg;
  let raw;
  try {
    raw = JSON.parse(fs.readFileSync(path.join(presetsDir, jf), 'utf8'));
  } catch {
    return cfg;
  }
  if (!raw || typeof raw !== 'object') return cfg;
  const list = Array.isArray(raw.attachments) ? attachmentChoices(raw.attachments) : [];
  if (list.length) cfg.attachments = list;
  cfg.defaultAttachment = cfg.attachments.includes(raw.defaultAttachment) ? raw.defaultAttachment : cfg.attachments[0];
  if (typeof raw.provider === 'string' && PROVIDERS.some((p) => p.id === raw.provider)) cfg.provider = raw.provider;
  if (typeof raw.model === 'string') cfg.model = raw.model.trim();
  return cfg;
}

function listPresets(presetsDir) {
  let all = [];
  try {
    all = fs.readdirSync(presetsDir);
  } catch {
    return [];
  }
  return all
    .filter((f) => f.toLowerCase().endsWith('.txt'))
    .map((f) => {
      const full = path.join(presetsDir, f);
      let size = 0;
      try { size = fs.statSync(full).size; } catch { /* ignore */ }
      return { id: f, title: path.basename(f, path.extname(f)), size, config: readPresetConfig(presetsDir, all, f) };
    })
    .sort((a, b) => a.title.localeCompare(b.title));
}

/* ------------------------------ Settings ------------------------------- */
const LEGACY_API_KEY_SECRET = 'devAssist.apiKey'; // pre-0.6 single key (Gemini)
const LEGACY_MODEL_KEY = 'devAssist.model'; // pre-0.6 single model (Gemini)
const PROVIDER_KEY = 'devAssist.provider';
const MODELS_KEY = 'devAssist.models'; // { [providerId]: model }
const CUSTOM_URL_KEY = 'devAssist.customBaseUrl';
const CLAUDE_PATH_KEY = 'devAssist.claudePath'; // optional; empty = find Claude Code automatically
const AUTOTAG_KEY = 'devAssist.autoTag';
const AUTORELEASE_KEY = 'devAssist.autoRelease';
const RELEASE_TITLE_KEY = 'devAssist.releaseTitle'; // 'version' | 'commit'
const RELEASE_TITLES = ['version', 'commit'];
const SETTINGS_OPEN_KEY = 'devAssist.settingsOpen'; // { [group]: boolean }, the dropdowns left open in Settings and the sidebar
const SETTINGS_GROUPS = ['ai', 'publishing', 'comments', 'clean', 'azure'];
const SETTINGS_TARGETS = [...SETTINGS_GROUPS, 'githubUser', 'portfolioSite']; // where "Open Settings" buttons can lead
const PROMPT_GROUP = 'prompt'; // the sidebar's New prompt dropdown
const apiKeySecret = (providerId) => `devAssist.apiKey.${providerId}`;
const ATTACHMENTS_KEY = 'devAssist.attachments'; // { [presetId]: 'none' | 'diff' | 'project' | 'diff+project' }
const LEGACY_VERSION_OVERRIDE_KEY = 'devAssist.versionOverride'; // pre-1.5.3, one value shared by every repository
const VERSION_OVERRIDE_PREFIX = 'devAssist.versionOverride:'; // + repoKey: the version typed in the sidebar, also used by autotag. A filled-in version is never stored
const DISMISSED_PREFIX = 'devAssist.dismissedTags:'; // + repoKey: commits whose offer to be tagged was closed
const PRESET_MODELS_KEY = 'devAssist.presetModels'; // { [presetId]: { provider, model } } sidebar overrides
const ATTACH_BOTH = 'diff+project';
const ATTACHMENT_CHOICES = ['none', 'diff', 'project', ATTACH_BOTH]; // every value the attachments dropdown can hold
const RELEASE_PRESET = 'Change&ReleaseLog.txt'; // must return ===FILE: blocks
const COMMIT_PRESET = 'CommitMessage.txt'; // starts its message with the version
// Preset file names are compared ignoring case and punctuation (UpdateReadme.txt == UpdateReadMe.txt,
// Change_ReleaseLog.txt == Change&ReleaseLog.txt), so a renamed file is still recognised.
const presetKey = (id) => String(id || '').toLowerCase().replace(/[^a-z0-9.]/g, '');
const isPreset = (id, name) => presetKey(id) === presetKey(name);
const README_PRESET = 'UpdateReadMe.txt'; // gets the current README.md + the diff, returns EDIT blocks that DevAssist applies to README.md
const CREATE_README_PRESET = 'CreateReadMe.txt'; // gets the whole project, returns a new README
const CREATE_PROFILE_PRESET = 'CreateProfileReadme.txt'; // gets the public GitHub profile, returns a new profile README
const UPDATE_PROFILE_PRESET = 'UpdateProfileReadme.txt'; // the same plus the live profile README, returns EDIT blocks
const GITHUB_USER_KEY = 'devAssist.githubUser'; // whose profile the profile presets read; '' = the owner of the origin remote
const usesVersion = (id) => [RELEASE_PRESET, COMMIT_PRESET, README_PRESET, CREATE_README_PRESET].some((name) => isPreset(id, name)); // these need a version
const PORTFOLIO_PRESET = 'PortfolioHighlights.txt'; // gets the published changelogs, returns highlights for the portfolio website's admin
const PORTFOLIO_SITE_KEY = 'devAssist.portfolioSite'; // '' = portfolio.DEFAULT_SITE
const CODEMAP_OFF_KEY = 'devAssist.codeMapOff'; // 'owner/name' in lower case, for repositories whose releases don't offer a new code map
const AUTO_CODEMAP_PREFIX = 'devAssist.autoCodeMap:'; // + repoKey: whether a push makes a new code map
const CODEMAP_DONE_PREFIX = 'devAssist.codeMapDone:'; // + repoKey: commits whose map was published, closed or not needed
const PORTFOLIO_REPOS_KEY = 'devAssist.portfolioRepos'; // { ['owner/name' in lower case]: { slug, toVersion } | { off: true } }
const PICTURE_COMMANDS_KEY = 'devAssist.pictureCommands'; // { [repository folder]: hash of the .devassist folder whose commands were allowed }
const SOURCE_MIN = 0.5; // how sure a guessed commit must be before its version is photographed
const README_PATH_KEY = 'devAssist.readmePath'; // per workspace; relative to the repo root (or absolute)
const README_DEFAULT_PATH = 'README.md';
const README_TEMPERATURE = 0.2; // keep README rewrites close to the original
const README_DIFF_MAX = 2 * 1024 * 1024; // diff bytes sent for README updates (was 120 KB)
const PROJECT_MAX_FILE = 512 * 1024; // skip single files bigger than this (was 100 KB)
const PROJECT_MAX_TOTAL = 2 * 1024 * 1024; // stop adding file contents beyond this (was 400 KB)
const PROJECT_SKIP_PATH = /(^|\/)(package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|README\.md|LICENSE[^/]*)$|\.lock$|(^|\/)(node_modules|output)\//i;
const PROJECT_SKIP_EXT = /\.(png|jpe?g|gif|webp|bmp|ico|icns|svg|woff2?|ttf|otf|eot|zip|gz|tgz|7z|rar|vsix|pdf|mp[34]|mov|wav|ogg|exe|dll|so|dylib|class|jar|min\.js|map)$/i;
const LARGE_DIFF = 500 * 1024; // ask before sending requests bigger than this

// Azure upload of the generated changelog / release notes.
const AZURE_SEND_KEY = 'devAssist.azure.send'; // 'off' | 'changelog' | 'release' | 'both'
const AZURE_SENDS = ['off', 'changelog', 'release', 'both'];
const AZURE_CONTAINER_KEY = 'devAssist.azure.container';
const AZURE_URL_KEY = 'devAssist.azure.accountUrl'; // blob endpoint of the chosen storage account
const AZURE_TENANT_KEY = 'devAssist.azure.tenantId'; // Entra tenant that account belongs to
const AZURE_OVERWRITE_KEY = 'devAssist.azure.overwrite';
const LEGACY_AZURE_SECRET = 'devAssist.azure.connectionString'; // pre-1.0.1, removed once Entra is set up

function getAzureSettings(context) {
  const g = context.globalState;
  const send = g.get(AZURE_SEND_KEY, 'off');
  return {
    send: AZURE_SENDS.includes(send) ? send : 'off',
    container: String(g.get(AZURE_CONTAINER_KEY, '') || ''),
    accountUrl: String(g.get(AZURE_URL_KEY, '') || ''),
    tenantId: String(g.get(AZURE_TENANT_KEY, '') || ''),
    overwrite: !!g.get(AZURE_OVERWRITE_KEY, false)
  };
}

// Prompts saved from the sidebar or the Command Palette need a provider, a model and an attachment choice.
const ATTACH_LABELS = { none: 'None', diff: 'Git diff', project: 'Project files', [ATTACH_BOTH]: 'Git diff + project files' };

// What the sidebar sends -> { provider, model, attachment }, or null when anything is missing or invalid.
function readPromptConfig(msg) {
  const provider = String((msg && msg.provider) || '');
  const model = String((msg && msg.model) || '').trim().slice(0, 200);
  const attachment = String((msg && msg.attachment) || '');
  if (!PROVIDERS.some((p) => p.id === provider) || !model || !ATTACHMENT_CHOICES.includes(attachment)) return null;
  return { provider, model, attachment };
}

// The JSON saved next to a prompt's .txt: the same shape as presets/*.json.
function promptConfigJson(cfg) {
  const attachments = cfg.attachment === ATTACH_BOTH ? ['diff', 'project'] : [cfg.attachment];
  return { attachments, defaultAttachment: cfg.attachment, provider: cfg.provider, model: cfg.model };
}

// Command Palette flow for the same three required choices. Returns null when cancelled.
async function askPromptConfig() {
  const prov = await vscode.window.showQuickPick(
    PROVIDERS.map((p) => ({ label: p.label, description: p.defaultModel, id: p.id })),
    { title: 'DevAssist: provider for this prompt (1/3)', placeHolder: 'Select the AI provider (required)', ignoreFocusOut: true }
  );
  if (!prov) return null;
  const model = await vscode.window.showInputBox({
    title: 'DevAssist: model for this prompt (2/3)',
    prompt: 'Model for this prompt (required)',
    placeHolder: getProvider(prov.id).defaultModel || 'model name',
    ignoreFocusOut: true,
    validateInput: (v) => (v.trim() ? undefined : 'A model is required.')
  });
  if (model === undefined) return null;
  const att = await vscode.window.showQuickPick(
    ATTACHMENT_CHOICES.map((a) => ({ label: ATTACH_LABELS[a], id: a })),
    { title: 'DevAssist: attachments for this prompt (3/3)', placeHolder: 'Select what to send with this prompt (required)', ignoreFocusOut: true }
  );
  if (!att) return null;
  return { provider: prov.id, model: model.trim(), attachment: att.id };
}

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
  // Which repository the shared override was meant for is unknown, so it is dropped.
  if (context.globalState.get(LEGACY_VERSION_OVERRIDE_KEY) !== undefined) await context.globalState.update(LEGACY_VERSION_OVERRIDE_KEY, undefined);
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

// Provider and model for one preset. Order: the person's choice in the sidebar, then the preset's JSON file,
// then Settings. A JSON model only applies to the provider the JSON (or Settings) selects.
function resolvePresetAi(context, preset, override) {
  const g = context.globalState;
  const cfg = (preset && preset.config) || {};
  const ov = override === undefined ? ((g.get(PRESET_MODELS_KEY, {}) || {})[preset && preset.id] || {}) : override;
  const baseId = cfg.provider || getProvider(g.get(PROVIDER_KEY, 'gemini')).id;
  const provider = getProvider(ov.provider && PROVIDERS.some((p) => p.id === ov.provider) ? ov.provider : baseId);
  const models = g.get(MODELS_KEY, {}) || {};
  return {
    provider: provider.id,
    providerLabel: provider.label,
    model: ov.model || (provider.id === baseId && cfg.model) || models[provider.id] || provider.defaultModel,
    baseUrl: g.get(CUSTOM_URL_KEY, '')
  };
}

// The attachment for a preset: the person's saved choice if the preset allows it, else the preset's default.
function presetAttachment(context, preset) {
  const cfg = preset.config;
  const stored = getAttachments(context)[preset.id];
  return cfg.attachments.includes(stored) ? stored : cfg.defaultAttachment;
}

function getAutomation(context) {
  const autoTag = !!context.globalState.get(AUTOTAG_KEY, false);
  const releaseTitle = context.globalState.get(RELEASE_TITLE_KEY, 'version');
  return {
    autoTag,
    autoRelease: autoTag && !!context.globalState.get(AUTORELEASE_KEY, false),
    releaseTitle: RELEASE_TITLES.includes(releaseTitle) ? releaseTitle : 'version'
  };
}

// The README that UpdateReadMe and CreateReadMe work on. Stored per workspace.
function getReadmePath(context) {
  const v = String(context.workspaceState.get(README_PATH_KEY, '') || '').trim();
  return v || README_DEFAULT_PATH;
}

// Absolute path of the chosen README and its repo-relative form (forward slashes) when it is inside `base`.
function resolveReadme(context, base) {
  const chosen = getReadmePath(context);
  const abs = path.isAbsolute(chosen) ? path.normalize(chosen) : path.join(base, chosen);
  const rel = path.relative(base, abs).split(path.sep).join('/');
  return { abs, rel: rel && !rel.startsWith('..') && !path.isAbsolute(rel) ? rel : abs };
}

// What the person typed or picked -> what is stored: relative to `base` when inside it.
function normalizeReadmePath(value, base) {
  const v = String(value || '').trim();
  if (!v) return README_DEFAULT_PATH;
  if (!path.isAbsolute(v) || !base) return v.replace(/\\/g, '/');
  const rel = path.relative(base, v);
  return rel && !rel.startsWith('..') && !path.isAbsolute(rel) ? rel.split(path.sep).join('/') : path.normalize(v);
}

function getAttachments(context) {
  return context.globalState.get(ATTACHMENTS_KEY, {});
}

function workspaceDir() {
  const f = vscode.workspace.workspaceFolders;
  return f && f.length ? f[0].uri.fsPath : null;
}

/* ---------------------------- Repositories ----------------------------- */
const REPO_KEY = 'devAssist.repo'; // per workspace: root of the repository picked in the sidebar
let repoScan; // cached: scanning nested folders on every file save would be wasteful

function workspaceRepos(rescan) {
  if (rescan || !repoScan) repoScan = findRepos((vscode.workspace.workspaceFolders || []).map((f) => f.uri.fsPath));
  return repoScan;
}

// The repository everything works on: the sidebar's choice, else the first one found. null when none.
async function activeRepo(context) {
  const repos = await workspaceRepos();
  const chosen = context.workspaceState.get(REPO_KEY, '');
  const hit = repos.find((r) => r.root === chosen) || repos[0];
  return hit ? hit.root : null;
}

// Each repository has its own keys, so windows on different repositories never overwrite each other's values.
const repoKey = (root) => (process.platform === 'win32' ? path.resolve(root).toLowerCase() : path.resolve(root));

function getVersionOverride(context, root) {
  return root ? context.globalState.get(VERSION_OVERRIDE_PREFIX + repoKey(root), '') : '';
}

function setVersionOverride(context, root, value) {
  return context.globalState.update(VERSION_OVERRIDE_PREFIX + repoKey(root), value || undefined);
}

function getDismissed(context, root) {
  return context.globalState.get(DISMISSED_PREFIX + repoKey(root), []);
}

function dismissOffer(context, root, hash) {
  return context.globalState.update(DISMISSED_PREFIX + repoKey(root), [hash, ...getDismissed(context, root)].slice(0, 50));
}

/* ------------------------------ Git state ------------------------------ */
// Repo list + commit list for the sidebar dropdowns.
async function readGitState(context) {
  const repos = await workspaceRepos();
  const root = await activeRepo(context);
  if (!root) return { inRepo: false, commits: [], repos };
  const commits = await listCommits(root);
  return {
    inRepo: true,
    root,
    repos,
    branch: await currentBranch(root),
    commits,
    filled: await filledVersion(root, UNCOMMITTED, commits),
    stamp: Date.now(),
    changes: await changesSincePush(root)
  };
}

// "3 files changed, +120 −8 since origin/main" — everything not yet pushed (commits + uncommitted edits).
function changesSummary(state) {
  const c = state.changes;
  if (!c) return `${state.commits.length} commit(s)`;
  if (!c.files) return `no changes since ${c.base}`;
  const parts = [];
  if (c.added) parts.push(`${c.added} added`);
  if (c.deleted) parts.push(`${c.deleted} deleted`);
  const detail = parts.length ? ` (${parts.join(', ')})` : '';
  return `${c.files} file${c.files === 1 ? '' : 's'} changed${detail}, (+${c.insertions}, -${c.deletions}) since ${c.base}`;
}

function gitStatusText(state) {
  if (!state) return { inRepo: false, text: 'Checking for a git repository…' };
  if (!state.inRepo) return { inRepo: false, text: 'Not a git repository — "git diff" attachments are unavailable.' };
  return { inRepo: true, text: `Git repository · ${state.branch || '(no branch)'} · ${changesSummary(state)}` };
}

/* ----------------------------- Claude Code ----------------------------- */
function claudeExecutable(configured) {
  const ext = vscode.extensions.getExtension('anthropic.claude-code');
  return findClaude(configured, ext ? ext.extensionPath : '');
}

// { exe, ok, text, problem } describing whether Claude Code is installed and signed in. `problem` is a short form
// of the text for the Settings header, when not ok.
async function claudeStatus(configured) {
  const exe = claudeExecutable(configured);
  if (!exe) {
    return { exe, ok: false, problem: 'Not found', text: String(configured || '').trim() ? 'There is no file at that path.' : 'Claude Code was not found. Install it, or enter its path below.' };
  }
  try {
    const s = await authStatus(exe);
    if (!s.loggedIn) return { exe, ok: false, problem: 'Sign in', text: 'Not signed in to Claude Code.' };
    const how = s.subscriptionType ? `${s.subscriptionType} subscription` : s.authMethod;
    return { exe, ok: true, text: `Signed in${how ? ` (${how})` : ''}.` };
  } catch (err) {
    return { exe, ok: false, problem: 'Check failed', text: `Could not check the sign-in: ${err.message}` };
  }
}

// Claude Code's own sign-in, in a terminal. DevAssist never sees the credentials.
function claudeSignIn(configured) {
  const exe = claudeExecutable(configured);
  if (!exe) return vscode.window.showWarningMessage('DevAssist: Claude Code was not found. Set its path in Settings.');
  const env = {};
  for (const name of AUTH_ENV) env[name] = null; // null removes the variable from the terminal
  vscode.window.createTerminal({ name: 'Claude sign-in', shellPath: exe, shellArgs: ['auth', 'login'], env }).show();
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

const README_UPDATE_REMINDER = [
  '## Your task now',
  'Do NOT output the README. Output only the edits that the git diff makes necessary, using the EDIT block format from the instructions.',
  '- Each FIND must be copied exactly, whole lines only, from the README between the BEGIN/END README lines above.',
  '- To insert something, FIND a neighbouring line and repeat it in REPLACE together with the new lines.',
  '- Fix every README line the diff makes wrong, and document new user-facing behavior the diff adds (commands, settings, presets, UI options, files) as new bullets or steps in the matching existing section, in the style of its neighbors. Touch nothing else. If a Hints section is present, work through every item in it first.',
  '- Reply NO CHANGES only if you checked the diff and the Hints and every README line is still accurate.',
  '- Reply with EDIT blocks (or NO CHANGES) only: no code fences, no commentary.'
].join('\n');

// The README step doesn't need lockfile churn, and a huge diff drowns out the README.
function trimDiffForReadme(diff) {
  const sections = diff.split(/^(?=diff --git )/m);
  const kept = [];
  let size = 0;
  let dropped = 0;
  for (const sec of sections) {
    const header = /^diff --git a\/(.+?) b\//.exec(sec);
    if (header && /(^|\/)(package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml)$|\.lock$/.test(header[1])) continue;
    if (size + sec.length > README_DIFF_MAX) { dropped++; continue; }
    size += sec.length;
    kept.push(sec);
  }
  const note = dropped ? `\n\n(${dropped} more changed file(s) were left out because the diff is large.)` : '';
  return kept.join('').trim() + note;
}

// Rejects a "README update" that is really a rewrite: lost sections, a big shrink, or many invented sections.
// Returns '' when the new README looks like an update of the old one, else the reason.
function readmeRewriteReason(current, next) {
  const headings = (text) => {
    const out = [];
    let fenced = false;
    for (const line of text.split(/\r?\n/)) {
      if (/^\s*```/.test(line)) fenced = !fenced;
      else if (!fenced && /^#{1,6}\s+\S/.test(line)) out.push(line.replace(/^#+\s*/, '').trim().toLowerCase());
    }
    return out;
  };
  const before = headings(current);
  const after = headings(next);
  const missing = before.filter((h) => !after.includes(h));
  const added = after.filter((h) => !before.includes(h));
  if (missing.length > Math.max(1, Math.floor(before.length * 0.25))) {
    return `it dropped ${missing.length} of ${before.length} sections (${missing.slice(0, 4).join(', ')}${missing.length > 4 ? ', …' : ''})`;
  }
  if (added.length > Math.max(2, Math.floor(before.length * 0.5))) {
    return `it added ${added.length} new sections (${added.slice(0, 4).join(', ')}${added.length > 4 ? ', …' : ''})`;
  }
  if (current.length > 400 && next.length < current.length * 0.6) {
    return `it shrank the README from ${current.length} to ${next.length} characters`;
  }
  return '';
}

// ---- README edits ----------------------------------------------------------
// UpdateReadMe.txt makes the model reply with edit blocks instead of a whole README:
//   ===EDIT===
//   FIND:
//   <whole lines copied from the README>
//   REPLACE:
//   <new lines; empty to delete the FIND lines>
//   ===END EDIT===
// or the single line NO CHANGES. DevAssist applies them, so untouched lines can never drift.
function parseReadmeEdits(output) {
  const text = stripOuterFence(output).replace(/\r\n/g, '\n');
  const edits = [];
  const re = /^===EDIT===[ \t]*\n([\s\S]*?)^===END EDIT===[ \t]*$/gm;
  let m;
  while ((m = re.exec(text))) {
    const f = /^FIND:[ \t]*\n([\s\S]*?)\n?^REPLACE:[ \t]*\n?([\s\S]*)$/m.exec(m[1]);
    if (!f) { edits.push({ error: 'malformed block (needs FIND: and REPLACE:)' }); continue; }
    edits.push({ find: f[1], replace: f[2].replace(/\n$/, '') });
  }
  return { edits, none: !edits.length && /^\s*NO CHANGES\s*$/m.test(text) };
}

// Applies edits line-wise (trailing whitespace ignored when matching). A FIND must match exactly one
// place, otherwise that edit is skipped. Keeps the README's line endings.
function applyReadmeEdits(current, edits) {
  const crlf = current.includes('\r\n');
  const lines = current.replace(/\r\n/g, '\n').split('\n');
  const applied = [];
  const skipped = [];
  edits.forEach((e, i) => {
    const label = `edit ${i + 1}`;
    if (e.error) { skipped.push(`${label}: ${e.error}`); return; }
    const find = e.find.split('\n').map((l) => l.trimEnd());
    while (find.length && !find[0].trim()) find.shift();
    while (find.length && !find[find.length - 1].trim()) find.pop();
    if (!find.length) { skipped.push(`${label}: empty FIND`); return; }
    const hits = [];
    for (let s = 0; s + find.length <= lines.length; s++) {
      let ok = true;
      for (let k = 0; k < find.length; k++) if (lines[s + k].trimEnd() !== find[k]) { ok = false; break; }
      if (ok) hits.push(s);
    }
    if (hits.length !== 1) {
      skipped.push(`${label}: FIND ${hits.length ? `matched ${hits.length} places` : 'was not found in the README'} ("${find[0].slice(0, 60)}")`);
      return;
    }
    const rep = e.replace === '' ? [] : e.replace.split('\n');
    if (rep.length === find.length && rep.every((l, k) => l.trimEnd() === find[k])) return; // no-op
    lines.splice(hits[0], find.length, ...rep);
    applied.push(label);
  });
  return { next: lines.join(crlf ? '\r\n' : '\n'), applied, skipped };
}

// Run of UpdateReadMe.txt: applies the model's edits to the root README.md in the working tree, so the
// change can go into the same commit as the code. Nothing is committed or pushed.
// Besides the model's edits, list items for settings/commands/files that the diff removes are offered
// for removal (the person confirms), so a weak model can't make the obvious cases get missed.
async function updateReadmeFile(readmePath, current, output, prompt, diff) {
  const { edits, none } = parseReadmeEdits(output);
  let next = current;
  let applied = [];
  let skipped = [];
  if (edits.length) {
    const r = applyReadmeEdits(current, edits);
    applied = r.applied;
    skipped = r.skipped;
    if (applied.length) {
      const rewrite = readmeRewriteReason(current, r.next);
      if (rewrite) {
        vscode.window.showWarningMessage(`DevAssist: the model's edits would rewrite README.md (${rewrite}), so they were ignored.`);
        applied = [];
      } else next = r.next;
    }
  }

  let removed = 0;
  const proposals = readmeStaleLines(next, diff).filter((x) => x.subject);
  if (proposals.length) {
    const picks = await vscode.window.showQuickPick(
      proposals.map((x) => ({ label: x.text.trim().slice(0, 90), description: `line ${x.line}`, detail: `The diff removes or renames: ${x.names.slice(0, 3).join(', ')}`, picked: x.names.some((n) => /^[A-Za-z]+\.[A-Za-z.]+$/.test(n) && !/\.(js|json|md|txt|html|css|vsix)$/i.test(n)), x })),
      { canPickMany: true, title: 'DevAssist: remove these README lines?', placeHolder: 'Each line documents something the diff removes. Untick any that should stay.', ignoreFocusOut: true }
    );
    if (picks && picks.length) {
      const drop = new Set(picks.map((p) => p.x.text));
      const crlf = next.includes('\r\n');
      const kept = next.replace(/\r\n/g, '\n').split('\n').filter((l) => !drop.has(l));
      removed = picks.length;
      next = kept.join(crlf ? '\r\n' : '\n');
    }
  }

  if (next === current) {
    if (none) {
      log('UpdateReadMe: the model replied NO CHANGES.');
      const pick = await vscode.window.showInformationMessage('DevAssist: the model says README.md needs no changes.', 'Show model reply', 'Show prompt');
      if (pick === 'Show model reply') await openUntitled(output);
      else if (pick === 'Show prompt') await openUntitled(prompt || '');
    } else {
      log(`UpdateReadMe: nothing applied. ${edits.length} edit(s) parsed, skipped: ${skipped.join('; ') || 'none'}. Reply starts: ${JSON.stringify(output.slice(0, 300))}`);
      const why = edits.length ? `none of the model's edits matched README.md (${skipped.join('; ')})` : 'the model did not return any ===EDIT=== blocks, so it ignored the instructions';
      const pick = await vscode.window.showWarningMessage(`DevAssist: README.md was not changed — ${why}.`, 'Show model reply', 'Show prompt');
      if (pick === 'Show model reply') await openUntitled(output);
      else if (pick === 'Show prompt') await openUntitled(prompt || '');
    }
    return;
  }

  const dirty = vscode.workspace.textDocuments.find((d) => d.uri.fsPath === readmePath && d.isDirty);
  if (dirty) return vscode.window.showWarningMessage('DevAssist: README.md has unsaved changes in the editor. Save or close it, then run the preset again.');
  try {
    fs.writeFileSync(readmePath, next, 'utf8');
  } catch (err) {
    return vscode.window.showErrorMessage(`DevAssist: could not write README.md — ${err.message}`);
  }
  const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(readmePath));
  await vscode.window.showTextDocument(doc, { preview: false });
  const parts = [];
  if (applied.length) parts.push(`${applied.length} of ${edits.length} model edit(s)`);
  if (removed) parts.push(`${removed} stale line(s) removed`);
  const tail = skipped.length ? ` Skipped: ${skipped.join('; ')}.` : '';
  vscode.window.showInformationMessage(`DevAssist: README.md updated (${parts.join(', ')}). Review it, then commit it with your changes.${tail}`);
}

// Text search of the diff for README lines it makes stale. A backticked name in the README that the diff
// removes (and never re-adds) is "removed or renamed"; a `devAssist.*` name the diff adds that the README
// doesn't mention may be "new". These are hints for the model and, for removed list items, proposals
// the person can confirm.
function diffSides(diff) {
  const removed = [];
  const present = [];
  for (const l of diff.split('\n')) {
    if (/^-(?!--)/.test(l)) removed.push(l.slice(1));
    else if (/^[+ ](?!\+\+)/.test(l)) present.push(l.slice(1)); // added or unchanged context: still present
  }
  return { rem: removed.join('\n'), add: present.join('\n') };
}

// [{ line, text, names, subject }] ; `subject` is true when the line is a list item whose first
// backticked name is one of the removed names (e.g. "- `devAssist.autoReadme`: ...").
function readmeStaleLines(readme, diff) {
  const { rem, add } = diffSides(diff);
  const out = [];
  let fenced = false;
  readme.replace(/\r\n/g, '\n').split('\n').forEach((text, i) => {
    if (/^\s*```/.test(text)) { fenced = !fenced; return; }
    if (fenced) return;
    const names = new Set();
    for (const m of text.matchAll(/`([^`\n]+)`/g)) {
      const t = m[1].replace(/<[^>]*>/g, '').replace(/[:()]+$/, '').trim();
      if (t.length >= 5) names.add(t);
      const last = t.split('.').pop();
      if (last.length >= 5 && last !== t && !/^(js|json|md|txt|html|css|vsix)$/i.test(last)) names.add(last);
    }
    const gone = [...names].filter((n) => rem.includes(n) && !add.includes(n));
    if (!gone.length) return;
    const first = /^\s*[-*]\s+`([^`\n]+)`/.exec(text);
    const key = first ? first[1].replace(/<[^>]*>/g, '').replace(/[:()]+$/, '').trim() : '';
    const keyLast = key.split('.').pop();
    out.push({ line: i + 1, text, names: gone, subject: !!key && (gone.includes(key) || gone.includes(keyLast)) });
  });
  return out;
}

function readmeHints(readme, diff) {
  const { rem, add } = diffSides(diff);
  const stale = readmeStaleLines(readme, diff).map((x) => `- README line ${x.line}: ${x.text.trim()}\n  (the diff removes or renames: ${x.names.slice(0, 3).join(', ')})`);
  const fresh = [...new Set((add.match(/devAssist\.[A-Za-z]+/g) || []))]
    .filter((n) => !readme.includes(n) && !rem.includes(n)).slice(0, 15);
  const out = [];
  if (stale.length) out.push('README lines that mention names the diff removes or renames. Each needs an edit (update or remove the line) unless the diff shows it is still accurate:\n' + stale.slice(0, 25).join('\n'));
  if (fresh.length) out.push('Names the diff adds that the README does not mention. Add them only if the README already documents things of that kind (settings, commands):\n' + fresh.map((n) => '- ' + n).join('\n'));
  return out.join('\n\n');
}

const README_UPDATE_PROJECT_REMINDER = [
  '## Your task now',
  'Do NOT output the README. Compare the README with the project files above and output only the edits that are needed, using the EDIT block format from the instructions.',
  '- Each FIND must be copied exactly, whole lines only, from the README between the BEGIN/END README lines.',
  '- Fix README lines that the project files contradict (names, paths, commands, settings, defaults, requirements, steps). Add user-facing behavior that the README leaves out, as new bullets or steps in the matching existing section, in the style of its neighbors. Touch nothing else.',
  '- Every fix must use only facts from the project files. If nothing needs to change, reply with exactly: NO CHANGES',
  '- Reply with EDIT blocks (or NO CHANGES) only: no code fences, no commentary.'
].join('\n');

function buildPrompt(presetText, ctx) {
  let body = presetText.trim();
  const wantsFiles = body.includes('===FILE:');
  const hasHeading = DIFF_HEADING.test(body);
  if (hasHeading) body = body.replace(DIFF_HEADING, '').trim();
  if (!wantsFiles) body += '\n\n' + PLAIN_TEXT_NOTE;
  if (!ctx) return body;

  const meta = [];
  if (ctx.version) meta.push(`Version: ${ctx.version}`);
  meta.push(`Date: ${ctx.date || localDate()}`);
  if (ctx.previous) meta.push(`Previous: ${ctx.previous}`);
  if (ctx.repo) meta.push(`Repo: ${ctx.repo}`);
  let tail = '';
  if (ctx.project) tail += '\n\n## Project files\n' + ctx.project;
  if (ctx.readme && ctx.diff !== undefined) {
    // README update: diff first, README LAST, then a closing instruction, so the model's final
    // context is the file it has to reproduce rather than a wall of source diff.
    tail += '\n\n## Git diff\n' + trimDiffForReadme(ctx.diff);
    tail += '\n\n=====BEGIN README=====\n' + ctx.readme.replace(/\s+$/, '') + '\n=====END README=====';
    const hints = readmeHints(ctx.readme, ctx.diff);
    if (hints) tail += '\n\n## Hints (found by a text search of the diff; verify against it)\n' + hints;
    tail += '\n\n' + README_UPDATE_REMINDER;
  } else {
    if (ctx.readme) tail += '\n\n=====BEGIN README=====\n' + ctx.readme.replace(/\s+$/, '') + '\n=====END README=====';
    if (ctx.readme && ctx.project) tail += '\n\n' + README_UPDATE_PROJECT_REMINDER; // UpdateReadMe run on project files
    if (ctx.diff !== undefined) tail += '\n\n## Git diff\n' + ctx.diff;
  }
  return meta.join('\n') + '\n\n' + body + tail;
}

async function openUntitled(text, language) {
  const doc = await vscode.workspace.openTextDocument({ content: text, language: language || 'plaintext' });
  await vscode.window.showTextDocument(doc, { preview: false });
}

// Version from the sidebar. '' = none given, null = invalid, else 'X.Y.Z' (no leading v).
const VERSION_RE_FULL = /^v?\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?$/i;
function normalizeVersion(text) {
  const t = String(text || '').trim();
  if (!t) return '';
  return VERSION_RE_FULL.test(t) ? t.replace(/^v/i, '') : null;
}

// 'v1-2-3' for 1.2.3 (used in output file names, e.g. CHANGELOG-v1-2-3.md).
function versionSlug(version) {
  return 'v' + String(version).replace(/[^0-9A-Za-z]+/g, '-').replace(/^-+|-+$/g, '');
}

// The changelog and release notes carry their version in the file name; other files keep their name.
function versionedName(name, version) {
  if (!version) return name;
  const m = /^(CHANGELOG|RELEASE_NOTES)(\.md)$/i.exec(name);
  return m ? `${m[1].toUpperCase()}-${versionSlug(version)}${m[2]}` : name;
}

// Asks for a version by hand when none could be found. Returns 'X.Y.Z' (no leading v), or '' if cancelled.
// `released`: versions that are not accepted.
async function promptForVersion(reason, released = new Set()) {
  const value = await vscode.window.showInputBox({
    title: 'DevAssist: version',
    prompt: `${reason} Enter the version to use (for example 1.2.3).`,
    placeHolder: '1.2.3',
    ignoreFocusOut: true,
    validateInput: (t) => {
      const v = normalizeVersion(t);
      if (!v) return 'Use a version like 1.2.3 or 1.2.3-beta.1';
      return released.has(v) ? `${v} is already released.` : undefined;
    }
  });
  return value ? value.trim().replace(/^v/i, '') : '';
}

// Asks which version new work is for, because `version` already has a tag. Returns '' when cancelled.
async function askNextVersion(root, version, released) {
  const last = (await branchTag(root)).replace(/^v/i, '') || version;
  const [core, pre] = last.split(/-(.*)/);
  const [major, minor, patch] = core.split('.').map(Number);
  const fromPackage = await versionFor(root, UNCOMMITTED, []);
  const options = [
    ...(VERSION_RE_FULL.test(fromPackage) && compareVersions(fromPackage, last) > 0 ? [[fromPackage, 'from package.json']] : []),
    ...(pre ? [[core, 'final release']] : []),
    [`${major}.${minor}.${patch + 1}`, 'patch'],
    [`${major}.${minor + 1}.0`, 'minor'],
    [`${major + 1}.0.0`, 'major']
  ];
  const items = [];
  for (const [label, description] of options) {
    const same = items.find((i) => i.label === label);
    if (same) same.description += `, ${description}`;
    else if (!released.has(label)) items.push({ label, description });
  }
  const other = { label: 'Other…', description: 'type a version' };
  const pick = await vscode.window.showQuickPick([...items, other], {
    title: `DevAssist: ${version} is already released`, placeHolder: 'Which version is this work for?', ignoreFocusOut: true
  });
  if (!pick) return '';
  return pick === other ? promptForVersion(`${version} is already released.`, released) : pick.label;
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
async function collectProject(root, ref, skipPath) {
  const all = (await trackedFiles(root, ref)).sort((a, b) => a.path.localeCompare(b.path));
  const wanted = all
    .filter((f) => !PROJECT_SKIP_PATH.test(f.path) && !PROJECT_SKIP_EXT.test(f.path) && f.path !== skipPath && f.size <= PROJECT_MAX_FILE)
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
async function saveCreatedReadme(target, output) {
  if (!target) {
    vscode.window.showWarningMessage('DevAssist: open a folder to save README.md. The generated README is open in a new tab.');
    return openUntitled(output);
  }
  let previous = null;
  try { previous = fs.readFileSync(target, 'utf8'); } catch { /* none yet */ }
  const text = fitReadme(output, previous);
  if (!text.trim()) {
    vscode.window.showErrorMessage('DevAssist: the model returned an empty README. The raw reply is open in a new tab.');
    return openUntitled(output);
  }
  if (previous !== null) {
    const pick = await vscode.window.showWarningMessage(`DevAssist: ${path.basename(target)} already exists. Replace it with the generated one?`, { modal: true }, 'Replace');
    if (pick !== 'Replace') { // Cancel / Esc: keep the file, show the generated README in an untitled tab
      vscode.window.showInformationMessage(`DevAssist: ${path.basename(target)} was left unchanged. The generated README is open in a new tab.`);
      return openUntitled(text, 'markdown');
    }
  }
  try {
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, text, 'utf8');
  } catch (err) {
    vscode.window.showErrorMessage(`DevAssist: could not write ${path.basename(target)} — ${err.message}`);
    return openUntitled(text, 'markdown');
  }
  const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(target));
  await vscode.window.showTextDocument(doc, { preview: false });
  vscode.window.showInformationMessage(`DevAssist: ${previous === null ? 'created' : 'replaced'} ${path.basename(target)}.`);
}

// The provider settings generate() needs for a preset, or null (after telling the person what is missing).
async function readyAi(context, preset) {
  const ai = resolvePresetAi(context, preset);
  const usesClaude = getProvider(ai.provider).type === 'claude-code';
  const apiKey = usesClaude ? '' : await context.secrets.get(apiKeySecret(ai.provider));
  let claudePath = '';
  if (usesClaude) {
    const status = await claudeStatus(context.globalState.get(CLAUDE_PATH_KEY, ''));
    if (!status.ok) {
      const pick = await vscode.window.showWarningMessage(`DevAssist: ${status.text}`, ...(status.exe ? ['Sign in', 'Open Settings'] : ['Open Settings']));
      if (pick === 'Sign in') claudeSignIn(context.globalState.get(CLAUDE_PATH_KEY, ''));
      else if (pick) vscode.commands.executeCommand('devAssist.openSettings', 'ai');
      return null;
    }
    claudePath = status.exe;
  }
  if ((!usesClaude && !apiKey) || !ai.model) {
    const what = !usesClaude && !apiKey ? `an API key for ${ai.providerLabel}` : `a model for ${ai.providerLabel}`;
    const pick = await vscode.window.showWarningMessage(`DevAssist: set ${what} first.`, 'Open Settings');
    if (pick) vscode.commands.executeCommand('devAssist.openSettings', 'ai');
    return null;
  }
  return { ...ai, apiKey, claudePath };
}

/* --------------------------- Profile READMEs --------------------------- */
const PROFILE_DIR = 'output/profile';

// The GitHub username from Settings, else the owner of the repository's origin remote. '' when neither is known.
async function profileUser(context, root) {
  const set = String(context.globalState.get(GITHUB_USER_KEY, '') || '').trim();
  return set || (root ? (await githubRepo(root)).split('/')[0] : '');
}

// Saves the profile README and its images to <base>/output/profile/, asking before replacing a different draft.
async function saveProfileReadme(base, tokens, login) {
  const { text, assets } = profile.expandTokens(tokens);
  const { files, missing } = await profile.renderAssets(assets);
  const names = Object.keys(files);
  const target = path.join(base, PROFILE_DIR, 'README.md');
  let previous = null;
  try { previous = fs.readFileSync(target, 'utf8'); } catch { /* none yet */ }
  if (vscode.workspace.textDocuments.some((d) => d.uri.fsPath === target && d.isDirty)) {
    vscode.window.showWarningMessage(`DevAssist: ${PROFILE_DIR}/README.md has unsaved changes, so it was left alone. The new version is open in a new tab.`);
    return openUntitled(text, 'markdown');
  }
  if (previous !== null && previous !== text) {
    const pick = await vscode.window.showWarningMessage(`DevAssist: ${PROFILE_DIR}/README.md already exists. Replace it and its images?`, { modal: true }, 'Replace');
    if (pick !== 'Replace') return openUntitled(text, 'markdown');
  }
  try {
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, text, 'utf8');
    const dir = path.join(base, PROFILE_DIR, 'assets');
    if (names.length) fs.mkdirSync(dir, { recursive: true });
    // Images left over from an earlier draft would be copied to the profile too. Only DevAssist's own names go.
    for (const f of fs.existsSync(dir) ? fs.readdirSync(dir) : []) {
      if (profile.ASSET_FILE.test(f) && !files[`assets/${f}`]) fs.unlinkSync(path.join(dir, f));
    }
    for (const name of names) fs.writeFileSync(path.join(base, PROFILE_DIR, name), files[name], 'utf8');
  } catch (err) {
    vscode.window.showErrorMessage(`DevAssist: could not save to ${PROFILE_DIR} — ${err.message}`);
    return openUntitled(text, 'markdown');
  }
  const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(target));
  await vscode.window.showTextDocument(doc, { preview: false });
  if (text.includes('{{')) vscode.window.showWarningMessage('DevAssist: some {{...}} lines in the profile README could not be turned into images. Correct or remove them before publishing.');
  if (missing.length) vscode.window.showWarningMessage(`DevAssist: no logo was found for ${missing.join(', ')}, so letters are shown instead. Check the logo names or your connection.`);
  vscode.window.showInformationMessage(`DevAssist: saved the profile README to ${PROFILE_DIR}/. Review it, then copy ${names.length ? 'README.md and the assets folder' : 'README.md'} into your ${login}/${login} repository.`);
}

// CreateProfileReadme and UpdateProfileReadme. They read public GitHub data only, and nothing on GitHub is changed.
async function runProfilePreset(context, presetText, preset, ai, root) {
  const isUpdate = isPreset(preset.id, UPDATE_PROFILE_PRESET);
  const base = root || workspaceDir();
  if (!base) return vscode.window.showWarningMessage('DevAssist: open a folder first, so the profile README can be saved to it.');
  const wanted = await profileUser(context, root);
  if (!profile.USER_RE.test(wanted)) {
    const pick = await vscode.window.showWarningMessage('DevAssist: enter your GitHub username in Settings to use the profile presets.', 'Open Settings');
    if (pick) vscode.commands.executeCommand('devAssist.openSettings', 'githubUser');
    return;
  }
  const progress = (title, task) => vscode.window.withProgress(
    { location: vscode.ProgressLocation.Notification, title: `DevAssist: ${title}…`, cancellable: true }, (_p, token) => task(token));

  let tokens;
  let login;
  try {
    const data = await progress(`reading ${wanted}'s public GitHub profile`, (token) => profile.fetchProfile(wanted, token));
    login = data.user.login;
    if (!data.repos.length) return vscode.window.showWarningMessage(`DevAssist: ${login} has no public repositories to describe.`);
    if (isUpdate && !data.readme.trim()) {
      return vscode.window.showWarningMessage(`DevAssist: ${login} has no profile README on GitHub yet. Run CreateProfileReadme first.`);
    }
    const own = data.repos.filter((r) => !r.fork);
    let chosen = own.slice(0, profile.MAX_DETAILS);
    if (!isUpdate) {
      const suggested = new Set(own.filter((r) => !r.archived).slice(0, 6));
      const picks = await vscode.window.showQuickPick(
        [...own, ...data.repos.filter((r) => r.fork)].map((r) => ({
          label: r.name, description: [r.language, r.fork && 'fork', r.archived && 'archived'].filter(Boolean).join(' · '),
          detail: r.description || '', picked: suggested.has(r), r
        })),
        { canPickMany: true, title: 'DevAssist: projects to feature', placeHolder: `Tick up to ${profile.MAX_DETAILS}. Six fit the layout best.`, ignoreFocusOut: true }
      );
      if (!picks || !picks.length) return;
      if (picks.length > profile.MAX_DETAILS) return vscode.window.showWarningMessage(`DevAssist: pick ${profile.MAX_DETAILS} projects or fewer.`);
      chosen = picks.map((p) => p.r);
    }
    const detailed = await progress('reading the repositories', (token) => profile.fetchDetails(login, chosen, token));
    const current = profile.collapseTokens(data.readme);
    const facts = profile.profileFacts(data.user, detailed, own.filter((r) => !chosen.includes(r)));
    let prompt = `Date: ${localDate()}\n\n${presetText.trim()}\n\n${facts}`;
    if (current.trim()) prompt += `\n${isUpdate ? '' : '## Current profile README\n'}=====BEGIN README=====\n${current.trimEnd()}\n=====END README=====\n`;
    prompt += isUpdate
      ? '\n## Your task now\nDo NOT output the README. Compare it with the facts above and reply with EDIT blocks (or NO CHANGES) only. Each FIND must be whole lines copied exactly from the README.'
      : '\n## Your task now\nWrite the new profile README. Follow the Layout exactly and start with the banner line.';
    if (!(await confirmLarge(prompt, ai.model))) return;

    const output = await progress(`running "${preset.title}" on ${ai.model} (${ai.providerLabel})`, (token) => generate({
      provider: ai.provider, baseUrl: ai.baseUrl, apiKey: ai.apiKey, claudePath: ai.claudePath, model: ai.model, prompt, token,
      temperature: isUpdate ? README_TEMPERATURE : undefined
    }));

    if (isUpdate) {
      const { edits, none } = parseReadmeEdits(output);
      const r = applyReadmeEdits(current, edits);
      log(`${preset.title}: ${r.applied.length} of ${edits.length} edit(s) applied. Skipped: ${r.skipped.join('; ') || 'none'}.`);
      const rewrite = r.applied.length ? readmeRewriteReason(current, r.next) : '';
      if (!r.applied.length || rewrite) {
        const why = rewrite ? `the model's edits would rewrite it (${rewrite}), so they were ignored`
          : none ? 'the model says it needs no changes' : 'none of the model\'s edits could be applied';
        const pick = await vscode.window.showWarningMessage(`DevAssist: the profile README was not changed: ${why}.`, 'Show model reply');
        if (pick) await openUntitled(output);
        return;
      }
      if (r.skipped.length) vscode.window.showWarningMessage(`DevAssist: some edits were skipped: ${r.skipped.join('; ')}.`);
      tokens = r.next;
    } else {
      tokens = fitReadme(output, null);
      const start = tokens.search(/\{\{\s*banner\s*:/);
      if (start < 0) {
        vscode.window.showErrorMessage('DevAssist: the model did not follow the profile layout, so nothing was saved. Its reply is open in a new tab.');
        return openUntitled(output);
      }
      const fenced = /^```/m.test(tokens.slice(0, start));
      tokens = tokens.slice(start); // drops any preamble, and the code fence it may have opened
      if (fenced) tokens = tokens.replace(/\n```[ \t]*(?:\n[\s\S]*)?$/, '\n');
    }
    const unknown = profile.unknownLinks(tokens, facts + '\n' + data.readme);
    if (unknown.length) vscode.window.showWarningMessage(`DevAssist: check these links, which are not in your GitHub data: ${unknown.join(', ')}`);
  } catch (err) {
    return vscode.window.showErrorMessage(`DevAssist: ${err.message}`);
  }
  return saveProfileReadme(base, tokens, login);
}

/* ------------------------ Portfolio highlights ------------------------- */
let portfolioRunning = false;

const portfolioRepo = (context, repo) => (context.globalState.get(PORTFOLIO_REPOS_KEY, {}) || {})[repo.toLowerCase()] || {};
const savePortfolioRepo = (context, repo, entry) =>
  context.globalState.update(PORTFOLIO_REPOS_KEY, { ...(context.globalState.get(PORTFOLIO_REPOS_KEY, {}) || {}), [repo.toLowerCase()]: entry });

// Asks for JSON and lets the model correct a reply with problems once. What is still wrong after that is left out by
// `read`, or flagged on the review page when it is only too long.
async function askTwice(ai, prompt, read, token, images) {
  let reply = await generate({ ...ai, prompt, token, images });
  let result = read(reply);
  if (result.problems.length) {
    log(`PortfolioHighlights: asking for corrections: ${result.problems.join(' ')}`);
    const second = await generate({ ...ai, prompt: portfolio.retryPrompt(prompt, reply, result.problems), token, images });
    const again = read(second);
    if (again.value || !result.value) { reply = second; result = again; }
    if (result.problems.length) log(`PortfolioHighlights: still not right: ${result.problems.join(' ')}`);
  }
  return { value: result.value, reply };
}

async function askForJson(ai, prompt, read, token) {
  const { value, reply } = await askTwice(ai, prompt, read, token);
  if (!value) {
    await openUntitled(reply);
    throw new Error('the model did not return usable JSON, so no draft was made. Its reply is open in a new tab.');
  }
  return value;
}

// Which project on the website this repository belongs to. Asked once, then remembered. '' when cancelled.
async function choosePortfolioProject(context, site, repo, token) {
  const projects = await portfolio.listProjects(site, token);
  const pick = await vscode.window.showQuickPick(projects.map((p) => ({ label: p.title, description: p.slug, slug: p.slug })), {
    title: `DevAssist: which portfolio project is ${repo}?`, placeHolder: 'Remembered for this repository', ignoreFocusOut: true
  });
  if (!pick) return '';
  await savePortfolioRepo(context, repo, { slug: pick.slug });
  return pick.slug;
}

// { repo, site, az } for the portfolio commands, or null after telling the person what is missing.
async function portfolioTarget(context, root) {
  if (!root) { vscode.window.showWarningMessage('DevAssist: no git repository was found in this workspace.'); return null; }
  const repo = await githubRepo(root);
  if (!repo) { vscode.window.showWarningMessage('DevAssist: this needs a repository with a GitHub origin remote.'); return null; }
  const site = portfolio.siteOrigin(context.globalState.get(PORTFOLIO_SITE_KEY, ''));
  const az = getAzureSettings(context);
  if (site && az.accountUrl) return { repo, site, az };
  const what = site ? 'choose a storage account under Azure upload' : 'enter your portfolio website as a full https:// address';
  const pick = await vscode.window.showWarningMessage(`DevAssist: ${what} in Settings first.`, 'Open Settings');
  if (pick) vscode.commands.executeCommand('devAssist.openSettings', site ? 'azure' : 'portfolioSite');
  return null;
}

const portfolioProgress = (title, task) => vscode.window.withProgress(
  { location: vscode.ProgressLocation.Notification, title: `DevAssist: ${title}…`, cancellable: true }, (p, token) => task(token, p));

// The code behind the changelogs. Returns a function that gives, for one of them:
//   text, guessed: its diff, and whether the commits were found by a text search
//   link: the commit to link to, '' when unsure
//   after, before: the commits to photograph, '' when unknown
async function versionSources(root, versions) {
  const history = await listCommits(root);
  const { groups } = await versionGroups(root, history);
  const single = new Map(); // commit hash -> its own diff
  const diffOf = async (c) => {
    if (!single.has(c.hash)) single.set(c.hash, await diffFor(root, c.hash));
    return single.get(c.hash);
  };
  const parentOf = async (hash) => {
    try { return (await git(root, ['rev-parse', '--verify', '--quiet', `${hash}^`])).trim(); } catch { return ''; }
  };
  return async (changes) => {
    const { version } = changes;
    const group = groups.find((g) => g.version === version && g.commits.some((c) => portfolio.isNear(changes, c)));
    if (group) {
      const [last, first] = [group.commits[0].hash, group.commits[group.commits.length - 1].hash];
      return { text: await versionDiff(root, group), guessed: false, link: last, after: last, before: await parentOf(first) };
    }
    // No commit names this version: look for its changes in the commits of that day
    const near = history.filter((c) => portfolio.isNear(changes, c) && !portfolio.namesOther(c.subject, version, versions));
    for (const c of near) c.diff = await diffOf(c);
    const { matches, sure } = portfolio.matchCommits(changes, near);
    log(`PortfolioHighlights: no commit names v${version}. ${matches.length ? `Closest: ${matches.map((m) => `${shortHash(m.hash)} (${Math.round(m.score * 100)}%)`).join(', ')}${sure ? ', used for the link' : ''}.` : 'Only its changelog is used.'}`);
    // The work can be spread over a few commits: photograph from before the oldest to after the newest
    const likely = history.filter((c) => matches.some((m) => m.hash === c.hash && m.score >= SOURCE_MIN)).map((c) => c.hash);
    const after = likely[0] || (await tagTarget(root, `v${version}`));
    return {
      text: matches.map((m) => single.get(m.hash)).join('\n'), guessed: matches.length > 0, link: sure ? matches[0].hash : '',
      after, before: after ? await parentOf(likely[likely.length - 1] || after) : ''
    };
  };
}

// PortfolioHighlights: picks the best work from the changelogs published on the portfolio website, checks each pick
// against its code, and sends a draft to the private container the website's admin reads. Nothing is published.
async function runPortfolioPreset(context, presetText, preset, ai, root) {
  const target = await portfolioTarget(context, root);
  if (!target) return;
  const { repo, site, az } = target;
  const progress = portfolioProgress;

  let draft;
  let taken = { results: new Map() };
  let slug = portfolioRepo(context, repo).slug;
  try {
    const step = portfolio.splitPreset(presetText);
    if (!slug) slug = await progress('reading your portfolio projects', (token) => choosePortfolioProject(context, site, repo, token));
    if (!slug) return;

    // What to look at: everything, or only what is new since the last draft or the newest approved version
    let data;
    let since;
    while (since === undefined) {
      data = await progress(`reading ${slug} from ${new URL(site).hostname}`, (token) => portfolio.readProject(site, slug, token));
      if (!data.versions.length) return vscode.window.showWarningMessage(`DevAssist: ${slug} has no changelogs on the website yet. Upload them to Azure first.`);
      const approved = [...(data.project.highlights || []), ...(data.project.milestones || [])].map((x) => x.version);
      const last = portfolioRepo(context, repo).toVersion;
      const starts = !approved.length ? [] : [[last, 'your last draft'], [portfolio.newest(approved), 'the newest approved one']]
        .filter(([v], i, all) => v && data.versions.some((x) => portfolio.compareVersions(x, v) > 0) && all.findIndex((o) => o[0] === v) === i);
      const pick = await vscode.window.showQuickPick([
        { label: 'Fresh draft', detail: `Looks at all ${data.versions.length} versions. Publishing it replaces what is approved now.`, since: '' },
        ...starts.map(([v, what]) => ({ label: `Changes only, since v${v}`, detail: `Versions after ${what}. Added to the approved highlights.`, since: v })),
        { label: 'Choose another portfolio project…', detail: `Now: ${data.project.title}`, change: true }
      ], { title: `DevAssist: portfolio highlights for ${data.project.title}`, placeHolder: 'You review the draft in the admin before anything is published', ignoreFocusOut: true });
      if (!pick) return;
      if (!pick.change) since = pick.since;
      else {
        const other = await progress('reading your portfolio projects', (token) => choosePortfolioProject(context, site, repo, token));
        if (!other) return;
        slug = other;
      }
    }
    const isAddition = !!since;
    const versions = data.versions.filter((v) => !since || portfolio.compareVersions(v, since) > 0);
    const approved = isAddition ? { highlights: data.project.highlights || [], milestones: data.project.milestones || [] } : null;

    // 1. Pick from the changelogs
    const [logs, releases] = await progress(`reading ${versions.length} changelog(s)`, (token) => Promise.all([
      portfolio.readChangelogs(site, slug, versions, token), portfolio.readReleases(repo, token)]));
    if (!logs.length) return vscode.window.showWarningMessage('DevAssist: the changelogs on the website are empty.');
    if (logs.length < versions.length) log(`PortfolioHighlights: ${versions.length - logs.length} changelog(s) could not be read and are left out.`);
    const first = portfolio.pickPrompt(step.pick, { project: data.project, skills: data.skills, logs, notes: releases.notes, approved, date: localDate() });
    if (!(await confirmLarge(first, ai.model))) return;
    const picks = await progress(`choosing highlights on ${ai.model} (step 1 of 3)`, (token) =>
      askForJson(ai, first, (reply) => portfolio.readPicks(reply, logs.map((l) => l.version), isAddition), token));
    if (!picks.highlights.length && !picks.milestones.length) {
      return vscode.window.showInformationMessage('DevAssist: nothing since then is strong enough to add to the portfolio, so no draft was made.');
    }

    // 2. Write each one, checked against the code of its version
    let highlights = [];
    const commits = new Map();
    const sources = new Map();
    if (picks.highlights.length) {
      const sourceOf = await versionSources(root, data.versions);
      for (const version of new Set(picks.highlights.map((h) => h.version))) {
        const source = await sourceOf(logs.find((l) => l.version === version));
        sources.set(version, source);
        if (source.link && (await isPushed(root, source.link))) commits.set(version, source.link);
      }
      const second = portfolio.writePrompt(step.write, picks.highlights, { skills: data.skills, logs, diffs: sources, date: localDate() });
      if (!(await confirmLarge(second, ai.model))) return;
      highlights = await progress(`writing ${picks.highlights.length} highlights on ${ai.model} (step 2 of 3)`, (token) =>
        askForJson(ai, second, (reply) => portfolio.readTexts(reply, picks.highlights), token));
    }
    if (!highlights.length && (!isAddition || !picks.milestones.length)) {
      return vscode.window.showWarningMessage('DevAssist: none of the picks held up against the code, so no draft was made.');
    }
    draft = portfolio.buildDraft({ repo, mode: isAddition ? 'changes' : 'fresh', logs, highlights, milestones: picks.milestones, suggestions: picks.suggestions, releases, commits });

    // 3. Photograph each one before and after its change, or draw it when there is nothing to see
    if (draft.highlights.length) {
      taken = await takePortfolioPictures(context, ai, root, step, draft.highlights.map((h) => pictureJob(h, sources.get(h.version), data.versions, logs.find((l) => l.version === h.version).text)));
      if (taken.cancelled) {
        const pick = await vscode.window.showWarningMessage('DevAssist: making pictures was cancelled. The text of the draft is ready.', { modal: true }, 'Send without pictures');
        if (!pick) return;
      }
      for (const h of draft.highlights) {
        const r = taken.results.get(h.key);
        if (r) h.pictures = r.pictures;
        else if (taken.note) h.pictures = { before: null, after: null, sampleData: false, note: `No picture: ${taken.note}`.slice(0, 300) };
      }
    }
  } catch (err) {
    log(`PortfolioHighlights: ${err.message}`);
    return vscode.window.showErrorMessage(`DevAssist: ${err.message}`);
  }
  return sendPortfolioDraft(context, { root, repo, slug, site, az, draft, taken });
}

// What screenshots.js needs to know about one highlight. `source` comes from versionSources.
function pictureJob(h, source, versions, changelog) {
  const beforeVersion = portfolio.newest(versions.filter((v) => portfolio.compareVersions(v, h.version) < 0));
  return {
    key: h.key, title: h.title, version: h.version, problem: h.problem, fix: h.fix, result: h.result, changelog, diff: portfolio.trimDiff(source.text),
    evidence: !source.text ? 'changelog' : source.guessed && !source.link ? 'guess' : 'code',
    beforeVersion, after: source.after, before: beforeVersion ? source.before : ''
  };
}

// The set-up for running the app: { setup }, or { setup: null, noSetup } with the reason when it can't be run.
async function pictureSetup(context, root) {
  const none = (noSetup) => {
    log(`PortfolioHighlights: no screenshots: ${noSetup}`);
    return { setup: null, noSetup };
  };
  let setup;
  try {
    setup = screenshots.readSetup(root);
  } catch (err) {
    return none(err.message);
  }
  if (!setup) return none(`this repository has no ${screenshots.SETUP_FILE} yet.`);
  if (!setup.commands) return { setup };
  const allowed = context.globalState.get(PICTURE_COMMANDS_KEY, {}) || {};
  const hash = screenshots.setupHash(root);
  if (allowed[root] === hash) return { setup };
  const pick = await vscode.window.showWarningMessage('DevAssist: run these commands in copies of old versions to take pictures?', {
    modal: true, detail: `${setup.commands}\n\nThey come from ${screenshots.SETUP_FILE}. You are asked again when that folder changes.`
  }, 'Run');
  if (pick !== 'Run') return none('running the app was not allowed.');
  await context.globalState.update(PICTURE_COMMANDS_KEY, { ...allowed, [root]: hash });
  return { setup };
}

// Takes or draws the pictures of `jobs`. Resolves { results: Map of key -> { pictures, files, plan, diagram } } (rejected ones are in `pictures.unused`), with `noSetup`
// when only diagrams could be made, `note` when nothing could, or `cancelled`. It never throws: a draft without pictures is
// still worth sending.
async function takePortfolioPictures(context, ai, root, prompts, jobs) {
  const none = (note) => {
    log(`PortfolioHighlights: no pictures: ${note}`);
    return { results: new Map(), note };
  };
  let cancelled = false;
  try {
    const browserPath = findBrowser();
    if (!browserPath) return none('Chrome or Edge is needed, and neither was found.');
    const { setup, noSetup } = jobs.every((j) => j.kind === 'diagram') ? { setup: null, noSetup: '' } : await pictureSetup(context, root);
    const results = await portfolioProgress(`making pictures on ${ai.model}`, async (token, p) => {
      token.onCancellationRequested(() => { cancelled = true; });
      const ask = async (prompt, read, images) => {
        const { value } = await askTwice(ai, prompt, (reply) => read(portfolio.parseReply(reply)), token, images);
        if (!value) throw new Error('the model did not return a usable plan.');
        return value;
      };
      return screenshots.takePictures({
        root, setup, noSetup, browserPath, jobs, prompts, ask, look: getProvider(ai.provider).type === 'claude-code', token, log,
        report: (message) => p.report({ message })
      });
    });
    return { results, noSetup, notCleaned: await cleanPortfolioPictures(results) };
  } catch (err) {
    if (cancelled) return { results: new Map(), cancelled };
    return none(err.message);
  }
}

// Runs new pictures through the file cleaner before they are saved or sent. They were redrawn by the browser, which leaves
// out metadata, so this is a safety net: when it can't run, they are still sent. Returns why it could not, or ''.
async function cleanPortfolioPictures(results) {
  const files = [...results.values()].flatMap((r) => r.files);
  if (!files.length) return '';
  try {
    const cleaned = await cleaner.cleanPictures(files);
    files.forEach((f, i) => { f.content = cleaned[i].content; });
    const changed = cleaned.filter((c) => c.removed.length);
    log(`Pictures: ${files.length} went through the file cleaner. ${changed.length ? 'Removed:' : 'There was nothing to remove.'}`);
    for (const c of changed) log(`  ${c.name}: ${c.removed.map((r) => `${r.what} ×${r.count}`).join(', ')}`);
    return '';
  } catch (err) {
    log(`Pictures: they did not go through the file cleaner: ${err.message}`);
    return err.message;
  }
}

// Takes the pictures of one highlight again, from the last draft or the approved ones, and sends only those pictures.
async function retakePictures(context, presetText, ai, root) {
  const target = await portfolioTarget(context, root);
  if (!target) return;
  const { repo, site, az } = target;
  try {
    let { slug } = portfolioRepo(context, repo);
    if (!slug) slug = await portfolioProgress('reading your portfolio projects', (token) => choosePortfolioProject(context, site, repo, token));
    if (!slug) return;
    const data = await portfolioProgress(`reading ${slug} from ${new URL(site).hostname}`, (token) => portfolio.readProject(site, slug, token));
    const saved = savedDrafts(root);
    const items = [
      ...(data.project.highlights || []).map((h) => ({ h, from: 'approved' })), ...saved.highlights.map((h) => ({ h, from: 'last draft' }))
    ].filter((x, i, all) => x.h.key && all.findIndex((o) => o.h.key === x.h.key) === i);
    if (!items.length) return vscode.window.showInformationMessage('DevAssist: there is nothing to retake. Only highlights drafted with DevAssist 1.4.0 or later can get new pictures.');
    const pick = await vscode.window.showQuickPick(items.map((x) => ({ label: x.h.title, description: `v${x.h.version}, ${x.from}`, h: x.h })), {
      title: `DevAssist: retake the pictures of which highlight of ${data.project.title}?`, placeHolder: 'The current pictures stay until you replace them in the admin', ignoreFocusOut: true
    });
    if (!pick) return;
    const how = await vscode.window.showQuickPick([
      { label: 'Automatic', detail: 'A screenshot when the change can be seen, otherwise a diagram', make: '' },
      { label: 'Screenshot', detail: `Pictures of the app itself. Needs ${screenshots.SETUP_FILE}`, make: 'screenshot' },
      { label: 'Diagram', detail: 'Up to four boxes that show what changed', make: 'diagram' }
    ], { title: 'DevAssist: what kind of picture?', ignoreFocusOut: true });
    if (!how) return;
    const note = await vscode.window.showInputBox({
      title: 'DevAssist: what should be different?', ignoreFocusOut: true,
      prompt: how.make === 'diagram' ? 'Optional. For example: show where the message is stored.' : 'Optional. For example: show the filter open, or use the phone size.'
    });
    if (note === undefined) return;
    const { h } = pick;
    const [changes] = await portfolioProgress(`reading the changelog of v${h.version}`, (token) => portfolio.readChangelogs(site, slug, [h.version], token));
    if (!changes) return vscode.window.showWarningMessage(`DevAssist: the changelog of v${h.version} could not be read.`);
    const source = await (await versionSources(root, data.versions))(changes);
    const job = { ...pictureJob(h, source, data.versions, changes.text), note: note.trim().slice(0, 500), lastPlan: saved.plans[h.key], kind: how.make };
    const taken = await takePortfolioPictures(context, ai, root, portfolio.splitPreset(presetText), [job]);
    if (taken.cancelled) return;
    const result = taken.results.get(h.key);
    if (!result || !(result.pictures.after || result.pictures.unused)) {
      const why = result ? result.pictures.note : `No picture: ${taken.note}`;
      return vscode.window.showWarningMessage(`DevAssist: nothing was sent. ${why}`);
    }
    return sendPortfolioDraft(context, { root, repo, slug, site, az, draft: portfolio.buildPicturesDraft(repo, [{ key: h.key, pictures: result.pictures }]), taken });
  } catch (err) {
    log(`PortfolioHighlights: ${err.message}`);
    return vscode.window.showErrorMessage(`DevAssist: ${err.message}`);
  }
}

// What output/highlights/ still knows: the highlights of the newest draft, and the last plan used for each key.
function savedDrafts(root) {
  const dir = path.join(root, 'output', 'highlights');
  const read = (file) => {
    try { return JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8')); } catch { return null; }
  };
  let files = [];
  try { files = fs.readdirSync(dir).filter((f) => f.endsWith('.json')); } catch { /* no drafts yet */ }
  const stamp = (f) => f.replace(/^pictures-/, '');
  files.sort((a, b) => (stamp(a) < stamp(b) ? -1 : 1));
  const draft = read(files.filter((f) => !f.startsWith('pictures-')).pop() || '');
  return {
    highlights: (draft && Array.isArray(draft.highlights) && draft.highlights) || [],
    plans: Object.assign({}, ...files.map((f) => read(path.join(f.slice(0, -5), 'plans.json'))))
  };
}

// Saves the draft and its pictures to output/highlights/ first, so a failed upload never costs another run, then sends them to
// Azure. The pictures go first: the admin may import the draft as soon as it is there.
async function sendPortfolioDraft(context, { root, repo, slug, site, az, draft, taken }) {
  const isRetake = draft.mode === 'pictures';
  const name = portfolio.draftBlobName(repo, new Date(), isRetake ? 'pictures-' : '');
  const folder = name.slice(0, -5);
  const results = [...taken.results.values()];
  const pictures = results.flatMap((r) => r.files);
  const content = JSON.stringify(draft, null, 2) + '\n';
  const file = path.join(root, 'output', 'highlights', path.basename(name));
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(path.join(path.dirname(file), '.gitignore'), '*\n', 'utf8'); // nobody has reviewed these yet, and not every repository ignores output/
    fs.writeFileSync(file, content, 'utf8');
    const plans = Object.fromEntries([...taken.results].filter(([, r]) => r.plan).map(([key, r]) => [key, r.plan]));
    if (Object.keys(plans).length) { // everything with pictures has one
      const dir = file.slice(0, -5);
      fs.mkdirSync(dir, { recursive: true });
      for (const f of pictures) fs.writeFileSync(path.join(dir, f.name), f.content);
      fs.writeFileSync(path.join(dir, 'plans.json'), JSON.stringify(plans, null, 2) + '\n', 'utf8'); // for a retake
    }
  } catch (err) {
    log(`PortfolioHighlights: could not save ${file}: ${err.message}`);
    await openUntitled(content, 'json');
  }
  const diagrams = results.filter((r) => r.diagram).length;
  const shots = results.filter((r) => r.pictures.after).length - diagrams;
  const unused = results.filter((r) => r.pictures.unused);
  const count = !isRetake ? `${draft.highlights.length} highlight(s), ${shots} with screenshots, ${diagrams} with diagrams${unused.length ? `, ${unused.length} with unused pictures` : ''}, and ${draft.milestones.length} milestone(s)`
    : unused.length ? 'a new picture (not used by default)' : `a new ${diagrams ? 'diagram' : 'screenshot'}`;
  for (;;) {
    try {
      await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: 'DevAssist: sending the draft to Azure…' }, async () => {
        const target = azureTarget(az.accountUrl, az.tenantId);
        await azure.createContainer(target, portfolio.DRAFT_CONTAINER); // private; does nothing when it exists
        await portfolio.pool(pictures, 4, (f) => azure.uploadBlob({ target, container: portfolio.DRAFT_CONTAINER, name: `${folder}/${f.name}`, content: f.content, overwrite: true, contentType: 'image/webp' }));
        await azure.uploadBlob({ target, container: portfolio.DRAFT_CONTAINER, name, content, overwrite: true, contentType: 'application/json' });
      });
      break;
    } catch (err) {
      log(`PortfolioHighlights: upload failed: ${err.message}`);
      const pick = await vscode.window.showErrorMessage(`DevAssist: the draft is saved in output/highlights/ but was not sent. ${err.message}`, 'Try again');
      if (pick !== 'Try again') return;
    }
  }
  if (!isRetake) await savePortfolioRepo(context, repo, { slug, toVersion: draft.toVersion });
  log(`PortfolioHighlights: sent ${count} for ${slug} as ${name}.`);
  // Not awaited: a toast with a button only resolves when it is dismissed
  vscode.window.showInformationMessage(`DevAssist: sent ${count} for ${slug}. Import ${isRetake ? 'it' : 'them'} on the project's Highlights tab.${taken.note ? ` No pictures: ${taken.note}` : taken.noSetup && !isRetake ? ` No screenshots: ${taken.noSetup}` : ''}${!unused.length ? '' : isRetake ? ` The reason: ${unused[0].pictures.unused.reason}` : ' You decide there whether to use the unused ones.'}${taken.notCleaned ? ` The pictures did not go through the file cleaner: ${taken.notCleaned}` : ''}`, 'Open admin', 'Show draft').then(async (pick) => {
    if (pick === 'Open admin') vscode.env.openExternal(vscode.Uri.parse(`${site}/admin`));
    else if (pick) await openUntitled(content, 'json');
  });
}

// After a release: offers to look for new highlights, unless that was turned off for this repository.
async function remindPortfolio(context, repo, tag) {
  const entry = portfolioRepo(context, repo);
  if (entry.off) return;
  const pick = await vscode.window.showInformationMessage(`DevAssist: ${tag} is out. Look for portfolio highlights in it?`, 'Draft highlights', "Don't ask for this repository");
  if (pick === 'Draft highlights') await vscode.commands.executeCommand('devAssist.draftHighlights');
  else if (pick) await savePortfolioRepo(context, repo, { ...entry, off: true });
}

/* ------------------------------- Code map ------------------------------ */
// One map at a time is made or previewed. A push asks for a map by itself when "Auto code map" is on for the repository:
// it replaces that repository's earlier automatic preview, but waits for a preview the person opened.
let codeMapJob = null; // { auto, root, token, panel, publishing, stopped, done, stop() }
const codeMapQueue = new Map(); // repoKey -> the newest push that waits for a map
const newestPush = new Map(); // repoKey -> commit: a retry or an old offer never replaces the map of a newer push

const isAutoCodeMap = (context, root) => !!root && !!context.globalState.get(AUTO_CODEMAP_PREFIX + repoKey(root), false);
const codeMapsDone = (context, root) => context.globalState.get(CODEMAP_DONE_PREFIX + repoKey(root), []);
async function markCodeMapDone(context, root, commit) {
  const done = codeMapsDone(context, root);
  if (!done.includes(commit)) await context.globalState.update(CODEMAP_DONE_PREFIX + repoKey(root), [commit, ...done].slice(0, 50));
}

async function runCodeMapJob(root, auto, task) {
  const source = new vscode.CancellationTokenSource();
  let finish;
  const job = {
    auto, root, token: source.token, panel: null, publishing: false, stopped: false,
    done: new Promise((resolve) => { finish = resolve; }),
    stop() { // an upload is never cut off: the preview closes after it
      job.stopped = true;
      source.cancel();
      if (job.panel && !job.publishing) job.panel.dispose();
    }
  };
  codeMapJob = job;
  try {
    return await task(job);
  } finally {
    source.dispose();
    codeMapJob = null;
    finish();
    nextAutoCodeMap();
  }
}

// { site, az } when both are set up, else null
function codeMapTarget(context) {
  const site = portfolio.siteOrigin(context.globalState.get(PORTFOLIO_SITE_KEY, ''));
  const az = getAzureSettings(context);
  return site && az.accountUrl ? { site, az } : null;
}

// The website project of a repository, asked for when it is not known yet. '' when cancelled.
async function linkedProject(context, site, repo) {
  const entry = portfolioRepo(context, repo);
  if (entry.slug) return entry.slug;
  const slug = await portfolioProgress('reading your portfolio projects', (token) => choosePortfolioProject(context, site, repo, token));
  if (slug && entry.off) await savePortfolioRepo(context, repo, { slug, off: true }); // choosing here must not turn the highlight reminders on
  return slug;
}

// What GitHub says about the repository without signing in: what visitors can see
async function publicRepo(repo, token) {
  try {
    return await profile.api(`/repos/${repo.split('/').map(encodeURIComponent).join('/')}`, token);
  } catch (err) {
    if (err.status === 404) throw new Error(`${repo} is not public on GitHub, so its code map can't be published.`);
    throw err;
  }
}

// { map, warnings, title } for a commit, or null when cancelled.
async function makeCodeMap(root, commit, { repo, site, slug }, token) {
  const config = codemap.readConfig(root);
  const project = await portfolio.readProjectPage(site, slug, token);
  const { sources, skipped } = await codemap.readSources(root, commit, config);
  if (token.isCancellationRequested) return null;
  const { warnings, ...graph } = await codemap.buildGraph(sources, config, repo.split('/')[1]);
  if (token.isCancellationRequested) return null;
  const { version } = await filledVersion(root, commit, await listCommits(root));
  const map = { schema: codemap.SCHEMA, repository: repo, version: version || (await branchTag(root)).replace(/^v/i, ''), commit, generated: new Date().toLocaleDateString('en-CA'), ...graph };
  if (!(await isPushed(root, commit))) warnings.unshift('This commit is not on GitHub yet, so the "View on GitHub" links would not work. Push it before you publish.');
  if (await codemap.hasUncommitted(root)) warnings.push('You have uncommitted changes. They are not on the map, which is made from the last commit.');
  if (skipped.length) warnings.push(`Left out because they are very large: ${skipped.join(', ')}.`);
  if (!(project.highlights || []).length) warnings.push(`${project.title} has no published highlights yet. The website shows its map once it has.`);
  log(`Code map: ${map.files.length} files and ${map.links.length} links for ${slug}.${warnings.length ? ` Notes: ${warnings.join(' ')}` : ''}`);
  return { map, warnings, title: project.title };
}

const codeMapAddress = (az, slug) => `${az.accountUrl.replace(/\/+$/, '')}/${codemap.CONTAINER}/${slug}.json`;

// Shows the preview, and sends the map to Azure when Publish is clicked there.
async function previewCodeMap(context, root, made, az, slug, job) {
  const address = codeMapAddress(az, slug);
  await reviewCodeMap(made, address, job, async () => {
    const sent = await publishCodeMap(az, `${slug}.json`, address, made);
    if (sent) await markCodeMapDone(context, root, made.map.commit);
    return sent;
  });
}

// The command: reads the last commit and shows its map in front.
async function codeMap(context, root, job) {
  const target = await portfolioTarget(context, root);
  if (!target) return;
  const { repo, site, az } = target;
  try {
    const slug = await linkedProject(context, site, repo);
    if (!slug) return;
    const made = await portfolioProgress('making the code map', async (token) => {
      await publicRepo(repo, token);
      return makeCodeMap(root, await headHash(root), { repo, site, slug }, token);
    });
    if (made) await previewCodeMap(context, root, made, az, slug, job);
  } catch (err) {
    if (err.message === 'Cancelled.') return;
    log(`Code map: ${err.message}`);
    vscode.window.showErrorMessage(`DevAssist: ${err.message}`);
  }
}

// After a push: opens a preview beside the editor when the map differs from the published one. `asked`: the person clicked
// a button for it, so the outcome is always shown.
async function autoCodeMap(context, push, job) {
  const { root, commit, branch, asked } = push;
  const id = shortHash(commit);
  const quietly = (task) => vscode.window.withProgress({ location: vscode.ProgressLocation.Window, title: 'DevAssist: making the code map…' }, task);
  const again = () => {
    if (newestPush.get(repoKey(root)) === commit) requestAutoCodeMap(context, { ...push, asked: true });
    else vscode.window.showInformationMessage('DevAssist: a newer commit was pushed since, so this code map is no longer needed.');
  };
  try {
    const repo = await githubRepo(root);
    if (!repo) return log('Auto code map skipped: the origin remote is not a GitHub repository.');
    const main = (await quietly(() => publicRepo(repo, job.token))).default_branch;
    if (branch !== main) return log(`Auto code map skipped: commit ${id} was pushed to ${branch}, not to the default branch ${main}.`);
    const target = codeMapTarget(context);
    if (!target) {
      log('Auto code map skipped: the portfolio website or the storage account is not set.');
      portfolioTarget(context, root); // shows what is missing. Not awaited: a toast only resolves when it is dismissed
      return;
    }
    const { site, az } = target;
    const slug = portfolioRepo(context, repo).slug || (asked ? await linkedProject(context, site, repo) : '');
    if (!slug) {
      log(`Auto code map skipped: no website project was chosen for ${repo}.`);
      if (!asked) {
        vscode.window.showWarningMessage(`DevAssist: no code map was made, because no project on your website is linked to ${repo}.`, 'Choose project')
          .then((pick) => { if (pick) again(); });
      }
      return;
    }
    if (job.stopped) return;
    const { made, same } = await quietly(async () => {
      const result = await makeCodeMap(root, commit, { repo, site, slug }, job.token);
      return { made: result, same: !!result && await isPublishedMap(codeMapAddress(az, slug), result.map, job.token) };
    });
    if (!made || job.stopped) return;
    if (same) {
      log(`Auto code map skipped: the published map of ${slug} already shows what is in commit ${id}.`);
      await markCodeMapDone(context, root, commit);
      if (asked) vscode.window.showInformationMessage(`DevAssist: the published code map of ${made.title} is already up to date.`);
      return;
    }
    await previewCodeMap(context, root, made, az, slug, job);
    await markCodeMapDone(context, root, commit); // closed without publishing counts too
  } catch (err) {
    if (job.stopped || err.message === 'Cancelled.') return;
    log(`Auto code map: ${err.message}`);
    vscode.window.showErrorMessage(`DevAssist: no code map was made for commit ${id} in ${path.basename(root)}. ${err.message}`, 'Try again')
      .then((pick) => { if (pick) again(); });
  }
}

// Whether visitors already see this map. Not being able to tell counts as no: the preview then opens.
async function isPublishedMap(address, map, token) {
  try {
    const r = await profile.get(address, token);
    return r.status === 200 && codemap.sameMap(JSON.parse(r.body), map);
  } catch (err) {
    if (err.message === 'Cancelled.') throw err;
    log(`Code map: the published map could not be compared: ${err.message}`);
    return false;
  }
}

// `push` is { root, commit, branch, asked }.
function requestAutoCodeMap(context, push) {
  const key = repoKey(push.root);
  newestPush.set(key, push.commit);
  codeMapQueue.set(key, () => {
    if (!push.asked && codeMapsDone(context, push.root).includes(push.commit)) return log(`Auto code map skipped: commit ${shortHash(push.commit)} already had its code map.`);
    runCodeMapJob(push.root, true, (job) => autoCodeMap(context, push, job)).catch((err) => log(`Auto code map: ${err.message}`));
  });
  if (!codeMapJob) return nextAutoCodeMap();
  if (codeMapJob.auto && repoKey(codeMapJob.root) === key) return codeMapJob.stop();
  log(`Auto code map for commit ${shortHash(push.commit)} waits until the open code map is closed.`);
}

function nextAutoCodeMap() {
  while (!codeMapJob && codeMapQueue.size) {
    const [key, start] = codeMapQueue.entries().next().value;
    codeMapQueue.delete(key);
    start();
  }
}

// Shows the preview until it is closed or `publish` succeeds. An automatic one opens beside the editor and leaves the
// focus alone: VS Code can't open a tab like this in the background of the same group.
function reviewCodeMap({ map, warnings, title }, address, job, publish) {
  const inUse = vscode.window.tabGroups.activeTabGroup.tabs.length > 0;
  const where = job.auto ? { viewColumn: inUse ? vscode.ViewColumn.Beside : vscode.ViewColumn.Active, preserveFocus: true } : vscode.ViewColumn.Active;
  const panel = vscode.window.createWebviewPanel('devAssist.codeMap', `Code map: ${title}`, where, { enableScripts: true, retainContextWhenHidden: true, localResourceRoots: [] });
  job.panel = panel;
  if (job.auto) {
    log(`Auto code map: the preview of ${title} is open.`);
    vscode.window.showInformationMessage(`DevAssist: a new code map of ${title} is ready. Nothing is sent until you click Publish.`, 'Show').then((pick) => {
      if (!pick) return;
      if (codeMapJob && codeMapJob.panel) codeMapJob.panel.reveal(); // this one, or the one that replaced it
      else vscode.window.showInformationMessage('DevAssist: that preview was closed. Run "DevAssist: Generate Code Map" to make it again.');
    });
  }
  return new Promise((resolve) => {
    let closed = false;
    panel.onDidDispose(() => { closed = true; resolve(); });
    panel.webview.onDidReceiveMessage(async (msg) => {
      if (msg === 'json') return openUntitled(JSON.stringify(map, null, 2) + '\n', 'json');
      if (msg === 'cancel') return panel.dispose();
      if (msg !== 'publish' || job.publishing) return;
      job.publishing = true;
      panel.webview.postMessage({ busy: true });
      const sent = await publish();
      job.publishing = false;
      if (closed) return;
      if (sent || job.stopped) panel.dispose();
      else panel.webview.postMessage({ busy: false });
    });
    panel.webview.html = previewHtml(map, { title, target: address, warnings });
  });
}

// Resolves true when the map was sent. It then checks that visitors can read it: the website only sees "no map" otherwise.
async function publishCodeMap(az, name, address, { map, title }) {
  try {
    await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: 'DevAssist: publishing the code map…' }, () => azure.uploadBlob({
      target: azureTarget(az.accountUrl, az.tenantId), container: codemap.CONTAINER, name, content: JSON.stringify(map), overwrite: true, contentType: 'application/json'
    }));
  } catch (err) {
    log(`Code map: upload failed: ${err.message}`);
    vscode.window.showErrorMessage(err.code === 'ContainerNotFound'
      ? `DevAssist: the storage account has no "${codemap.CONTAINER}" container. Create it in the Azure portal with the anonymous access level "Blob", then click Publish again.`
      : `DevAssist: the code map was not published. ${err.message}`);
    return false;
  }
  log(`Code map: published ${address}.`);
  const status = await profile.get(address).then((r) => r.status, () => 0);
  // Not awaited: a toast only resolves when it is dismissed
  if (status === 200) vscode.window.showInformationMessage(`DevAssist: the code map of ${title} is published.`);
  else vscode.window.showWarningMessage(`DevAssist: the code map was sent, but ${status ? `reading it without signing in answers HTTP ${status}` : 'it could not be checked'}. Set the anonymous access level of the "${codemap.CONTAINER}" container to "Blob" in the Azure portal, or the website can't show it.`);
  return true;
}

// After a release: offers a new code map, unless that was turned off for this repository or a push makes one anyway.
async function remindCodeMap(context, root, repo, tag) {
  if (isAutoCodeMap(context, root)) return;
  const off = context.globalState.get(CODEMAP_OFF_KEY, []);
  if (off.includes(repo.toLowerCase())) return;
  const pick = await vscode.window.showInformationMessage(`DevAssist: ${tag} is out. Make a new code map for your portfolio website?`, 'Generate code map', "Don't ask for this repository");
  if (pick === 'Generate code map') await vscode.commands.executeCommand('devAssist.codeMap');
  else if (pick) await context.globalState.update(CODEMAP_OFF_KEY, [...new Set([...context.globalState.get(CODEMAP_OFF_KEY, []), repo.toLowerCase()])]);
}

// For the command. It takes the place of an automatic preview, but never of one the person opened.
async function oneCodeMapRun(root, task) {
  while (codeMapJob) {
    if (!codeMapJob.auto) return vscode.window.showWarningMessage('DevAssist: a code map is already being made or previewed. Close its preview first.');
    if (root) codeMapQueue.delete(repoKey(root)); // the command maps the last commit
    codeMapJob.stop();
    await codeMapJob.done;
  }
  return runCodeMapJob(root, false, task);
}

// Runs one portfolio job at a time.
async function onePortfolioRun(task) {
  if (portfolioRunning) return vscode.window.showWarningMessage('DevAssist: portfolio highlights are already being drafted.');
  portfolioRunning = true;
  try {
    return await task();
  } finally {
    portfolioRunning = false;
  }
}

// `onNewVersion(version)` is called when the person chose another version than `sidebarVersion`.
async function runPreset(context, presetsDir, preset, selection, sidebarVersion, root, onNewVersion) {
  let wanted = normalizeVersion(sidebarVersion);
  if (wanted === null || (!wanted && root && usesVersion(preset.id))) {
    return vscode.window.showWarningMessage('DevAssist: enter a version such as 1.2.3 or 1.2.3-beta.1 in the sidebar first.');
  }
  const ai = await readyAi(context, preset);
  if (!ai) return;
  const { apiKey, claudePath, model } = ai;
  const presetText = fs.readFileSync(path.join(presetsDir, preset.id), 'utf8');
  if (isPreset(preset.id, CREATE_PROFILE_PRESET) || isPreset(preset.id, UPDATE_PROFILE_PRESET)) {
    return runProfilePreset(context, presetText, preset, ai, root);
  }
  if (isPreset(preset.id, PORTFOLIO_PRESET)) {
    return onePortfolioRun(() => runPortfolioPreset(context, presetText, preset, ai, root));
  }
  const isCreateReadme = isPreset(preset.id, CREATE_README_PRESET);
  const isUpdateReadme = isPreset(preset.id, README_PRESET);
  const attachment = presetAttachment(context, preset); // allowed choices and the default come from the preset's JSON
  const useDiff = attachment === 'diff' || attachment === ATTACH_BOTH;
  const useProject = attachment === 'project' || attachment === ATTACH_BOTH;
  const isRelease = isPreset(preset.id, RELEASE_PRESET);

  let ctx = null;
  if (useDiff) {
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
    // New work must not be written up as a version that is already out: it would replace that version's logs.
    if (selection === UNCOMMITTED && (isRelease || isPreset(preset.id, COMMIT_PRESET))) {
      const released = await taggedVersions(root);
      if (released.has(wanted)) {
        const next = await askNextVersion(root, wanted, released);
        if (!next) return log(`"${preset.title}" was cancelled: ${wanted} is already released and no other version was chosen.`);
        wanted = next;
        if (onNewVersion) await onNewVersion(next);
      }
    }
    const version = wanted || (await versionFor(root, selection, commits));
    ctx = {
      diff,
      version,
      previous: await previousVersion(root, selection, commits, version),
      repo: await githubRepo(root)
    };
    if (isUpdateReadme) {
      const target = resolveReadme(context, root);
      try {
        ctx.readme = fs.readFileSync(target.abs, 'utf8');
      } catch {
        return vscode.window.showWarningMessage(`DevAssist: no README was found at "${target.rel}". Run the CreateReadMe preset first, or change the README location in Settings.`);
      }
    }
  }
  if (useProject) {
    if (!root) return vscode.window.showWarningMessage(`DevAssist: "${preset.title}" attaches the project's git-tracked files, but this folder is not a git repository.`);
    const readmeTarget = resolveReadme(context, root);
    let proj;
    try {
      proj = await collectProject(root, null, readmeTarget.rel);
    } catch (err) {
      return vscode.window.showErrorMessage(`DevAssist: could not read the project files — ${err.message}`);
    }
    if (!proj.count) return vscode.window.showWarningMessage('DevAssist: no readable tracked files were found to send.');
    ctx = ctx || { version: wanted || (await versionFor(root, UNCOMMITTED, [])), repo: await githubRepo(root) };
    ctx.project = proj.text;
    if (isUpdateReadme) {
      try {
        ctx.readme = fs.readFileSync(readmeTarget.abs, 'utf8');
      } catch {
        return vscode.window.showWarningMessage(`DevAssist: no README was found at "${readmeTarget.rel}" to use. Run the CreateReadMe preset first, or change the README location in Settings.`);
      }
    }
  }

  const prompt = buildPrompt(presetText, ctx);
  if (!(await confirmLarge(prompt, model))) return;

  let output;
  try {
    output = await vscode.window.withProgress(
      { location: vscode.ProgressLocation.Notification, title: `DevAssist: running "${preset.title}" on ${model} (${ai.providerLabel})…`, cancellable: true },
      (_p, token) => generate({ provider: ai.provider, baseUrl: ai.baseUrl, apiKey, claudePath, model, prompt, token, temperature: isUpdateReadme ? README_TEMPERATURE : undefined })
    );
  } catch (err) {
    vscode.window.showErrorMessage(`DevAssist: ${err.message}`);
    return;
  }

  if (isCreateReadme) {
    const base = root || workspaceDir();
    return saveCreatedReadme(base ? resolveReadme(context, base).abs : '', output);
  }

  if (isUpdateReadme && ctx && ctx.readme !== undefined) {
    const hints = readmeHints(ctx.readme, ctx.diff || '');
    const staleCount = (hints.match(/^- README line/gm) || []).length;
    log(`UpdateReadMe: prompt ${(Buffer.byteLength(prompt) / 1024).toFixed(0)} KB, ${staleCount} stale-line hint(s). Reply starts: ${JSON.stringify(output.slice(0, 120))}`);
    if (parseReadmeEdits(output).none && staleCount) {
      // The model said NO CHANGES although the diff removes names the README still documents: ask once more.
      log('UpdateReadMe: the model said NO CHANGES but hints exist; asking again with the hints.');
      const retry = prompt + '\n\n## Correction\nYour previous reply was "NO CHANGES", which is wrong: a text search shows the README lines below mention names that the diff removes or renames. Reply now with ===EDIT=== blocks. For a removed setting, command, or file, FIND its line and leave REPLACE empty. Skip a line only if the diff clearly shows it is still accurate.\n\n' + hints;
      try {
        output = await vscode.window.withProgress(
          { location: vscode.ProgressLocation.Notification, title: `DevAssist: checking README hints on ${model}…`, cancellable: true },
          (_p, token) => generate({ provider: ai.provider, baseUrl: ai.baseUrl, apiKey, claudePath, model, prompt: retry, token, temperature: README_TEMPERATURE })
        );
        log(`UpdateReadMe retry reply starts: ${JSON.stringify(output.slice(0, 120))}`);
      } catch (err) {
        log(`UpdateReadMe retry failed: ${err.message}`);
      }
    }
    return updateReadmeFile(resolveReadme(context, root).abs, ctx.readme, output, prompt, ctx.diff || '');
  }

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
  const names = [];
  try {
    fs.mkdirSync(outDir, { recursive: true });
    for (const f of files) {
      const name = versionedName(f.name, ctx && ctx.version); // CHANGELOG-vX-Y-Z.md, RELEASE_NOTES-vX-Y-Z.md
      const p = path.join(outDir, name);
      fs.writeFileSync(p, f.content, 'utf8');
      written.push(p);
      names.push(name);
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
    `DevAssist: saved ${names.join(', ')} to output/${safe ? safe + '/' : ''}`
  );
  await uploadOutputs(context, written);
}

/* ------------------------ Logs for all versions ------------------------ */
const BULK_DIFF_MAX = 2 * 1024 * 1024; // diff characters sent per version
const BULK_MAX_FAILURES = 3; // in a row, e.g. a usage limit: stop instead of failing every version
const BULK_KINDS = { changelog: ['CHANGELOG'], release: ['RELEASE_NOTES'], both: ['CHANGELOG', 'RELEASE_NOTES'] };
const BULK_LABELS = { changelog: 'changelogs', release: 'release logs', both: 'changelogs and release logs' };
const LOCKFILE = /(^|\/)(package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml)$|\.lock$/;

// Commits grouped by version, oldest version first: [{ version, commits: [newest … oldest], indexes }].
async function versionGroups(root, commits) {
  const groups = new Map();
  let unversioned = 0;
  for (let i = 0; i < commits.length; i++) {
    const version = await versionFor(root, commits[i].hash, commits);
    if (!version) { unversioned++; continue; }
    if (!groups.has(version)) groups.set(version, { version, commits: [], indexes: [] });
    groups.get(version).commits.push(commits[i]);
    groups.get(version).indexes.push(i);
  }
  return { groups: [...groups.values()].reverse(), unversioned };
}

// One diff for a version: the net change when its commits are consecutive, else each commit's diff in order.
// Lockfiles are left out.
async function versionDiff(root, group) {
  const n = group.commits.length;
  const consecutive = group.indexes[n - 1] - group.indexes[0] === n - 1;
  let diff = consecutive ? await diffRange(root, group.commits[n - 1].hash, group.commits[0].hash) : null;
  if (diff === null) {
    const parts = [];
    for (const c of group.commits.slice().reverse()) parts.push(await diffFor(root, c.hash));
    diff = parts.filter(Boolean).join('\n');
  }
  diff = diff.split(/^(?=diff --git )/m)
    .filter((s) => { const h = /^diff --git a\/(.+?) b\//.exec(s); return !(h && LOCKFILE.test(h[1])); })
    .join('').trim();
  return diff.length > BULK_DIFF_MAX ? diff.slice(0, BULK_DIFF_MAX) + '\n(The rest of this diff was left out because it is very large.)' : diff;
}

// Regenerates the changelog and/or release notes of every version in the repository's history, using the
// Change&ReleaseLog preset's prompt, provider and model. Writes to <repo>/output/v<version>/ only:
// nothing is committed, tagged or released.
async function generateAllLogs(context, presetsDir, root, kind) {
  const wanted = BULK_KINDS[kind];
  if (!wanted) return;
  if (!root) return vscode.window.showWarningMessage('DevAssist: no git repository was found in this workspace.');
  const preset = listPresets(presetsDir).find((p) => isPreset(p.id, RELEASE_PRESET));
  if (!preset) return vscode.window.showErrorMessage('DevAssist: the Change&ReleaseLog preset is missing.');
  const ai = await readyAi(context, preset);
  if (!ai) return;

  let groups, unversioned;
  try {
    ({ groups, unversioned } = await versionGroups(root, await listCommits(root)));
  } catch (err) {
    return vscode.window.showErrorMessage(`DevAssist: could not read the history — ${err.message}`);
  }
  if (!groups.length) return vscode.window.showWarningMessage('DevAssist: no commit has a version (in its message or package.json).');

  const dirFor = (v) => path.join(root, 'output', 'v' + v.replace(/[^0-9A-Za-z.+_-]/g, '_'));
  // Files saved before v0.8.3 have no version in their name; they count as existing too.
  const has = (v, base) => [versionedName(`${base}.md`, v), `${base}.md`].some((n) => fs.existsSync(path.join(dirFor(v), n)));
  const jobs = groups.map((g, i) => ({ ...g, previous: i ? groups[i - 1].version : '' }));
  let todo = jobs;
  const existing = jobs.filter((j) => wanted.some((b) => has(j.version, b)));
  if (existing.length) {
    const pick = await vscode.window.showWarningMessage(
      `DevAssist: ${existing.length} of ${jobs.length} version(s) already have ${BULK_LABELS[kind]} in output/.`,
      { modal: true, detail: 'Skip existing only writes files that are missing. Overwrite all replaces them.' },
      'Skip existing', 'Overwrite all'
    );
    if (!pick) return;
    if (pick === 'Skip existing') todo = jobs.filter((j) => wanted.some((b) => !has(j.version, b)));
    else existing.length = 0;
  }
  if (!todo.length) return vscode.window.showInformationMessage('DevAssist: every version already has these files.');
  const skipExisting = existing.length > 0;

  const note = unversioned ? ` ${unversioned} commit(s) without a version are left out.` : '';
  const go = await vscode.window.showWarningMessage(
    `DevAssist: generate ${BULK_LABELS[kind]} for ${todo.length} version(s) of ${path.basename(root)}?`,
    { modal: true, detail: `Sends ${todo.length} request(s) to ${ai.model} (${ai.providerLabel}).${note}` },
    'Generate'
  );
  if (go !== 'Generate') return;
  let upload = false;
  if (getAzureSettings(context).send !== 'off') {
    const pick = await vscode.window.showWarningMessage(
      'DevAssist: also upload the generated files to Azure?', { modal: true }, 'Upload', "Don't upload"
    );
    if (!pick) return;
    upload = pick === 'Upload';
  }

  const presetText = fs.readFileSync(path.join(presetsDir, preset.id), 'utf8');
  const repo = await githubRepo(root);
  const written = [];
  const failed = [];
  let cancelled = false;
  let stopped = false;
  await vscode.window.withProgress(
    { location: vscode.ProgressLocation.Notification, title: `DevAssist: generating ${BULK_LABELS[kind]}`, cancellable: true },
    async (progress, token) => {
      let inARow = 0;
      for (let i = 0; i < todo.length; i++) {
        if (token.isCancellationRequested) break;
        const job = todo[i];
        progress.report({ message: `v${job.version} (${i + 1} of ${todo.length})`, increment: i ? 100 / todo.length : 0 });
        try {
          const diff = await versionDiff(root, job);
          if (!diff) throw new Error('no changes to describe');
          const prompt = buildPrompt(presetText, { diff, version: job.version, date: job.commits[0].date, previous: job.previous, repo });
          const output = await generate({ ...ai, prompt, token });
          const files = splitFiles(output);
          fs.mkdirSync(dirFor(job.version), { recursive: true });
          for (const base of wanted) {
            if (skipExisting && has(job.version, base)) continue;
            const file = files.find((f) => f.name.toUpperCase() === `${base}.MD`);
            if (!file) throw new Error(`the model did not return ${base}.md`);
            const p = path.join(dirFor(job.version), versionedName(`${base}.md`, job.version));
            fs.writeFileSync(p, file.content, 'utf8');
            written.push(p);
          }
          inARow = 0;
        } catch (err) {
          if (token.isCancellationRequested) break;
          log(`All versions: v${job.version} failed: ${err.message}`);
          failed.push(`v${job.version} (${err.message})`);
          if (++inARow >= BULK_MAX_FAILURES) { stopped = true; break; }
        }
      }
      cancelled = token.isCancellationRequested;
    }
  );

  const summary = `DevAssist: wrote ${written.length} file(s) to output/.${cancelled ? ' Cancelled.' : ''}`;
  if (failed.length) {
    vscode.window.showWarningMessage(`${summary} ${failed.length} version(s) failed${stopped ? ', so the run was stopped' : ''}: ${failed[failed.length - 1]}. See View > Output > DevAssist.`);
  } else vscode.window.showInformationMessage(summary);
  if (upload && written.length && !cancelled) await uploadOutputs(context, written);
}

/* -------------------------------- Azure -------------------------------- */
// VS Code's built-in Microsoft sign-in. Returns undefined when `options` don't allow prompting and
// there is no session yet.
function azureSession(scope, tenantId, options) {
  const scopes = tenantId ? [scope, `VSCODE_TENANT:${tenantId}`] : [scope];
  return vscode.authentication.getSession('microsoft', scopes, options);
}

function azureTarget(accountUrl, tenantId) {
  return azure.resolveTarget({
    accountUrl,
    getToken: async () => (await azureSession(azure.STORAGE_SCOPE, tenantId, { createIfNone: true })).accessToken
  });
}

// Every storage account the signed-in person can see, across their tenants and subscriptions.
// interactive = the Sign in button: the person can pick the account and is prompted where needed.
// Returns null when not signed in (and not interactive).
async function findStorageAccounts(interactive) {
  const first = await azureSession(azure.ARM_SCOPE, '', interactive ? { createIfNone: true, clearSessionPreference: true } : { createIfNone: false });
  if (!first) return null;
  const accounts = [];
  const problems = [];
  for (const tenantId of await azure.listTenants(first.accessToken)) {
    try {
      const session = await azureSession(azure.ARM_SCOPE, tenantId, { createIfNone: interactive });
      if (!session) continue;
      for (const a of await azure.listStorageAccounts(session.accessToken)) accounts.push({ ...a, tenantId });
    } catch (err) {
      problems.push(err.message);
      log(`Azure: could not read tenant ${tenantId}: ${err.message}`);
    }
  }
  if (!accounts.length && problems.length) throw new Error(problems[0]);
  accounts.sort((a, b) => a.name.localeCompare(b.name));
  return { accounts, user: first.account.label };
}

// Sends the generated CHANGELOG-vX-Y-Z.md and/or RELEASE_NOTES-vX-Y-Z.md to the Azure container chosen in
// Settings. Blobs keep the exact file names. A failed upload shows a warning and is retried once.
async function uploadOutputs(context, filePaths) {
  const az = getAzureSettings(context);
  if (az.send === 'off') return;
  const wantChangelog = az.send === 'changelog' || az.send === 'both';
  const wantRelease = az.send === 'release' || az.send === 'both';
  const files = filePaths.filter((p) => {
    const n = path.basename(p);
    return (wantChangelog && /^CHANGELOG(?:-|\.)/i.test(n)) || (wantRelease && /^RELEASE_NOTES(?:-|\.)/i.test(n));
  });
  if (!files.length) return;

  let target;
  try {
    target = azureTarget(az.accountUrl, az.tenantId);
    if (!azure.validContainerName(az.container)) throw new Error('Choose an Azure container in Settings.');
  } catch (err) {
    log(`Azure upload skipped: ${err.message}`);
    const pick = await vscode.window.showWarningMessage(`DevAssist: not sent to Azure — ${err.message}`, 'Open Settings');
    if (pick) vscode.commands.executeCommand('devAssist.openSettings', 'azure');
    return;
  }

  const sent = [];
  const existing = [];
  const failed = [];
  await vscode.window.withProgress(
    { location: vscode.ProgressLocation.Notification, title: `DevAssist: sending ${files.length} file(s) to Azure container "${az.container}"…` },
    async () => {
      for (const p of files) {
        const name = path.basename(p);
        for (let attempt = 1; attempt <= 2; attempt++) {
          try {
            const content = fs.readFileSync(p, 'utf8');
            const result = await azure.uploadBlob({ target, container: az.container, name, content, overwrite: az.overwrite });
            (result === 'exists' ? existing : sent).push(name);
            log(`Azure: ${name} -> ${az.container}: ${result}.`);
            break;
          } catch (err) {
            log(`Azure: ${name} failed (attempt ${attempt} of 2): ${err.message}`);
            if (attempt === 1) vscode.window.showWarningMessage(`DevAssist: sending ${name} to Azure failed (${err.message}). Retrying once…`);
            else failed.push(`${name} (${err.message})`);
          }
        }
      }
    }
  );
  if (sent.length) vscode.window.showInformationMessage(`DevAssist: sent ${sent.join(', ')} to Azure container "${az.container}".`);
  if (existing.length) {
    vscode.window.showWarningMessage(`DevAssist: not sent, already in the container and overwrite is off: ${existing.join(', ')}.`);
  }
  if (failed.length) vscode.window.showWarningMessage(`DevAssist: could not send to Azure after retrying: ${failed.join('; ')}`);
}

/* ----------------------------- Resend logs ----------------------------- */
// Sends saved logs again: release logs to GitHub releases, changelogs to Azure. Automatic uploads and releases
// don't use this code.
const RESEND_CONTAINER_PREFIX = 'devAssist.resendContainer:'; // + repoKey: { accountUrl, container } for this repository's changelogs
const LOG_KINDS = [
  { file: 'CHANGELOG.md', label: 'Changelog', to: 'Azure' },
  { file: 'RELEASE_NOTES.md', label: 'Release log', to: 'GitHub' }
];

// Generate all and Resend logs use the same files, so only one of them runs at a time.
let logsJob = '';
async function oneLogsJob(name, task) {
  if (logsJob) return vscode.window.showWarningMessage(`DevAssist: ${logsJob} is still running.`);
  logsJob = name;
  try {
    return await task();
  } finally {
    logsJob = '';
  }
}

// The logs in <root>/output/vX.Y.Z/, newest version first: [{ version, label, to, path, name }]. `name` always holds the
// version; files saved before v0.8.3 don't, and are only used when there is no newer one.
function savedLogs(root) {
  const dir = path.join(root, 'output');
  let folders;
  try {
    folders = fs.readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory() && /^v/.test(d.name) && normalizeVersion(d.name));
  } catch {
    return []; // no output folder yet
  }
  const logs = [];
  for (const version of folders.map((d) => d.name.slice(1)).sort((a, b) => compareVersions(b, a))) {
    for (const { file, label, to } of LOG_KINDS) {
      const name = versionedName(file, version);
      const found = [name, file].map((n) => path.join(dir, `v${version}`, n)).find((p) => fs.existsSync(p));
      if (found) logs.push({ version, label, to, path: found, name });
    }
  }
  return logs;
}

// Resolves the ticked logs, or [] when closed.
function pickLogs(root, logs) {
  const open = { iconPath: new vscode.ThemeIcon('go-to-file'), tooltip: 'Open this file' };
  const items = [];
  logs.forEach((entry, i) => {
    if (!i || logs[i - 1].version !== entry.version) items.push({ label: `v${entry.version}`, kind: vscode.QuickPickItemKind.Separator });
    items.push({ label: `v${entry.version} ${entry.label}`, description: `→ ${entry.to}`, buttons: [open], entry });
  });
  return new Promise((resolve) => {
    const qp = vscode.window.createQuickPick();
    qp.title = `DevAssist: resend logs of ${path.basename(root)}`;
    qp.placeholder = 'Tick the logs to resend, or type to filter, e.g. 1.7 or changelog';
    qp.canSelectMany = true;
    qp.ignoreFocusOut = true; // stays open while a log is read
    qp.items = items;
    qp.onDidTriggerItemButton(async ({ item }) => {
      try {
        await vscode.window.showTextDocument(vscode.Uri.file(item.entry.path), { preview: true, preserveFocus: true });
      } catch (err) {
        vscode.window.showErrorMessage(`DevAssist: could not open ${path.basename(item.entry.path)}: ${err.message}`);
      }
    });
    qp.onDidAccept(() => {
      resolve(qp.selectedItems.map((i) => i.entry));
      qp.hide();
    });
    qp.onDidHide(() => {
      resolve([]); // does nothing after an accept
      qp.dispose();
    });
    qp.show();
  });
}

const samePath = (a, b) => path.relative(a, b) === ''; // ignores case on Windows

// Files are read from disk, so unsaved edits must be saved first. `what`: 'resending' or 'commenting'. False = stop.
async function filesSaved(paths, what) {
  const unsaved = vscode.workspace.textDocuments.filter((d) => d.isDirty && d.uri.scheme === 'file' && paths.some((p) => samePath(p, d.uri.fsPath)));
  if (!unsaved.length) return true;
  const names = unsaved.map((d) => path.basename(d.uri.fsPath)).join(', ');
  const pick = await vscode.window.showWarningMessage(`DevAssist: save your changes before ${what}?`, { modal: true, detail: `Unsaved: ${names}` }, 'Save and continue');
  if (!pick) return false;
  for (const d of unsaved) {
    if (await d.save()) continue;
    vscode.window.showErrorMessage(`DevAssist: ${path.basename(d.uri.fsPath)} could not be saved, so ${what} was cancelled.`);
    return false;
  }
  return true;
}

// Asks for one of the account's containers, `first` at the top. '' when closed; throws when they can't be listed.
async function pickContainer(target, root, first) {
  const names = await vscode.window.withProgress(
    { location: vscode.ProgressLocation.Notification, title: 'DevAssist: loading Azure containers…' }, () => azure.listContainers(target)
  );
  if (!names.length) throw new Error('The storage account has no containers. Create one in Settings.');
  const sorted = names.includes(first) ? [first, ...names.filter((n) => n !== first)] : names;
  const pick = await vscode.window.showQuickPick(sorted, {
    title: `DevAssist: Azure container for the changelogs of ${path.basename(root)}`,
    placeHolder: 'Remembered for this repository. Automatic uploads keep using the container in Settings.',
    ignoreFocusOut: true
  });
  return pick || '';
}

async function resendLogs(context, root) {
  if (!root) return vscode.window.showWarningMessage('DevAssist: no git repository was found in this workspace.');
  const saved = savedLogs(root);
  if (!saved.length) return vscode.window.showInformationMessage(`DevAssist: ${path.basename(root)} has no saved logs in output/. Run Change&ReleaseLog first.`);
  let logs = await pickLogs(root, saved);
  if (!logs.length || !(await filesSaved(logs.map((l) => l.path), 'resending'))) return;

  // Something is missing for one destination: offers the other one, if it has logs too. False = stop.
  const without = async (to, reason, fix) => {
    const rest = logs.filter((l) => l.to !== to);
    const onlyRest = to === 'Azure' ? 'Send release logs only' : 'Send changelogs only';
    log(`Resend: ${to} can't be used: ${reason}`);
    const pick = await vscode.window.showWarningMessage(
      `DevAssist: the ${to === 'Azure' ? 'changelogs' : 'release logs'} can't be sent to ${to}.`,
      { modal: true, detail: reason }, ...(fix ? [fix] : []), ...(rest.length ? [onlyRest] : [])
    );
    if (pick && pick === fix) vscode.commands.executeCommand('devAssist.openSettings', 'azure');
    if (pick !== onlyRest) return false;
    logs = rest;
    return true;
  };
  const goesTo = (to) => logs.some((l) => l.to === to);

  let repo = '';
  if (goesTo('GitHub')) {
    repo = await githubRepo(root);
    if (!repo && !(await without('GitHub', 'The origin remote is not a GitHub repository.'))) return;
  }
  const az = getAzureSettings(context);
  const containerKey = RESEND_CONTAINER_PREFIX + repoKey(root);
  let target;
  let container = '';
  if (goesTo('Azure')) {
    try {
      target = azureTarget(az.accountUrl, az.tenantId);
      const known = context.globalState.get(containerKey);
      container = known && known.accountUrl === az.accountUrl ? known.container : await pickContainer(target, root, az.container);
      if (!container) return;
    } catch (err) {
      if (!(await without('Azure', err.message, 'Open Settings'))) return;
    }
  }

  for (;;) {
    const versions = (to) => logs.filter((l) => l.to === to).map((l) => `v${l.version}`).join(', ');
    const detail = [`Repository: ${root}`];
    if (goesTo('GitHub')) detail.push(`GitHub releases (${repo})\nRelease logs: ${versions('GitHub')}`);
    if (goesTo('Azure')) detail.push(`Azure container "${container}" (${new URL(az.accountUrl).hostname})\nChangelogs: ${versions('Azure')}`);
    detail.push('Existing release notes and files with the same name are replaced.');
    const pick = await vscode.window.showWarningMessage(
      `DevAssist: resend ${logs.length} log(s) of ${path.basename(root)}?`,
      { modal: true, detail: detail.join('\n\n') }, 'Resend', ...(goesTo('Azure') ? ['Change container'] : [])
    );
    if (!pick) return;
    if (pick === 'Resend') break;
    try {
      container = (await pickContainer(target, root, container)) || container;
    } catch (err) {
      await vscode.window.showErrorMessage('DevAssist: the containers could not be loaded.', { modal: true, detail: err.message });
    }
  }
  if (goesTo('Azure')) await context.globalState.update(containerKey, { accountUrl: az.accountUrl, container });
  await sendLogs(context, { root, repo, target, container }, logs);
}

// GitHub: returns a function that sends one release log and resolves 'updated' or 'created', or { skipped: reason }.
async function githubSender(context, { root, repo }) {
  const token = (await vscode.authentication.getSession('github', ['repo'], { createIfNone: true })).accessToken;
  const tags = await tryTwice('reading the tags', () => remoteTags(root, 'origin'));
  let releases = await tryTwice('reading the releases', () => listReleases({ token, repo }));
  return async ({ version }, body) => {
    const names = [`v${version}`, version];
    if (!releases) releases = await listReleases({ token, repo });
    const mine = releases.filter((r) => names.includes(r.tag));
    const published = mine.find((r) => !r.draft);
    const tag = names.find((t) => tags.has(t));
    if (!tag) return { skipped: 'no tag on GitHub' }; // GitHub would create the tag on the newest commit
    if (!published && mine.length) return { skipped: 'only a draft release on GitHub' };
    if (published) {
      await updateReleaseNotes({ token, repo, id: published.id, body });
      return 'updated';
    }
    let name = tag;
    if (getAutomation(context).releaseTitle === 'commit') {
      try {
        name = (await git(root, ['log', '-1', '--no-color', '--format=%s', tags.get(tag)])).trim() || tag;
      } catch { /* the tagged commit was never fetched: use the tag */ }
    }
    const others = releases.filter((r) => !r.draft).map((r) => normalizeVersion(r.tag)).filter(Boolean);
    const latest = others.every((v) => compareVersions(version, v) > 0);
    releases = null; // read again afterwards: also when this fails, because GitHub may have created it all the same
    await createRelease({ token, repo, tag, name, body, latest });
    return 'created';
  };
}

// Azure: the same for one changelog, resolving 'added' or 'replaced'.
async function azureSender(context, { target, container }) {
  await target.getToken(); // signs in before the first file
  return async ({ name }, content) => {
    const blob = { target, container, name, content };
    if ((await azure.uploadBlob({ ...blob, overwrite: false })) === 'uploaded') return 'added';
    await azure.uploadBlob({ ...blob, overwrite: true });
    return 'replaced';
  };
}

// Runs `task`, and once more if it fails. No second try when access is refused or the repository or container is
// not found, as `err.statusCode` tells.
const NO_ACCESS = [401, 403, 404];
async function tryTwice(what, task) {
  try {
    return await task();
  } catch (err) {
    log(`Resend: ${what} failed: ${err.message}`);
    if (NO_ACCESS.includes(err.statusCode)) throw err;
    log(`Resend: trying ${what} again.`);
    return task();
  }
}

const sendProblem = (to, err) => (to === 'GitHub' && err.statusCode === 404
  ? 'GitHub did not find the repository or release, or your account cannot change it' : err.message);

// Sends the logs, oldest version first so that the newest release ends up as "Latest", then shows one summary.
async function sendLogs(context, where, logs) {
  const done = []; // { entry, result }
  const skipped = []; // { entry, reason }
  const failed = []; // { entry, reason }
  const title = (entry) => `v${entry.version} ${entry.label.toLowerCase()}`;
  let cancelled = false;
  await vscode.window.withProgress(
    { location: vscode.ProgressLocation.Notification, title: 'DevAssist: resending logs', cancellable: true },
    async (progress, token) => {
      for (const [to, connect] of [['GitHub', githubSender], ['Azure', azureSender]]) {
        const jobs = logs.filter((l) => l.to === to).sort((a, b) => compareVersions(a.version, b.version));
        if (!jobs.length || token.isCancellationRequested) continue;
        progress.report({ message: `connecting to ${to}…` });
        let send;
        let stop = ''; // why nothing more is sent to this destination
        try {
          send = await connect(context, where);
        } catch (err) {
          stop = sendProblem(to, err);
          log(`Resend: could not connect to ${to}: ${stop}`);
        }
        for (const entry of jobs) {
          if (token.isCancellationRequested) break;
          if (stop) {
            failed.push({ entry, reason: stop });
            continue;
          }
          progress.report({ message: `${title(entry)} → ${to}`, increment: 100 / logs.length });
          try {
            const content = fs.readFileSync(entry.path, 'utf8');
            const result = content.trim() ? await tryTwice(title(entry), () => send(entry, content)) : { skipped: 'the file is empty' };
            if (result.skipped) skipped.push({ entry, reason: result.skipped });
            else done.push({ entry, result });
            log(`Resend: ${title(entry)} → ${to}: ${result.skipped ? `skipped, ${result.skipped}` : result}.`);
          } catch (err) {
            failed.push({ entry, reason: sendProblem(to, err) });
            log(`Resend: ${title(entry)} was not sent: ${err.message}`);
            if (NO_ACCESS.includes(err.statusCode)) {
              stop = sendProblem(to, err);
              log(`Resend: nothing more is sent to ${to}.`);
            }
          }
        }
      }
      cancelled = token.isCancellationRequested;
    }
  );

  const parts = [`resent ${done.length} of ${logs.length} log(s).`];
  for (const to of ['GitHub', 'Azure']) {
    const counts = ['updated', 'created', 'replaced', 'added']
      .map((r) => [done.filter((d) => d.entry.to === to && d.result === r).length, r]).filter(([n]) => n).map(([n, r]) => `${n} ${r}`);
    if (counts.length) parts.push(`${to}: ${counts.join(', ')}.`);
  }
  const some = (list) => list.slice(0, 3).map((x) => `${title(x.entry)} (${x.reason.replace(/\.$/, '')})`).join(', ') + (list.length > 3 ? ` and ${list.length - 3} more` : '');
  if (skipped.length) parts.push(`Skipped: ${some(skipped)}.`);
  if (failed.length) parts.push(`Failed: ${some(failed)}.`);
  const left = logs.length - done.length - skipped.length - failed.length;
  if (cancelled) parts.push(left ? `Cancelled, ${left} not sent.` : 'Cancelled.');
  log(`Resend: ${parts.join(' ')}`);
  // Not awaited: the message stays until it is closed, which would block the next run.
  showResendResult(context, where, `DevAssist: ${parts.join(' ')}`, {
    failed: failed.map((f) => f.entry), warn: !!(failed.length || skipped.length), released: done.some((d) => d.entry.to === 'GitHub')
  }).catch((err) => log(`Resend: ${err.message}`));
}

async function showResendResult(context, where, text, { failed, warn, released }) {
  const show = warn ? vscode.window.showWarningMessage : vscode.window.showInformationMessage;
  const buttons = [...(failed.length ? ['Retry failed'] : []), ...(released ? ['Open releases'] : []), 'Details'];
  for (;;) {
    const pick = await show(text, ...buttons);
    if (pick === 'Retry failed') {
      await oneLogsJob('Resend logs', async () => { if (await filesSaved(failed.map((l) => l.path), 'resending')) await sendLogs(context, where, failed); });
      return;
    }
    if (pick === 'Open releases') vscode.env.openExternal(vscode.Uri.parse(`https://github.com/${where.repo}/releases`));
    else if (pick === 'Details') channel.show();
    if (!pick || !failed.length) return; // with failures the message comes back, so that they can still be retried
  }
}

/* ----------------- Autotag / auto release / auto code map -------------- */
// Watches the repo's refs. When the latest commit is pushed from this computer, tags it vX.Y.Z, pushes the
// tag, then (optional) publishes a GitHub release from output/vX.Y.Z/RELEASE_NOTES-vX-Y-Z.md. After that comes the
// code map, for repositories where that is on. It works without autotag too.
// A commit pushed before watching began is never tagged by itself: the user is offered a Tag button.
// The branch on origin that a commit was pushed to, or '' for another remote. It can differ from the local branch's name.
const pushedBranch = (st) => (st.ref.startsWith('refs/remotes/origin/') ? st.ref.slice('refs/remotes/origin/'.length) : '');

class AutoRelease {
  constructor(context) {
    this.context = context;
    this.watcher = undefined;
    this.timer = undefined;
    this.busy = false;
    this.handled = new Set(); // commit hashes already processed by autotag this session
    this.mapped = new Set(); // the same for the code map
    this.since = 0; // when watching this.root began, in seconds: older pushes are not new
    this.starting = false; // true until the first check after start()
    this.again = false; // a check was asked for while another was running
    this.onOverrideCleared = () => {};
  }

  async start() {
    this.stop();
    const auto = getAutomation(this.context);
    const root = await activeRepo(this.context);
    if (!root) {
      log('The workspace has no git repository, so no pushes are being watched.');
      return;
    }
    const map = isAutoCodeMap(this.context, root);
    if (!auto.autoTag && !map) {
      this.root = undefined;
      log(`Automation is off (neither Autotag nor Auto code map is ticked for ${root}), so nothing is being watched.`);
      return;
    }
    this.stop(); // another start may have finished meanwhile
    this.root = root;
    this.since = Math.floor(Date.now() / 1000);
    this.starting = true;
    log(`Watching ${root} — autotag: ${auto.autoTag ? 'on' : 'off'}, auto releaselog: ${auto.autoRelease ? 'on' : 'off'} (title: ${auto.releaseTitle}), auto code map: ${map ? 'on' : 'off'}.`);
    // Pushing updates refs/remotes/<remote>/<branch>; committing updates HEAD's branch ref.
    const pattern = new vscode.RelativePattern(root, '.git/{HEAD,packed-refs,refs/heads/**,refs/remotes/**}');
    this.watcher = vscode.workspace.createFileSystemWatcher(pattern);
    const schedule = () => this.schedule();
    this.watcher.onDidChange(schedule);
    this.watcher.onDidCreate(schedule);
    this.watcher.onDidDelete(schedule);
    schedule();
  }

  schedule() {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.check(), 1500);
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
      this.again = true;
      log('Check postponed: a previous check is still running.');
      return;
    }
    if (!this.root) return;
    const auto = getAutomation(this.context);
    const map = isAutoCodeMap(this.context, this.root);
    if (!auto.autoTag && !map) return;
    this.busy = true;
    try {
      const { root, since, starting } = this;
      this.starting = false;
      const st = await pushState(root);
      if (!st) {
        log('Check skipped: could not read push state (detached HEAD, no commits, or no remote branch known).');
        return;
      }
      if (!st.pushed) {
        log(`Check skipped: HEAD ${shortHash(st.hash)} on ${st.branch} has not been pushed to ${st.remote} yet.`);
        return;
      }
      const toTag = auto.autoTag && !this.handled.has(st.hash);
      const toMap = map && !this.mapped.has(st.hash);
      if (!toTag && !toMap) {
        log(`Check skipped: commit ${shortHash(st.hash)} was already processed in this session.`);
        return;
      }
      // Only a push made from this computer while DevAssist is watching is tagged without asking.
      const pushed = await pushedAt(root, st.ref, st.hash);
      const isNew = !!pushed && pushed >= since;
      if (!isNew && pushed !== null && !(pushed && starting)) {
        log(`Check skipped: commit ${shortHash(st.hash)} on ${st.remote}/${st.branch} is not a new push from this computer (pulled, or pushed earlier).`);
        return;
      }
      if (toTag) this.handled.add(st.hash);
      if (toMap) this.mapped.add(st.hash);
      let offered = null;
      try {
        if (toTag && isNew) {
          log(`Checking pushed commit ${shortHash(st.hash)} on ${st.remote}/${st.branch}.`);
          await this.tagCommit(root, st, await this.plan(root, st.hash), { release: auto.autoRelease });
        } else if (toTag) offered = await this.offer(root, st);
      } catch (err) { // must not stop the code map
        log(`Unexpected error: ${err && err.stack ? err.stack : err}`);
      }
      if (!toMap) return;
      // After the tag, so that the map shows its version
      if (isNew) this.mapPush(root, st, false);
      else (offered ? offered.answered : Promise.resolve()).then(() => this.offerMap(root, st)).catch((err) => log(`No code map offered: ${err.message}`));
    } catch (err) {
      log(`Unexpected error: ${err && err.stack ? err.stack : err}`);
    } finally {
      this.busy = false;
      if (this.again) {
        this.again = false;
        this.schedule();
      }
    }
  }

  // The version a commit would get: the one typed in the sidebar, then the commit message, then package.json.
  // `conflict` is set when the first two name different versions.
  async plan(root, hash) {
    const commits = await listCommits(root);
    const subject = (commits.find((c) => c.hash === hash) || {}).subject || '';
    const saved = getVersionOverride(this.context, root);
    const override = normalizeVersion(saved);
    if (override === null) log(`Ignoring the version "${saved}" typed in the sidebar: it is not a valid version.`);
    const named = versionFromText(subject);
    return {
      subject, saved, override, named,
      version: override || (await versionFor(root, hash, commits)),
      conflict: !!override && !!named && override !== named
    };
  }

  mapPush(root, st, asked) {
    const branch = pushedBranch(st);
    if (!branch) return log(`Auto code map skipped: ${st.branch} is pushed to ${st.remote}, not to origin.`);
    requestAutoCodeMap(this.context, { root, commit: st.hash, branch, asked });
  }

  // Offers a code map for a commit that was pushed while DevAssist was not watching.
  async offerMap(root, st) {
    const id = shortHash(st.hash);
    const newer = () => newestPush.has(repoKey(root)) && newestPush.get(repoKey(root)) !== st.hash;
    if (!isAutoCodeMap(this.context, root) || newer()) return;
    if (codeMapsDone(this.context, root).includes(st.hash)) return log(`No code map offered: commit ${id} already had its code map, or the offer was closed.`);
    const repo = await githubRepo(root);
    const branch = pushedBranch(st);
    if (!repo || !branch) return log('No code map offered: the commit was not pushed to a GitHub origin remote.');
    const main = (await publicRepo(repo)).default_branch;
    if (branch !== main) return log(`No code map offered: commit ${id} is on ${branch}, not on the default branch ${main}.`);
    log(`Offering a code map for commit ${id}, which was pushed without one.`);
    const pick = await vscode.window.showInformationMessage(`DevAssist: ${path.basename(root)}: commit ${id} was pushed while DevAssist was not watching. Make a new code map?`, 'Generate code map');
    if (!pick) {
      await markCodeMapDone(this.context, root, st.hash);
      return log(`The offer of a code map for commit ${id} was closed and will not be shown again.`);
    }
    if (newer()) return log(`No code map made for commit ${id}: a newer one was pushed since.`);
    this.mapPush(root, st, true);
  }

  // Offers to tag a commit that was pushed while DevAssist was not watching. Changes nothing by itself.
  // Resolves { answered } when an offer was made: a promise for when it is closed, or its tag is done.
  async offer(root, st) {
    const id = shortHash(st.hash);
    if (getDismissed(this.context, root).includes(st.hash)) {
      log(`No tag offered: the offer for commit ${id} was closed before.`);
      return;
    }
    let mine = await versionTags(root, st.hash);
    let remote;
    if (!mine.length) {
      try {
        remote = await remoteTags(root, st.remote);
      } catch (err) {
        log(`No tag offered for commit ${id}: could not read the tags on ${st.remote} (${err.message}).`);
        return;
      }
      mine = await versionTags(root, st.hash, remote);
    }
    if (mine.length) {
      log(`Nothing to tag: commit ${id} already has ${mine.join(', ')}.`);
      return;
    }
    const plan = await this.plan(root, st.hash);
    const versions = plan.conflict ? [plan.override, plan.named] : plan.version ? [plan.version] : [];
    const free = [];
    for (const v of versions) if (!remote.has(`v${v}`) && !(await tagTarget(root, `v${v}`))) free.push(v);
    if (versions.length && !free.length) {
      log(`No tag offered for commit ${id}: ${versions.map((v) => `v${v}`).join(' and ')} already on another commit.`);
      return;
    }
    const buttons = ['Tag'];
    if (getAutomation(this.context).autoRelease && free.some((v) => this.notesFile(root, v))) buttons.push('Tag and release');
    const what = plan.conflict ? `Tag it v${plan.override} or v${plan.named}?` : plan.version ? `Tag it v${plan.version}?` : 'No version was found for it. Tag it?';
    log(`Offering to tag commit ${id}, which was pushed without a version tag.`);
    // Not awaited: the toast only resolves when it is dismissed, which would leave the check "running".
    const answered = vscode.window.showInformationMessage(`DevAssist: ${path.basename(root)}: commit ${id} "${plan.subject}" was pushed without a version tag. ${what}`, ...buttons)
      .then(async (pick) => {
        if (pick) return this.tagCommit(root, st, plan, { release: pick === 'Tag and release', asked: true });
        await dismissOffer(this.context, root, st.hash);
        log(`The offer to tag commit ${id} was closed and will not be shown again.`);
      })
      .then(undefined, (err) => {
        log(`Tagging commit ${id} failed: ${err.message}`);
        vscode.window.showErrorMessage(`DevAssist: commit ${id} was not tagged. ${err.message}`);
      });
    return { answered };
  }

  // Tags a pushed commit and pushes the tag, then publishes a release if `release` is set.
  // `asked`: the user clicked Tag, so every reason for not tagging is shown.
  async tagCommit(root, st, plan, { release, asked }) {
    const id = shortHash(st.hash);
    const remote = await remoteTags(root, st.remote);
    const mine = await versionTags(root, st.hash, remote);
    let version = plan.version;
    if (mine.length && !mine.includes(`v${version}`)) {
      log(`Tagging skipped: commit ${id} already has ${mine.join(', ')}${version ? `, so it does not get v${version}` : ''}.`);
      if (version && !mine.includes(version)) {
        vscode.window.showWarningMessage(`DevAssist: commit ${id} in ${path.basename(root)} already has the version tag ${mine.join(', ')}, so it was not tagged v${version}.`);
      }
      return;
    }
    if (plan.conflict && !mine.length) {
      const useOverride = `v${plan.override} (typed in the sidebar)`;
      const useNamed = `v${plan.named} (commit message)`;
      const pick = await vscode.window.showWarningMessage(
        `DevAssist: which version should commit ${id} in ${path.basename(root)} get?`,
        { modal: true, detail: `The version typed in the sidebar is ${plan.override}, but the commit message is "${plan.subject}". Cancel to leave the commit untagged.` },
        useOverride, useNamed
      );
      if (!pick) {
        log(`Tagging skipped: no choice was made between the typed version ${plan.override} and ${plan.named} in the commit message.`);
        return;
      }
      version = pick === useOverride ? plan.override : plan.named;
    }
    if (!version) {
      log('No vX.Y.Z in the commit message and no "version" in package.json; asking for a version.');
      version = await promptForVersion(`No version was found for commit ${id}.`);
      if (!version) {
        log('No version was entered, so tagging and the release are skipped.');
        return;
      }
    }
    const tag = `v${version}`;
    const existing = await tagTarget(root, tag);
    if (existing && existing !== st.hash) {
      log(`Tagging skipped: tag ${tag} already exists locally on a different commit (${shortHash(existing)}).`);
      // Otherwise only worth a toast when this commit's own message names a version (e.g. a forgotten bump).
      if (asked || plan.named) vscode.window.showWarningMessage(`DevAssist: tag ${tag} already exists on another commit, so commit ${id} was not tagged.`);
      return;
    }
    if (remote.has(tag)) {
      log(`Tagging skipped: tag ${tag} is already on ${st.remote}, so no release is published for it.`);
      if (asked) vscode.window.showWarningMessage(`DevAssist: tag ${tag} is already on ${st.remote}, so commit ${id} was not tagged.`);
      return;
    }
    try {
      await createAndPushTag(root, st.remote, tag, st.hash, !!existing);
    } catch (err) {
      log(`Failed to create or push tag ${tag}: ${err.message}`);
      vscode.window.showErrorMessage(`DevAssist: could not create or push tag ${tag} — ${err.message}`);
      return;
    }
    log(`Tagged ${id} as ${tag} and pushed it to ${st.remote}.`);
    vscode.window.showInformationMessage(`DevAssist: tagged commit ${id} in ${path.basename(root)} as ${tag} and pushed it to ${st.remote}.`);
    // A typed version is for one tag. One typed since then is meant for the next.
    if (plan.saved && getVersionOverride(this.context, root) === plan.saved) {
      await setVersionOverride(this.context, root, '');
      log(`Cleared the typed version ${plan.saved} for ${root}.`);
      this.onOverrideCleared(root);
    }
    if (release) await this.release(root, tag, version, plan.subject);
    else log('Release step skipped: not turned on or not chosen.');
  }

  // The saved release notes for a version, or '' when there are none.
  notesFile(root, version) {
    return [versionedName('RELEASE_NOTES.md', version), 'RELEASE_NOTES.md'] // the second: saved before v0.8.3
      .map((name) => path.join(root, 'output', `v${version}`, name))
      .find((file) => fs.existsSync(file)) || '';
  }

  async release(root, tag, version, subject) {
    const notesPath = this.notesFile(root, version);
    if (!notesPath) {
      const wanted = `output/${tag}/${versionedName('RELEASE_NOTES.md', version)}`;
      log(`Release skipped: ${wanted} was not found in ${root}. Run Change&ReleaseLog for this commit first.`);
      vscode.window.showWarningMessage(`DevAssist: no GitHub release created — ${wanted} was not found. Run Change&ReleaseLog for this commit first.`);
      return;
    }
    const body = fs.readFileSync(notesPath, 'utf8');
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
      // Not awaited: a toast with a button only resolves when dismissed, which would leave the check "running".
      vscode.window.showInformationMessage(`DevAssist: published GitHub release ${tag}.`, 'Open').then((pick) => {
        if (pick && url) vscode.env.openExternal(vscode.Uri.parse(url));
      });
      remindPortfolio(this.context, repo, tag).catch((err) => log(`Portfolio reminder: ${err.message}`)); // not awaited either
      remindCodeMap(this.context, root, repo, tag).catch((err) => log(`Code map reminder: ${err.message}`));
    } catch (err) {
      log(`Failed to create GitHub release ${tag}: ${err.message}`);
      vscode.window.showErrorMessage(`DevAssist: could not create GitHub release ${tag} — ${err.message}`);
    }
  }
}

/* ---------------------------- Comment files ---------------------------- */
// Lets the model comment files with the whole project as context. comments.js places the comments and checks that the
// code stays the same; this part is the picking, running and reviewing.
const COMMENTS_KEY = 'devAssist.comments'; // { provider, model, limitMb }, model '' = the provider's default ('sonnet' for Claude Code)
const COMMENTS_LIMIT_MB = 2; // fits Sonnet's 1M tokens with room to spare
const COMMENTS_TIMEOUT = 30 * 60 * 1000;
const COMMENTS_MAX_FAILURES = 3; // requests in a row
const BEFORE_SCHEME = 'devassist-before'; // the files as they were before a run, for the diff view

function getCommentSettings(context) {
  const saved = context.globalState.get(COMMENTS_KEY, {}) || {};
  const provider = PROVIDERS.some((p) => p.id === saved.provider) ? saved.provider : 'claude-code';
  const limit = Number(saved.limitMb);
  return { provider, model: String(saved.model || ''), limitMb: limit >= 0.1 && limit <= 20 ? limit : COMMENTS_LIMIT_MB };
}

let commentsRunning = false;
async function oneCommentRun(task) {
  if (commentsRunning) return vscode.window.showWarningMessage('DevAssist: files are already being commented.');
  commentsRunning = true;
  try {
    return await task();
  } catch (err) {
    log(`Comment files: ${err.message}`);
    vscode.window.showErrorMessage(`DevAssist: files could not be commented. ${err.message}`);
  } finally {
    commentsRunning = false;
  }
}

const COMMENT_GROUPS = [['none', 'Not commented'], ['changed', 'Changed since commented'], ['done', 'Commented']];

// Resolves the paths of the ticked files, or [] when closed.
function pickCommentFiles(root, files, redo) {
  const open = { iconPath: new vscode.ThemeIcon('go-to-file'), tooltip: 'Open this file' };
  const mark = { iconPath: new vscode.ThemeIcon('check'), tooltip: 'Mark as done: this file is already commented well' };
  const build = () => COMMENT_GROUPS.flatMap(([status, label]) => {
    const group = files.filter((f) => f.status === status);
    return group.length ? [{ label, kind: vscode.QuickPickItemKind.Separator }, ...group.map((f) => ({
      label: f.path, description: `${Math.max(1, Math.round(f.size / 1024))} KB${f.entry && f.entry.by === 'you' ? ', marked by you' : ''}`,
      buttons: status === 'done' ? [open] : [mark, open], file: f
    }))] : [];
  });
  return new Promise((resolve) => {
    const qp = vscode.window.createQuickPick();
    const show = (ticked) => {
      qp.items = build();
      qp.selectedItems = qp.items.filter((i) => i.file && ticked(i.file));
    };
    qp.title = `DevAssist: comment files of ${path.basename(root)}`;
    qp.placeholder = redo ? 'Comments that DevAssist added earlier are replaced' : 'Tick the files to comment, or type to filter';
    qp.canSelectMany = true;
    qp.ignoreFocusOut = true; // stays open while a file is read
    show((f) => redo || f.status === 'none');
    qp.onDidTriggerItemButton(async ({ item, button }) => {
      try {
        if (button === open) return await vscode.window.showTextDocument(vscode.Uri.file(path.join(root, item.file.path)), { preview: true, preserveFocus: true });
        const ticked = new Set(qp.selectedItems.map((i) => i.label));
        comments.markDone(root, [item.file.path]);
        item.file.status = 'done';
        show((f) => ticked.has(f.path) && f !== item.file);
      } catch (err) {
        vscode.window.showErrorMessage(`DevAssist: ${item.file.path}: ${err.message}`);
      }
    });
    qp.onDidAccept(() => {
      resolve(qp.selectedItems.map((i) => i.file.path));
      qp.hide();
    });
    qp.onDidHide(() => {
      resolve([]); // does nothing after an accept
      qp.dispose();
    });
    qp.show();
  });
}

// `redo`: tick every file. `only`: these paths, without the list (new files that stopped a commit).
async function commentFiles(context, root, { redo = false, only } = {}) {
  if (!root) return vscode.window.showWarningMessage('DevAssist: no git repository was found in this workspace.');
  const files = await comments.inventory(root);
  if (!files.length) return vscode.window.showInformationMessage(`DevAssist: ${path.basename(root)} has no files that can be commented.`);
  const picked = only ? files.filter((f) => only.includes(f.path)).map((f) => f.path) : await pickCommentFiles(root, files, redo);
  if (!picked.length) return only && vscode.window.showInformationMessage('DevAssist: these files no longer need comments.');
  if (!(await filesSaved(picked.map((p) => path.join(root, p)), 'commenting'))) return;

  const { provider, model, limitMb } = getCommentSettings(context);
  const ai = await readyAi(context, { id: '', config: { provider, model: model || (provider === 'claude-code' ? 'sonnet' : '') } });
  if (!ai) return;
  const run = { root, ai, limit: limitMb * 1024 * 1024, instructions: fs.readFileSync(path.join(context.extensionPath, 'comments', 'prompt.txt'), 'utf8') };
  const project = await comments.loadProject(root);
  const groups = comments.planGroups(files.filter((f) => picked.includes(f.path)), run.limit);
  let biggest = 0;
  let omitted = 0;
  for (const group of groups) {
    try {
      const request = comments.buildPrompt(run.instructions, project, new Map(group.map((p) => [p, project.get(p) || ''])), run.limit);
      biggest = Math.max(biggest, Buffer.byteLength(request.prompt));
      omitted = Math.max(omitted, request.omitted);
    } catch { /* reported for the file itself during the run */ }
  }
  const again = files.filter((f) => picked.includes(f.path) && f.entry && (f.entry.comments || []).length).length;
  const detail = [
    `Repository: ${root}`,
    `Sends ${groups.length} request(s) to ${ai.model} (${ai.providerLabel}), each with the project's files (up to ${(biggest / 1024 / 1024).toFixed(1)} MB).`,
    ...(omitted ? [`Up to ${omitted} file(s) don't fit in a request and are only listed by name. Files linked to the ones being commented go first.`] : []),
    ...(again ? [`In ${again} file(s), the comments DevAssist added earlier are replaced. Ones you wrote or edited stay.`] : []),
    'Only comments are added. You can review and undo them afterwards.'
  ];
  const go = await vscode.window.showWarningMessage(`DevAssist: comment ${picked.length} file(s) of ${path.basename(root)}?`, { modal: true, detail: detail.join('\n\n') }, 'Comment');
  if (go === 'Comment') await runComments(run, picked);
}

// Comments the files, group by group, and shows one summary. Files are written only after the checks in comments.js.
async function runComments(run, paths) {
  const { root, ai, limit, instructions } = run;
  const files = (await comments.inventory(root)).filter((f) => paths.includes(f.path));
  const project = await comments.loadProject(root);
  const python = files.some((f) => /\.pyw?$/i.test(f.path)) ? await cleaner.findPython() : null;
  const unstaged = new Set((await git(root, ['diff', '--name-only', '-z'])).split('\0'));
  const done = []; // { path, before, after, entry (the old one), from, added, unstaged }
  const failed = new Map(); // path -> reason
  let dropped = 0;
  let cancelled = false;
  let stopped = false;
  const names = (list) => list.slice(0, 2).join(', ') + (list.length > 2 ? ` and ${list.length - 2} more` : '');

  await vscode.window.withProgress(
    { location: vscode.ProgressLocation.Notification, title: 'DevAssist: commenting files', cancellable: true },
    async (progress, token) => {
      // One request. Returns the files that did not work out as { path: reason }.
      const attempt = async (group) => {
        const wrong = {};
        const before = new Map();
        const targets = new Map();
        for (const f of group) {
          const text = comments.decode(fs.readFileSync(path.join(root, f.path)));
          if (text === null) { wrong[f.path] = 'it is no longer UTF-8 text'; continue; }
          before.set(f.path, text);
          targets.set(f.path, comments.removeOwn(text, f.path, f.entry && f.entry.comments));
        }
        if (!targets.size) return wrong;
        const { prompt } = comments.buildPrompt(instructions, project, targets, limit);
        const reply = comments.parseReply(await generate({ ...ai, prompt, token, timeout: COMMENTS_TIMEOUT }), [...targets.keys()]);
        const entries = {};
        for (const f of group.filter((x) => targets.has(x.path))) {
          const file = path.join(root, f.path);
          try {
            if (!reply.has(f.path)) throw new Error('the reply for this file was missing or cut off');
            const result = comments.addComments(targets.get(f.path), f.path, reply.get(f.path));
            if (python && /\.pyw?$/i.test(f.path) && !(await comments.samePython(python, before.get(f.path), result.text))) throw new Error('Python reads the commented file differently');
            const open = vscode.workspace.textDocuments.some((d) => d.isDirty && d.uri.scheme === 'file' && samePath(d.uri.fsPath, file));
            if (open || fs.readFileSync(file, 'utf8') !== before.get(f.path)) throw new Error('it was edited during the run');
            if (result.text !== before.get(f.path)) fs.writeFileSync(file, result.text, 'utf8');
            project.set(f.path, result.text);
            entries[f.path] = { code: comments.codeHash(result.text, f.path), by: 'devassist', model: ai.model, comments: result.ids };
            done.push({ path: f.path, before: before.get(f.path), after: result.text, entry: f.entry, from: f.from, added: result.added, unstaged: unstaged.has(f.path) });
            dropped += result.dropped;
            log(`Comments: ${f.path}: ${result.added} added${result.dropped ? `, ${result.dropped} dropped because they could not be placed safely` : ''}.`);
          } catch (err) {
            wrong[f.path] = err.message;
          }
        }
        if (Object.keys(entries).length) comments.writeTracking(root, entries);
        return wrong;
      };

      const groups = comments.planGroups(files, limit).map((g) => g.map((p) => files.find((f) => f.path === p)));
      let inARow = 0;
      for (let i = 0; i < groups.length && !stopped; i++) {
        let left = groups[i];
        progress.report({ message: `request ${i + 1} of ${groups.length}: ${names(left.map((f) => f.path))}`, increment: i ? 100 / groups.length : 0 });
        let wrong = {};
        for (let n = 1; n <= 2 && left.length && !token.isCancellationRequested; n++) {
          try {
            wrong = await attempt(left);
          } catch (err) {
            wrong = Object.fromEntries(left.filter((f) => !done.some((d) => d.path === f.path)).map((f) => [f.path, err.message]));
          }
          if (token.isCancellationRequested) break;
          for (const [p, reason] of Object.entries(wrong)) log(`Comments: ${p} failed (attempt ${n} of 2): ${reason}`);
          left = left.filter((f) => wrong[f.path]);
        }
        if (token.isCancellationRequested) break;
        for (const f of left) failed.set(f.path, wrong[f.path]);
        inARow = left.length === groups[i].length ? inARow + 1 : 0;
        stopped = inARow >= COMMENTS_MAX_FAILURES && i < groups.length - 1;
      }
      cancelled = token.isCancellationRequested;
    }
  );

  const total = done.reduce((n, d) => n + d.added, 0);
  const parts = [`commented ${done.length} of ${files.length} file(s), ${total} comment(s) added.`];
  if (dropped) parts.push(`${dropped} dropped because they could not be placed safely.`);
  if (failed.size) {
    const some = [...failed].slice(0, 3).map(([p, reason]) => `${p} (${reason.replace(/\.$/, '')})`).join(', ');
    parts.push(`Failed: ${some}${failed.size > 3 ? ` and ${failed.size - 3} more` : ''}.`);
  }
  if (stopped) parts.push(`Stopped after ${COMMENTS_MAX_FAILURES} failed requests in a row.`);
  if (cancelled) parts.push('Cancelled.');
  log(`Comments: ${parts.join(' ')}`);
  // Not awaited: the message stays until it is closed, which would block the next run.
  const left = files.filter((f) => !done.some((d) => d.path === f.path)).map((f) => f.path);
  showCommentResult(run, `DevAssist: ${parts.join(' ')}`, done, stopped ? left : [...failed.keys()]).catch((err) => {
    log(`Comments: ${err.message}`);
    vscode.window.showErrorMessage(`DevAssist: ${err.message}`);
  });
}

async function showCommentResult(run, text, done, retry) {
  const changed = done.filter((d) => d.before !== d.after);
  let staged = false;
  for (;;) {
    const show = retry.length ? vscode.window.showWarningMessage : vscode.window.showInformationMessage;
    const pick = await show(text, ...(changed.length ? ['Review changes', 'Undo'] : []), ...(done.length && !staged ? ['Stage comments'] : []), ...(retry.length ? ['Retry failed'] : []), 'Details');
    if (!pick) return;
    if (pick === 'Review changes') await reviewComments(run.root, changed);
    else if (pick === 'Details') channel.show();
    else if (pick === 'Stage comments') staged = await stageComments(run.root, done);
    else if (pick === 'Undo') return undoComments(run.root, done);
    else {
      return oneCommentRun(async () => {
        if (await filesSaved(retry.map((p) => path.join(run.root, p)), 'commenting')) await runComments(run, retry);
      });
    }
  }
}

const beforeTexts = new Map(); // uri -> text, for the diff view
let beforeRun = 0;
async function reviewComments(root, files) {
  beforeRun++;
  beforeTexts.clear();
  const pairs = files.map((d) => {
    const now = vscode.Uri.file(path.join(root, d.path));
    const before = now.with({ scheme: BEFORE_SCHEME, authority: '', query: String(beforeRun) });
    beforeTexts.set(before.toString(), d.before);
    return [now, before, now];
  });
  try {
    await vscode.commands.executeCommand('vscode.changes', 'DevAssist: new comments', pairs);
  } catch { // VS Code before 1.86 has no view for several files
    for (let i = 0; i < Math.min(pairs.length, 10); i++) {
      await vscode.commands.executeCommand('vscode.diff', pairs[i][1], pairs[i][2], `${files[i].path} (new comments)`, { preview: false });
    }
  }
}

// Puts back the text from before the run, except in files that were edited since.
function undoComments(root, done) {
  const edited = [];
  const entries = {};
  for (const d of done) {
    const file = path.join(root, d.path);
    const open = vscode.workspace.textDocuments.some((x) => x.isDirty && x.uri.scheme === 'file' && samePath(x.uri.fsPath, file));
    let now = null;
    try { now = fs.readFileSync(file, 'utf8'); } catch { /* deleted */ }
    if (open || now !== d.after) { edited.push(d.path); continue; }
    if (d.before !== d.after) fs.writeFileSync(file, d.before, 'utf8');
    entries[d.path] = d.entry || null;
  }
  comments.writeTracking(root, entries);
  const count = Object.keys(entries).length;
  log(`Comments: undid ${count} file(s).${edited.length ? ` Left alone, edited since: ${edited.join(', ')}.` : ''}`);
  if (edited.length) vscode.window.showWarningMessage(`DevAssist: undid the comments in ${count} file(s). Left alone because they were edited since: ${edited.join(', ')}.`);
  else vscode.window.showInformationMessage(`DevAssist: undid the comments in ${count} file(s).`);
}

// Stages the commented files and the tracking file, but no work of your own. Returns false when nothing was staged.
async function stageComments(root, done) {
  const tracked = new Set((await git(root, ['ls-files', '-z'])).split('\0'));
  const skipped = [];
  const stage = [];
  for (const d of done) {
    let now = null;
    try { now = fs.readFileSync(path.join(root, d.path), 'utf8'); } catch { /* deleted */ }
    if (!tracked.has(d.path)) skipped.push(`${d.path} (not added to git yet)`);
    else if (d.unstaged || now !== d.after) skipped.push(`${d.path} (has other unstaged changes)`);
    else stage.push(d.path);
  }
  if (stage.length) await git(root, ['--literal-pathspecs', 'add', '--', ...stage, comments.TRACKING_FILE]);
  const text = `${stage.length ? `staged ${stage.length} commented file(s) and ${comments.TRACKING_FILE}` : 'nothing was staged'}.${skipped.length ? ` Not staged: ${skipped.join(', ')}.` : ''}`;
  log(`Comments: ${text}`);
  (skipped.length ? vscode.window.showWarningMessage : vscode.window.showInformationMessage)(`DevAssist: ${text}`);
  return !!stage.length;
}

// Turns the before-commit check on or off for one repository. Problems are shown as notifications.
async function saveCommentCheck(context, root, on) {
  try {
    const before = await cleaner.status(root);
    if (!on) {
      if (!before.check) return;
      await cleaner.disableCheck(root);
      log(`Check new files for comments: off for ${root}.`);
      return;
    }
    const version = context.extension.packageJSON.version;
    if (before.check && before.installed && before.checkVersion === version) return;
    if (!(await cleaner.findPython())) throw new Error('Python 3.10 or later was not found. Install it, then save the settings again.');
    const done = await cleaner.enableCheck(root, comments.hookRules(), version, confirmSharedHook);
    log(done ? `Check new files for comments: on for ${root}.` : 'The check for comments was not turned on: the change to the shared hook was declined.');
  } catch (err) {
    log(`The check for comments could not be changed: ${err.message}`);
    vscode.window.showErrorMessage(`DevAssist: the "Check new files before commit" setting was not changed. ${err.message}`);
  }
}

/* --------------------------- Clean new files --------------------------- */
// Logs a cleaner result and returns a one-line summary.
function describeClean(result, verb) {
  for (const f of result.changed) log(`  ${f.path}: ${f.removed.map((r) => `${r.what} ×${r.count}`).join(', ')}`);
  for (const f of result.skipped) log(`  ${f.path}: not checked (${f.reason})`);
  if (result.backup) log(`  Originals: ${result.backup}`);
  const skipped = result.skipped.length ? ` ${result.skipped.length} not checked.` : '';
  return `${verb} ${result.changed.length} of ${result.total} new file${result.total === 1 ? '' : 's'}.${skipped}`;
}

// Not awaited by callers: a toast with a button only resolves when it is dismissed.
function toastWithDetails(show, text) {
  show(`DevAssist: ${text}`, 'Details').then((pick) => { if (pick && channel) channel.show(); });
}

// Lists what cleaning would remove from new files, then offers to do it. Changes nothing by itself.
async function inspectNewFiles(context) {
  const root = await activeRepo(context);
  if (!root) return vscode.window.showWarningMessage('DevAssist: no git repository was found in this workspace.');
  const work = (title, command) => vscode.window.withProgress(
    { location: vscode.ProgressLocation.Notification, title: `DevAssist: ${title}` },
    () => cleaner.runCleaner(root, command)
  );
  try {
    const found = await work('inspecting new files…', 'inspect');
    if (!found.total) return vscode.window.showInformationMessage('DevAssist: there are no new files to check.');
    log(`Inspected new files in ${root}:`);
    const summary = describeClean(found, 'Found hidden data in');
    log(summary);
    if (!found.changed.length) return toastWithDetails(vscode.window.showInformationMessage, summary);
    let pick = await vscode.window.showInformationMessage(`DevAssist: ${summary}`, 'Clean now', 'Details');
    if (pick === 'Details') {
      channel.show();
      pick = await vscode.window.showInformationMessage(`DevAssist: clean ${found.changed.length} new file(s)?`, 'Clean now');
    }
    if (pick !== 'Clean now') return;
    const done = await work('cleaning new files…', 'clean');
    log(`Cleaned new files in ${root}:`);
    const text = describeClean(done, 'Cleaned');
    log(text);
    toastWithDetails(vscode.window.showInformationMessage, text);
  } catch (err) {
    log(`Checking new files failed: ${err.message}`);
    toastWithDetails(vscode.window.showErrorMessage, `new files could not be checked. ${err.message}`);
  }
}

const confirmSharedHook = async (file) => (await vscode.window.showWarningMessage(
  `DevAssist: add its checks to ${file}?`,
  { modal: true, detail: 'This hook is outside the .git folder, so it may be committed with the project or used by other repositories. The added lines do nothing where the checks are not turned on.' },
  'Add'
)) === 'Add';

// Applies the Settings form to one repository. Returns nothing; problems are shown as notifications.
async function saveCleaning(context, root, clean) {
  try {
    const before = await cleaner.status(root);
    if (!clean.on) {
      if (!before.on) return;
      await cleaner.disable(root);
      log(`Clean new files: off for ${root}.`);
      return;
    }
    const version = context.extension.packageJSON.version;
    if (before.on && before.installed && before.text === clean.text && before.images === clean.images && before.version === version) return;
    if (!(await cleaner.findPython())) throw new Error('Python 3.10 or later was not found. Install it, then save the settings again.');
    const done = await cleaner.enable(root, clean, version, confirmSharedHook);
    log(done
      ? `Clean new files: on for ${root} (text: ${clean.text}, images: ${clean.images}).`
      : 'Clean new files was not turned on: the change to the shared hook was declined.');
  } catch (err) {
    log(`Clean new files could not be changed: ${err.message}`);
    vscode.window.showErrorMessage(`DevAssist: the "Clean new files" setting was not changed. ${err.message}`);
  }
}

// Shows what the pre-commit hook did, for commits made in VS Code or a terminal, and keeps the hook's
// copies of the cleaner and the check for comments up to date.
class CleanWatcher {
  constructor(context) {
    this.context = context;
    this.watchers = [];
    this.seen = new Map(); // result file -> time of the last run already shown
    this.onCommented = () => {};
    this.run = 0;
  }

  async start() {
    const run = ++this.run;
    const repos = await workspaceRepos();
    const states = [];
    for (const { root } of repos) {
      try {
        const s = await cleaner.status(root);
        if (s.on || s.check) states.push({ root, ...s });
      } catch (err) {
        log(`Clean new files: could not read the state of ${root}: ${err.message}`);
      }
    }
    if (run !== this.run) return; // started again meanwhile
    this.stop();
    const version = this.context.extension.packageJSON.version;
    for (const s of states) {
      for (const [name, show] of [...(s.on ? [['last-run.json', this.show]] : []), ...(s.check ? [['last-check.json', this.showCheck]] : [])]) {
        const file = path.join(s.home, name);
        this.seen.set(file, (this.read(file) || {}).time);
        const watcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(vscode.Uri.file(s.home), name));
        const changed = () => {
          const result = this.read(file);
          if (!result || result.time === this.seen.get(file)) return;
          this.seen.set(file, result.time);
          show.call(this, result, s.root);
        };
        watcher.onDidChange(changed);
        watcher.onDidCreate(changed);
        this.watchers.push(watcher);
      }
      if (s.installed && (!s.on || s.version === version) && (!s.check || s.checkVersion === version)) continue;
      // A shared hook is only ever changed from Settings, where the user is asked.
      if (s.installed || !s.shared) {
        try {
          if (s.on) await cleaner.enable(s.root, s, version, async () => false);
          if (s.check) await cleaner.enableCheck(s.root, comments.hookRules(), version, async () => false);
          log(`Checks before commit: updated the hook in ${s.root}.`);
        } catch (err) {
          log(`Checks before commit: could not update the hook in ${s.root}: ${err.message}`);
        }
      } else log(`Checks before commit are on for ${s.root}, but the hook is missing. Save the settings again to add it.`);
    }
  }

  read(file) {
    try {
      return JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch {
      return null; // not there yet, or still being written
    }
  }

  // New files without comments stopped a commit, or there is something to know about one that went through.
  showCheck(result, root) {
    if (result.error) {
      log(`Commit stopped in ${root}, new files could not be checked for comments: ${result.error}`);
      toastWithDetails(vscode.window.showErrorMessage, `commit stopped, new files could not be checked for comments. ${result.error}`);
      return;
    }
    const some = (list) => list.slice(0, 3).join(', ') + (list.length > 3 ? ` and ${list.length - 3} more` : '');
    if (!result.missing.length) {
      const text = [
        result.changed.length ? `Changed since they were commented: ${some(result.changed)}.` : '',
        result.unstaged ? `${comments.TRACKING_FILE} has changes that were not in this commit.` : ''
      ].filter(Boolean).join(' ');
      log(`Commit in ${root}: ${text}`);
      toastWithDetails(vscode.window.showInformationMessage, text);
      return;
    }
    log(`Commit stopped in ${root}, new files without comments: ${result.missing.join(', ')}`);
    vscode.window.showWarningMessage(
      `DevAssist: commit stopped. ${result.missing.length} new file(s) have no comments yet: ${some(result.missing)}.`, 'Comment new files', 'Mark as done', 'Details'
    ).then(async (pick) => {
      if (pick === 'Comment new files') await oneCommentRun(() => commentFiles(this.context, root, { only: result.missing }));
      else if (pick === 'Mark as done') {
        comments.markDone(root, result.missing.filter((p) => fs.existsSync(path.join(root, p))));
        vscode.window.showInformationMessage(`DevAssist: marked as done in ${comments.TRACKING_FILE}. Stage that file and commit again.`);
      } else if (pick) channel.show();
      this.onCommented();
    }).catch((err) => vscode.window.showErrorMessage(`DevAssist: ${err.message}`));
  }

  show(result, root) {
    if (result.error) {
      log(`Commit stopped in ${root}, new files were not cleaned: ${result.error}`);
      toastWithDetails(vscode.window.showErrorMessage, `commit stopped, new files were not cleaned. ${result.error}`);
      return;
    }
    log(`Checked the new files in a commit in ${root}:`);
    const text = describeClean(result, 'Cleaned');
    log(text);
    if (result.changed.length || result.skipped.length) toastWithDetails(vscode.window.showInformationMessage, text);
  }

  stop() {
    for (const w of this.watchers) w.dispose();
    this.watchers = [];
  }

  dispose() {
    this.run++;
    this.stop();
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

async function addFromFiles(store, config) {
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
      store.add(path.basename(uri.fsPath), content, 'file', config);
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
  const config = await askPromptConfig();
  if (!config) return false; // cancelled
  const title = await vscode.window.showInputBox({
    prompt: 'Title for this saved text (required)',
    value: titleFromText(text),
    validateInput: (v) => (v.trim() ? undefined : 'A title is required.')
  });
  if (title === undefined) return false; // cancelled
  store.add(title.trim(), text, 'paste', config);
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
    this.gitWatcher = undefined;
    this.gitTimer = undefined;
    this.watchedRoot = undefined;
    this.lastGitLog = '';
    this.onSettingsSaved = () => {};
    this.onRepoChanged = () => {};
    this.onOpened = () => {};
  }

  // Re-reads repo detection and the commit list, then updates the sidebar.
  async refreshGit() {
    const state = await readGitState(this.context);
    // A typed version that has become the newest tag is done, also when the tag was made outside DevAssist.
    if (state.filled && state.filled.tag && normalizeVersion(getVersionOverride(this.context, state.root)) === state.filled.version) {
      await setVersionOverride(this.context, state.root, '');
      log(`Cleared the typed version ${state.filled.version} for ${state.root}: it is tagged.`);
    }
    this.gitState = state;
    const line = this.gitState && this.gitState.inRepo
      ? `Sidebar git state: ${this.gitState.root} · ${this.gitState.branch || '(no branch)'} · ${changesSummary(this.gitState)} (${this.gitState.commits.length} commit(s) in history).`
      : 'Sidebar git state: not a git repository.';
    if (line !== this.lastGitLog) log(line);
    this.lastGitLog = line;
    this.watchGit(this.gitState && this.gitState.inRepo ? this.gitState.root : undefined);
    this.refresh();
    this.countComments(state.root);
  }

  // Shows how many files are commented. Not awaited by refreshGit: the first count reads every file.
  async countComments(root) {
    const run = (this.countRun = (this.countRun || 0) + 1);
    let text = '';
    try {
      const files = root ? await comments.inventory(root) : [];
      const changed = files.filter((f) => f.status === 'changed').length;
      if (files.length) text = `${files.filter((f) => f.status !== 'none').length} of ${files.length} files commented${changed ? `, ${changed} changed since` : ''}.`;
    } catch (err) {
      text = err.message;
    }
    if (this.view && run === this.countRun) this.view.webview.postMessage({ type: 'commentCount', text });
  }

  // Keeps the commit list and version current: re-reads git when HEAD, a branch or a tag changes
  // (commit, push, pull, checkout, tag), whether it was done in VS Code, a terminal, or by DevAssist.
  watchGit(root) {
    if (root === this.watchedRoot) return;
    this.unwatchGit();
    if (!root) return;
    this.watchedRoot = root;
    const pattern = new vscode.RelativePattern(root, '.git/{HEAD,packed-refs,refs/heads/**,refs/remotes/**,refs/tags/**}');
    this.gitWatcher = vscode.workspace.createFileSystemWatcher(pattern);
    const schedule = () => this.scheduleGitRefresh();
    this.gitWatcher.onDidChange(schedule);
    this.gitWatcher.onDidCreate(schedule);
    this.gitWatcher.onDidDelete(schedule);
  }

  // Debounced refreshGit, used for ref changes and for file saves/deletes/renames.
  scheduleGitRefresh() {
    clearTimeout(this.gitTimer);
    this.gitTimer = setTimeout(() => this.refreshGit(), 800);
  }

  unwatchGit() {
    if (this.gitWatcher) this.gitWatcher.dispose();
    this.gitWatcher = undefined;
    this.watchedRoot = undefined;
    clearTimeout(this.gitTimer);
  }

  // `target`: the group or field to go to, one of SETTINGS_TARGETS. Anything else (the gear button passes its own
  // argument) starts at the top.
  async openSettings(target) {
    // Make sure the sidebar is visible, then show the settings form inside it.
    await vscode.commands.executeCommand('devAssist.sidebar.focus');
    if (!this.view) return;
    const g = this.context.globalState;
    const root = await activeRepo(this.context);
    let clean = null;
    let cleanError = '';
    if (root) {
      try {
        clean = await cleaner.status(root);
      } catch (err) {
        cleanError = err.message || 'unknown error';
        log(`Clean new files could not be checked: ${cleanError}`);
      }
    }
    const repo = root ? await githubRepo(root) : '';
    const keys = {};
    for (const p of PROVIDERS) keys[p.id] = (await this.context.secrets.get(apiKeySecret(p.id))) || '';
    this.view.webview.postMessage({
      type: 'showSettings',
      providers: PROVIDERS.map((p) => ({ id: p.id, label: p.label, defaultModel: p.defaultModel })),
      provider: getAiSettings(this.context).provider,
      keys,
      models: g.get(MODELS_KEY, {}),
      baseUrl: g.get(CUSTOM_URL_KEY, ''),
      claudePath: g.get(CLAUDE_PATH_KEY, ''),
      readmePath: getReadmePath(this.context),
      githubUser: g.get(GITHUB_USER_KEY, ''),
      portfolioSite: g.get(PORTFOLIO_SITE_KEY, ''),
      ...getAutomation(this.context),
      codeMap: { root: repo ? root : '', name: root ? path.basename(root) : '', on: isAutoCodeMap(this.context, root), project: repo ? portfolioRepo(this.context, repo).slug || '' : '' },
      azure: getAzureSettings(this.context),
      comments: { ...getCommentSettings(this.context), root: clean ? root : '', name: root ? path.basename(root) : '', check: !!(clean && clean.check) },
      clean: clean ? { root, name: path.basename(root), on: clean.on, text: clean.text, images: clean.images } : { failed: cleanError },
      open: g.get(SETTINGS_OPEN_KEY, {}),
      target: SETTINGS_TARGETS.includes(target) ? target : ''
    });
    if (!clean) return;
    const python = await cleaner.findPython();
    const hook = clean.on || clean.check ? (clean.installed ? 'Hook installed' : 'Hook missing, save to add it') : 'Hook not installed';
    this.view.webview.postMessage({
      type: 'cleanStatus',
      ok: !!python && (!(clean.on || clean.check) || clean.installed),
      python: !!python,
      installed: clean.installed,
      text: `${hook}. ${python ? `Python ${python.version} found.` : 'Python 3.10 or later was not found.'}`
    });
  }

  // After saving with "Auto code map" on: asks which website project the repository is, if that is not known.
  async linkCodeMap(root) {
    const target = codeMapTarget(this.context);
    if (!target) return; // the form warned about it
    try {
      const repo = await githubRepo(root);
      if (repo) await linkedProject(this.context, target.site, repo);
    } catch (err) {
      if (err.message === 'Cancelled.') return;
      log(`Auto code map: the website's projects could not be read: ${err.message}`);
      vscode.window.showErrorMessage(`DevAssist: the settings are saved, but your website's projects could not be read. ${err.message}`);
    }
  }

  resolveWebviewView(view) {
    this.view = view;
    this.onOpened();
    view.webview.options = { enableScripts: true };
    view.webview.html = getHtml(view.webview.cspSource);
    view.onDidChangeVisibility(() => { if (view.visible) this.refreshGit(); });

    view.webview.onDidReceiveMessage(async (msg) => {
      switch (msg.type) {
        case 'ready':
          this.refresh();
          this.refreshGit();
          break;
        case 'versionOverride':
          if ((await workspaceRepos()).some((r) => r.root === msg.root)) await setVersionOverride(this.context, msg.root, String(msg.value || '').trim());
          break;
        case 'commitVersion': {
          const hash = String(msg.commit || '');
          if (!/^[0-9a-f]{40,64}$/.test(hash) || !(await workspaceRepos()).some((r) => r.root === msg.root)) break;
          let filled = { version: '', source: '' };
          try {
            const state = this.gitState;
            filled = await filledVersion(msg.root, hash, state && state.root === msg.root ? state.commits : await listCommits(msg.root));
          } catch (err) {
            log(`The version of commit ${shortHash(hash)} could not be read: ${err.message}`);
          }
          this.view.webview.postMessage({ type: 'commitVersion', root: msg.root, commit: hash, filled });
          break;
        }
        case 'refreshGit':
          await workspaceRepos(true);
          await this.refreshGit();
          this.onRepoChanged();
          break;
        case 'setRepo':
          if (!(await workspaceRepos()).some((r) => r.root === msg.root)) return;
          await this.context.workspaceState.update(REPO_KEY, msg.root);
          await this.refreshGit();
          this.onRepoChanged();
          break;
        case 'generateAll':
          await oneLogsJob('Generate all', async () => generateAllLogs(this.context, this.presetsDir, await activeRepo(this.context), String(msg.kind || '')));
          break;
        case 'resendLogs':
          await vscode.commands.executeCommand('devAssist.resendLogs');
          break;
        case 'setPresetModel': {
          if (!listPresets(this.presetsDir).some((p) => p.id === msg.id)) return;
          const provider = PROVIDERS.some((p) => p.id === msg.provider) ? msg.provider : '';
          const model = String(msg.model || '').trim().slice(0, 200);
          const map = { ...(this.context.globalState.get(PRESET_MODELS_KEY, {}) || {}) };
          if (!provider && !model) delete map[msg.id];
          else map[msg.id] = { provider, model };
          await this.context.globalState.update(PRESET_MODELS_KEY, map);
          break;
        }
        case 'setAttachment': {
          if (!ATTACHMENT_CHOICES.includes(msg.value)) return;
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
          const config = readPromptConfig(msg);
          if (!config) {
            vscode.window.showWarningMessage('DevAssist: choose a provider, a model and attachments before saving.');
            return;
          }
          this.store.add(title, text, 'paste', config);
          this.view.webview.postMessage({ type: 'saved' });
          this.refresh();
          break;
        }
        case 'upload': {
          const config = readPromptConfig(msg);
          if (!config) {
            vscode.window.showWarningMessage('DevAssist: choose a provider, a model and attachments before uploading.');
            return;
          }
          await addFromFiles(this.store, config);
          this.refresh();
          break;
        }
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
          const root = await activeRepo(this.context);
          if (preset) {
            await runPreset(this.context, this.presetsDir, preset, String(msg.commit || UNCOMMITTED), String(msg.version || ''), root, async (version) => {
              await setVersionOverride(this.context, root, version);
              this.view.webview.postMessage({ type: 'versionTyped', root, value: version });
            });
          }
          this.refreshGit();
          break;
        }
        case 'commentFiles':
          await vscode.commands.executeCommand('devAssist.commentFiles', { redo: !!msg.redo });
          break;
        case 'inspectNewFiles':
          await inspectNewFiles(this.context);
          this.refreshGit();
          break;
        case 'claudeStatus': {
          const status = await claudeStatus(msg.path);
          this.view.webview.postMessage({ type: 'claudeStatus', ok: status.ok, text: status.text, problem: status.problem });
          break;
        }
        case 'claudeSignIn':
          claudeSignIn(msg.path);
          break;
        case 'azureAccounts': {
          const reply = { type: 'azureAccounts', accounts: null, ok: false };
          try {
            const found = await findStorageAccounts(!!msg.interactive);
            if (!found) reply.text = 'Not signed in.';
            else {
              reply.accounts = found.accounts;
              reply.ok = found.accounts.length > 0;
              reply.text = `Signed in as ${found.user}.${found.accounts.length ? '' : ' No storage accounts were found.'}`;
            }
          } catch (err) {
            reply.text = `Azure sign-in failed: ${err.message}`;
          }
          this.view.webview.postMessage(reply);
          break;
        }
        case 'azureContainers':
        case 'azureCreate': {
          const url = String(msg.accountUrl || '');
          const reply = { type: 'azureContainers', accountUrl: url, containers: null, ok: true, text: '' };
          try {
            const target = azureTarget(url, String(msg.tenantId || ''));
            if (msg.type === 'azureCreate') {
              const name = String(msg.name || '').trim();
              if (!azure.validContainerName(name)) throw new Error('Container names are 3-63 characters: lower-case letters, digits and single hyphens.');
              const result = await azure.createContainer(target, name);
              log(`Azure: container ${name}: ${result}.`);
              reply.selected = name;
              reply.text = result === 'created' ? `Created container "${name}".` : `Container "${name}" already exists.`;
            }
            reply.containers = await azure.listContainers(target);
          } catch (err) {
            reply.ok = false;
            reply.text = err.message;
          }
          this.view.webview.postMessage(reply);
          break;
        }
        case 'browseReadme': {
          const base = (await activeRepo(this.context)) || workspaceDir();
          const uris = await vscode.window.showOpenDialog({
            canSelectMany: false,
            canSelectFiles: true,
            canSelectFolders: false,
            defaultUri: base ? vscode.Uri.file(base) : undefined,
            openLabel: 'Use as README',
            filters: { 'Markdown / text': ['md', 'markdown', 'txt'], 'All files': ['*'] }
          });
          if (uris && uris[0]) this.view.webview.postMessage({ type: 'readmePicked', value: normalizeReadmePath(uris[0].fsPath, base) });
          break;
        }
        case 'settingsGroup': {
          if (![...SETTINGS_GROUPS, PROMPT_GROUP].includes(msg.id)) break;
          const g = this.context.globalState;
          await g.update(SETTINGS_OPEN_KEY, { ...g.get(SETTINGS_OPEN_KEY, {}), [msg.id]: !!msg.open });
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
          await g.update(CLAUDE_PATH_KEY, String(msg.claudePath || '').trim());
          await g.update(AUTOTAG_KEY, !!msg.autoTag);
          await g.update(AUTORELEASE_KEY, !!msg.autoTag && !!msg.autoRelease);
          await g.update(RELEASE_TITLE_KEY, RELEASE_TITLES.includes(msg.releaseTitle) ? msg.releaseTitle : 'version');
          await g.update(GITHUB_USER_KEY, String(msg.githubUser || '').trim().replace(/^@/, ''));
          await g.update(PORTFOLIO_SITE_KEY, String(msg.portfolioSite || '').trim());
          const com = msg.comments || {};
          await g.update(COMMENTS_KEY, { provider: getProvider(com.provider).id, model: String(com.model || '').trim(), limitMb: Number(com.limitMb) });
          const az = msg.azure || {};
          await g.update(AZURE_SEND_KEY, AZURE_SENDS.includes(az.send) ? az.send : 'off');
          await g.update(AZURE_CONTAINER_KEY, String(az.container || '').trim());
          await g.update(AZURE_URL_KEY, String(az.accountUrl || '').trim());
          await g.update(AZURE_TENANT_KEY, String(az.tenantId || '').trim());
          await g.update(AZURE_OVERWRITE_KEY, !!az.overwrite);
          if (az.accountUrl && az.container) await this.context.secrets.delete(LEGACY_AZURE_SECRET);
          const base = (await activeRepo(this.context)) || workspaceDir();
          await this.context.workspaceState.update(README_PATH_KEY, normalizeReadmePath(msg.readmePath, base));
          const map = msg.codeMap || {};
          const mapRoot = (await workspaceRepos()).some((r) => r.root === map.root) ? map.root : '';
          if (mapRoot) await g.update(AUTO_CODEMAP_PREFIX + repoKey(mapRoot), map.on ? true : undefined);
          const clean = msg.clean || {};
          if ((await workspaceRepos()).some((r) => r.root === clean.root)) {
            await saveCleaning(this.context, clean.root, { on: !!clean.on, text: !!clean.text, images: !!clean.images });
            await saveCommentCheck(this.context, clean.root, !!(msg.comments || {}).check);
          }
          log(`Settings saved — provider: ${getProvider(msg.provider).id}, autotag: ${!!msg.autoTag}, auto releaselog: ${!!msg.autoTag && !!msg.autoRelease}, auto code map: ${isAutoCodeMap(this.context, base)}, release title: ${msg.releaseTitle}, Azure upload: ${AZURE_SENDS.includes((msg.azure || {}).send) ? msg.azure.send : 'off'}.`);
          this.onSettingsSaved();
          this.view.webview.postMessage({ type: 'settingsSaved' });
          if (mapRoot && map.on) await this.linkCodeMap(mapRoot);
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

  // Puts the filled-in version back if the field is showing this repository, then reads the new tag.
  overrideCleared(root) {
    if (this.view) this.view.webview.postMessage({ type: 'versionTyped', root, value: '' });
    this.scheduleGitRefresh();
  }

  refresh() {
    if (!this.view) return;
    const presets = listPresets(this.presetsDir);
    const presetDefaults = {};
    for (const p of presets) {
      const d = resolvePresetAi(this.context, p, {});
      presetDefaults[p.id] = { provider: d.provider, providerLabel: d.providerLabel, model: d.model };
    }
    this.view.webview.postMessage({
      type: 'items',
      items: this.store.search(this.lastQuery),
      promptOpen: !!this.context.globalState.get(SETTINGS_OPEN_KEY, {})[PROMPT_GROUP],
      presets: presets.map((p) => ({ ...p, usesVersion: usesVersion(p.id) })),
      attachments: getAttachments(this.context),
      presetModels: this.context.globalState.get(PRESET_MODELS_KEY, {}) || {},
      presetDefaults,
      providers: PROVIDERS.map((p) => ({ id: p.id, label: p.label, defaultModel: p.defaultModel })),
      git: {
        ...gitStatusText(this.gitState),
        repos: this.gitState ? this.gitState.repos : [],
        root: (this.gitState && this.gitState.root) || '',
        loaded: !!this.gitState,
        typedVersion: getVersionOverride(this.context, this.gitState && this.gitState.root),
        filled: (this.gitState && this.gitState.filled) || null,
        stamp: (this.gitState && this.gitState.stamp) || 0,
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
  if (!comments.useTypeScript(vscode.env.appRoot)) log('VS Code\'s TypeScript was not found: JSX and TSX files can\'t be commented.');
  const store = new Store(path.join(context.globalStorageUri.fsPath, 'items'));
  const sidebar = new SidebarProvider(context, store);
  migrateSettings(context);
  const release = new AutoRelease(context);
  release.onOverrideCleared = (root) => sidebar.overrideCleared(root);
  const cleanWatcher = new CleanWatcher(context);
  cleanWatcher.onCommented = () => sidebar.refreshGit();
  cleanWatcher.start(); // only reports on commits, so unlike the automation it need not wait
  sidebar.onSettingsSaved = () => { release.start(); cleanWatcher.start(); };
  sidebar.onRepoChanged = () => { if (release.root !== sidebar.gitState.root) release.start(); };

  // DevAssist now starts with every window, for the link with Task Board. The automation must not: it tags and
  // releases, so it still waits until the sidebar is opened or a command is used in this window.
  let inUse = false;
  const begin = () => {
    if (inUse) return;
    inUse = true;
    release.start();
  };
  sidebar.onOpened = begin;
  const command = (id, run) => vscode.commands.registerCommand(id, (...args) => {
    begin();
    return run(...args);
  });
  const whenInUse = (run) => () => { if (inUse) run(); };

  context.subscriptions.push(new TaskBoardLink(context.extension.packageJSON.version, log));
  context.subscriptions.push(release, cleanWatcher, { dispose: () => sidebar.unwatchGit() });

  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider('devAssist.sidebar', sidebar),

    command('devAssist.openSettings', (target) => sidebar.openSettings(target)),
    command('devAssist.draftHighlights', async () => {
      const preset = listPresets(sidebar.presetsDir).find((p) => isPreset(p.id, PORTFOLIO_PRESET));
      if (preset) await runPreset(context, sidebar.presetsDir, preset, '', '', await activeRepo(context));
      else vscode.window.showErrorMessage('DevAssist: the PortfolioHighlights preset is missing.');
    }),
    command('devAssist.retakePictures', async () => {
      const preset = listPresets(sidebar.presetsDir).find((p) => isPreset(p.id, PORTFOLIO_PRESET));
      if (!preset) return vscode.window.showErrorMessage('DevAssist: the PortfolioHighlights preset is missing.');
      const ai = await readyAi(context, preset);
      const presetText = fs.readFileSync(path.join(sidebar.presetsDir, preset.id), 'utf8');
      if (ai) await onePortfolioRun(async () => retakePictures(context, presetText, ai, await activeRepo(context)));
    }),
    command('devAssist.codeMap', async () => {
      const root = await activeRepo(context);
      await oneCodeMapRun(root, (job) => codeMap(context, root, job));
    }),
    command('devAssist.resendLogs', () => oneLogsJob('Resend logs', async () => resendLogs(context, await activeRepo(context)))),
    command('devAssist.commentFiles', async (options) => {
      await oneCommentRun(async () => commentFiles(context, await activeRepo(context), { redo: !!(options && options.redo) }));
      sidebar.refreshGit();
    }),
    vscode.workspace.registerTextDocumentContentProvider(BEFORE_SCHEME, { provideTextDocumentContent: (uri) => beforeTexts.get(uri.toString()) || '' }),
    command('devAssist.inspectNewFiles', async () => {
      await inspectNewFiles(context);
      sidebar.refreshGit();
    }),

    vscode.workspace.onDidChangeWorkspaceFolders(whenInUse(() => {
      workspaceRepos(true);
      sidebar.refreshGit();
      release.start();
    })),
    vscode.workspace.onDidChangeWorkspaceFolders(() => {
      workspaceRepos(true);
      cleanWatcher.start();
    }),

    // Edits change "files changed since the last push", so refresh the sidebar when files are saved.
    vscode.workspace.onDidSaveTextDocument(whenInUse(() => sidebar.scheduleGitRefresh())),
    vscode.workspace.onDidDeleteFiles(whenInUse(() => sidebar.scheduleGitRefresh())),
    vscode.workspace.onDidRenameFiles(whenInUse(() => sidebar.scheduleGitRefresh())),

    command('devAssist.addFromFile', async () => {
      const config = await askPromptConfig(); // provider, model and attachments come first
      if (!config) return;
      await addFromFiles(store, config);
      sidebar.refresh();
    }),

    command('devAssist.addFromClipboard', async () => {
      await addFromClipboard(store);
      sidebar.refresh();
    }),

    command('devAssist.list', async () => {
      const items = store.list();
      if (!items.length) return vscode.window.showInformationMessage('DevAssist: nothing saved yet.');
      const pick = await vscode.window.showQuickPick(toQuickPickItems(items.map((i) => ({ ...i, snippet: '' }))), {
        placeHolder: 'Select a saved text to open'
      });
      if (pick) await openItem(store, pick.id);
    }),

    command('devAssist.search', async () => {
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

    command('devAssist.delete', async () => {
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
