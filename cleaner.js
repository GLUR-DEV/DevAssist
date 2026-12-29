const { execFile } = require('child_process');
const fs = require('fs');
const path = require('path');
const { git } = require('./git');

// Checks on files that are new to a repository: installs the pre-commit hook and runs the Python cleaner.
// Everything the hook needs is copied to <repo>/.git/devassist, so it keeps working after DevAssist is updated
// or removed. Two files in that folder are the settings themselves, and either works without the other:
// config.json = cleaning is on, comments.json = new files are checked for comments (see comments.js).
const SOURCE = path.join(__dirname, 'cleaner');
const VENDOR = ['common.py', 'text_unicode.py', 'image_meta.py', 'container_meta.py', 'LICENSE', 'README.md'];
const CHECK_SCRIPT = path.join(__dirname, 'comments', 'check.py');
const BLOCK_START = '# >>> DevAssist: clean new files >>>';
const BLOCK_END = '# <<< DevAssist: clean new files <<<';
const BLOCK = [
  BLOCK_START,
  'devassist_hook="$(git rev-parse --git-common-dir)/devassist/hook.sh"',
  'if [ -f "$devassist_hook" ]; then sh "$devassist_hook" || exit 1; fi',
  BLOCK_END
].join('\n') + '\n';
const BLOCK_RE = new RegExp(`${BLOCK_START}[\\s\\S]*?${BLOCK_END}\\r?\\n?`, 'g');

function run(cmd, args, { input, ...options } = {}) {
  return new Promise((resolve) => {
    const child = execFile(cmd, args, { windowsHide: true, maxBuffer: 64 * 1024 * 1024, ...options }, (err, stdout, stderr) =>
      resolve({ ok: !err, stdout: String(stdout), stderr: String(stderr) }));
    if (input === undefined) return;
    child.stdin.on('error', () => {}); // it stopped before reading everything; its exit says why
    child.stdin.end(input);
  });
}

// { cmd, args, version } of the first Python 3.10+, or null. Same order as hook.sh.
async function findPython() {
  const test = 'import sys; print("%d.%d" % sys.version_info[:2]); sys.exit(sys.version_info < (3, 10))';
  for (const [cmd, ...args] of [['py', '-3'], ['python3'], ['python']]) {
    const r = await run(cmd, [...args, '-c', test]);
    if (r.ok) return { cmd, args, version: r.stdout.trim() };
  }
  return null;
}

async function locate(root) {
  const at = async (...args) => path.resolve(root, (await git(root, ['rev-parse', ...args])).replace(/\r?\n$/, ''));
  const common = await at('--git-common-dir');
  let hooks = await at('--git-path', 'hooks');
  // Husky regenerates its .husky/_ folder; the hook people edit is one level up.
  if (path.basename(hooks) === '_' && path.basename(path.dirname(hooks)) === '.husky') hooks = path.dirname(hooks);
  const inside = path.relative(common, hooks);
  return {
    home: path.join(common, 'devassist'),
    hook: path.join(hooks, 'pre-commit'),
    shared: inside.startsWith('..') || path.isAbsolute(inside) // tracked with the project, or used by other repositories
  };
}

function readOr(file, fallback) {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') return fallback;
    throw err;
  }
}

function readConfig(home) {
  const text = readOr(path.join(home, 'config.json'), '');
  if (!text) return null;
  try {
    const c = JSON.parse(text);
    return { text: c.text !== false, images: c.images !== false, version: c.version || '' };
  } catch {
    return { text: true, images: true, version: '' };
  }
}

// The hook with DevAssist's block at the top, or null when it is not a shell script.
function addBlock(hook) {
  const rest = hook.replace(BLOCK_RE, '');
  if (!rest.trim()) return `#!/bin/sh\n${BLOCK}`;
  const shebang = /^#!.*(?:\r?\n|$)/.exec(rest);
  if (rest.includes('\0') || (shebang && !/\b(?:sh|bash|dash|zsh|ksh)\b/.test(shebang[0]))) return null;
  const first = shebang ? shebang[0] : '';
  return first + (first && !first.endsWith('\n') ? '\n' : '') + BLOCK + rest.slice(first.length);
}

function removeBlock(hook) {
  return hook.replace(BLOCK_RE, '');
}

// { on, text, images, version, check, checkVersion, installed, home, hook, shared }
async function status(root) {
  const where = await locate(root);
  const config = readConfig(where.home);
  const check = readOr(path.join(where.home, 'comments.json'), '');
  let checkVersion = '';
  try { checkVersion = JSON.parse(check).version || ''; } catch { /* off, or written again when it is refreshed */ }
  return {
    ...where,
    on: !!config,
    text: config ? config.text : true,
    images: config ? config.images : true,
    version: config ? config.version : '',
    check: !!check,
    checkVersion,
    installed: readOr(where.hook, '').includes(BLOCK_START)
  };
}

// Written with LF endings: sh cannot run a script that was checked out with CRLF.
const copy = (from, to) => fs.writeFileSync(to, fs.readFileSync(from, 'utf8').replace(/\r\n/g, '\n'));

function copyCleaner(home) {
  const target = path.join(home, 'cleaner');
  fs.mkdirSync(path.join(target, 'vendor'), { recursive: true });
  for (const f of VENDOR) copy(path.join(SOURCE, 'vendor', f), path.join(target, 'vendor', f));
  copy(path.join(SOURCE, 'devassist_clean.py'), path.join(target, 'devassist_clean.py'));
}

// Adds or updates the hook. `copyFiles(home)` writes what the feature being turned on needs, before the hook can run it.
// `confirmShared(file)` is asked before a hook outside .git is changed. Returns false when that was declined.
async function install(root, copyFiles, confirmShared) {
  const s = await status(root);
  const next = s.installed ? '' : addBlock(readOr(s.hook, ''));
  if (next === null) throw new Error(`the existing hook ${s.hook} is not a shell script. Run "sh .git/devassist/hook.sh" from it yourself, or remove it.`);
  if (!s.installed && s.shared && !(await confirmShared(s.hook))) return false;
  fs.mkdirSync(s.home, { recursive: true });
  copyFiles(s.home);
  copy(path.join(SOURCE, 'hook.sh'), path.join(s.home, 'hook.sh'));
  if (!s.installed) {
    fs.mkdirSync(path.dirname(s.hook), { recursive: true });
    fs.writeFileSync(s.hook, next, { mode: 0o755 });
  }
  return true;
}

// Turns cleaning on (or updates it).
function enable(root, { text, images }, version, confirmShared) {
  return install(root, (home) => {
    copyCleaner(home);
    fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ text, images, version }, null, 2));
  }, confirmShared);
}

// Turns the check for comments on (or updates it). `rules` = comments.hookRules().
function enableCheck(root, rules, version, confirmShared) {
  return install(root, (home) => {
    fs.mkdirSync(path.join(home, 'comments'), { recursive: true });
    copy(CHECK_SCRIPT, path.join(home, 'comments', 'check.py'));
    fs.writeFileSync(path.join(home, 'comments.json'), JSON.stringify({ version, rules }, null, 2));
  }, confirmShared);
}

const disable = (root) => remove(root, ['config.json', 'cleaner', 'last-run.json']);
const disableCheck = (root) => remove(root, ['comments.json', 'comments', 'last-check.json']);

// Removes one feature's files and, when the other one is off too, DevAssist's block and folder. The rest of the hook
// stays; a hook that held nothing else is deleted. A hook shared through the project keeps its block, which does
// nothing without the files in .git.
async function remove(root, files) {
  for (const f of files) fs.rmSync(path.join((await locate(root)).home, f), { recursive: true, force: true });
  const s = await status(root);
  if (s.on || s.check) return s;
  if (s.installed && !s.shared) {
    const rest = removeBlock(readOr(s.hook, ''));
    if (rest.replace(/^#!.*/, '').trim()) fs.writeFileSync(s.hook, rest);
    else fs.unlinkSync(s.hook);
  }
  fs.rmSync(s.home, { recursive: true, force: true });
  return s;
}

// Runs "inspect" or "clean" on the new files. Returns { total, changed, skipped, backup? } or throws.
async function runCleaner(root, command) {
  return runScript(command, { cwd: root });
}

// Cleans pictures in memory. `files`: [{ name, content }]. Returns the same list with `removed`: [{ what, count }], or throws.
async function cleanPictures(files) {
  const input = JSON.stringify(Object.fromEntries(files.map((f) => [f.name, f.content.toString('base64')])));
  const { files: cleaned } = await runScript('pictures', { input });
  if (!Array.isArray(cleaned) || cleaned.length !== files.length || cleaned.some((c, i) => c.name !== files[i].name || !c.content)) throw new Error('the cleaner did not return every picture.');
  return cleaned.map((c) => ({ name: c.name, content: Buffer.from(c.content, 'base64'), removed: c.removed }));
}

async function runScript(command, options) {
  const python = await findPython();
  if (!python) throw new Error('Python 3.10 or later was not found.');
  const script = path.join(SOURCE, 'devassist_clean.py');
  const r = await run(python.cmd, [...python.args, '-I', '-B', '-X', 'utf8', script, command], options);
  let result;
  try {
    result = JSON.parse(r.stdout);
  } catch {
    throw new Error(r.stderr.trim().split('\n').pop() || 'the cleaner did not return a result.');
  }
  if (result.error) throw new Error(result.error);
  return result;
}

module.exports = { findPython, status, enable, disable, enableCheck, disableCheck, runCleaner, cleanPictures, addBlock, removeBlock };
