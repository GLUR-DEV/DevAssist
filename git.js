const { execFile } = require('child_process');
const fs = require('fs');
const path = require('path');

const UNCOMMITTED = 'uncommitted';
const VERSION_TAG_RE = /^v?\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?$/i;
const VERSION_RE = /\bv?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?)/;

function git(cwd, args, extraEnv) {
  return new Promise((resolve, reject) => {
    // GIT_TERMINAL_PROMPT=0: fail instead of hanging if a push needs credentials we can't ask for.
    const env = { ...process.env, GIT_TERMINAL_PROMPT: '0', ...extraEnv };
    execFile('git', args, { cwd, env, maxBuffer: 64 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) return reject(new Error((stderr || err.message).trim()));
      resolve(stdout);
    });
  });
}

// Returns the repo root for `dir`, or null when it is not inside a git repo (or git is missing).
async function findRepoRoot(dir) {
  if (!dir) return null;
  try {
    return (await git(dir, ['rev-parse', '--show-toplevel'])).trim() || null;
  } catch {
    return null;
  }
}

// Every git repository in the workspace: the one each folder belongs to, plus repositories nested up to
// `depth` levels inside it. Returns [{ root, name }]; hidden, node_modules and output folders are skipped.
async function findRepos(folders, depth = 3) {
  const repos = new Map();
  for (const folder of folders) {
    const add = (dir) => {
      const root = path.resolve(dir);
      const key = process.platform === 'win32' ? root.toLowerCase() : root;
      const name = path.relative(path.dirname(folder), root).split(path.sep).join('/');
      if (!repos.has(key)) repos.set(key, { root, name: !name || name.startsWith('..') ? path.basename(root) : name });
    };
    const top = await findRepoRoot(folder);
    if (top) add(top);
    const walk = async (dir, level) => {
      let entries;
      try {
        entries = await fs.promises.readdir(dir, { withFileTypes: true });
      } catch {
        return;
      }
      if (level > 0 && entries.some((e) => e.name === '.git')) add(dir);
      if (level >= depth) return;
      for (const e of entries) {
        if (!e.isDirectory() || e.name.startsWith('.') || e.name === 'node_modules' || e.name === 'output') continue;
        await walk(path.join(dir, e.name), level + 1);
      }
    };
    await walk(folder, 0);
  }
  return [...repos.values()];
}

// Net change from the parent of `oldest` to `newest`. Returns null when `oldest` has no parent.
async function diffRange(root, oldest, newest) {
  try {
    await git(root, ['rev-parse', '--verify', '--quiet', `${oldest}^`]);
  } catch {
    return null;
  }
  return (await git(root, ['diff', '--no-color', `${oldest}^`, newest])).trim();
}

async function currentBranch(root) {
  try {
    return (await git(root, ['rev-parse', '--abbrev-ref', 'HEAD'])).trim();
  } catch {
    return ''; // no commits yet
  }
}

// All commits reachable from HEAD, newest first: [{ hash, short, subject, date }].
async function listCommits(root) {
  let out;
  try {
    out = await git(root, ['log', '--no-color', '--date=short', '--format=%H%x1f%h%x1f%s%x1f%ad%x1e']);
  } catch {
    return []; // no commits yet
  }
  return out
    .split('\x1e')
    .map((r) => r.trim())
    .filter(Boolean)
    .map((r) => {
      const [hash, short, subject, date] = r.split('\x1f');
      return { hash, short, subject: subject || '', date: date || '' };
    });
}

// Diff for a selection: "uncommitted" = `git diff HEAD` (tracked files),
// a commit hash = only the changes made in that commit.
async function diffFor(root, selection) {
  if (selection === UNCOMMITTED) {
    try {
      return (await git(root, ['diff', '--no-color', 'HEAD'])).trim();
    } catch {
      return (await git(root, ['diff', '--no-color', '--cached'])).trim(); // repo with no commits
    }
  }
  return (await git(root, ['show', '--no-color', '--format=', selection])).trim();
}

function versionFromText(text) {
  const m = VERSION_RE.exec(text || '');
  return m ? m[1] : '';
}

function versionFromPackageJson(text) {
  try {
    const v = JSON.parse(text).version;
    return typeof v === 'string' ? v : '';
  } catch {
    return '';
  }
}

// Version for a selection: "vX.Y.Z" in the commit message, else "version" in package.json
// (at that commit, or in the working tree for uncommitted changes).
async function versionFor(root, selection, commits) {
  if (selection === UNCOMMITTED) {
    try {
      return versionFromPackageJson(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
    } catch {
      return '';
    }
  }
  const c = commits.find((x) => x.hash === selection);
  const fromMsg = versionFromText(c && c.subject);
  if (fromMsg) return fromMsg;
  try {
    return versionFromPackageJson(await git(root, ['show', `${selection}:package.json`]));
  } catch {
    return '';
  }
}

// Previous version: the first older commit message with a different vX.Y.Z,
// else the newest semver tag that isn't `current`. '' if none.
async function previousVersion(root, selection, commits, current) {
  const start = selection === UNCOMMITTED ? 0 : commits.findIndex((c) => c.hash === selection) + 1;
  for (let i = Math.max(start, 0); i < commits.length; i++) {
    const v = versionFromText(commits[i].subject);
    if (v && v !== current) return v;
  }
  try {
    const tags = (await git(root, ['tag', '--list', '--sort=-v:refname'])).split('\n').map((t) => t.trim());
    for (const t of tags) {
      const v = t.replace(/^v/i, '');
      if (/^\d+\.\d+\.\d+/.test(v) && v !== current) return v;
    }
  } catch { /* no tags */ }
  return '';
}

// "owner/name" from a GitHub origin remote, '' otherwise.
async function githubRepo(root) {
  try {
    const url = (await git(root, ['config', '--get', 'remote.origin.url'])).trim();
    const m = url.match(/github\.com[:/]([^/]+)\/([^/]+?)(?:\.git)?\/?$/i);
    return m ? `${m[1]}/${m[2]}` : '';
  } catch {
    return '';
  }
}

// HEAD commit and whether it equals its upstream (i.e. has been pushed).
// Returns { hash, branch, remote, ref, pushed }, ref being the remote branch's full name, or null (detached HEAD / no commits / no upstream).
async function pushState(root) {
  try {
    const branch = (await git(root, ['symbolic-ref', '--quiet', '--short', 'HEAD'])).trim();
    const hash = (await git(root, ['rev-parse', 'HEAD'])).trim();
    let remote = '';
    try { remote = (await git(root, ['config', `branch.${branch}.remote`])).trim(); } catch { /* none */ }
    let upstream;
    let ref;
    try {
      upstream = (await git(root, ['rev-parse', '@{u}'])).trim();
      ref = (await git(root, ['rev-parse', '--symbolic-full-name', '@{u}'])).trim();
    } catch {
      if (!remote) remote = 'origin';
      ref = `refs/remotes/${remote}/${branch}`;
      upstream = (await git(root, ['rev-parse', ref])).trim();
    }
    return { hash, branch, remote: remote || 'origin', ref, pushed: upstream === hash };
  } catch {
    return null;
  }
}

// When a push from this clone last moved the remote branch `ref` to `hash`, in seconds since 1970.
// 0 when something else did (pull, fetch, clone), null when git keeps no log of ref changes.
async function pushedAt(root, ref, hash) {
  let entry = '';
  try {
    entry = (await git(root, ['reflog', 'show', '-1', '--no-color', '--date=unix', '--format=%H%x1f%gd%x1f%gs', ref])).trim();
  } catch { /* no log for this ref */ }
  if (entry) {
    const [to, selector, action] = entry.split('\x1f');
    const time = /@\{(\d+)\}$/.exec(selector || '');
    return to === hash && action === 'update by push' && time ? Number(time[1]) : 0;
  }
  try {
    return (await git(root, ['config', '--type=bool', '--get', 'core.logAllRefUpdates'])).trim() === 'false' ? null : 0;
  } catch {
    return 0; // not set (git logs by default) or "always"
  }
}

// Commit a tag points to, or '' if the tag doesn't exist locally.
async function tagTarget(root, tag) {
  try {
    return (await git(root, ['rev-parse', '--verify', '--quiet', `refs/tags/${tag}^{commit}`])).trim();
  } catch {
    return '';
  }
}

// True when a remote branch contains the commit, as far as the last fetch or push knows.
async function isPushed(root, hash) {
  return !!(await git(root, ['branch', '-r', '--contains', hash])).trim();
}

// Tags on the remote as a Map of tag name -> commit.
async function remoteTags(root, remote) {
  const tags = new Map();
  for (const line of (await git(root, ['ls-remote', '--tags', remote])).split('\n')) {
    const m = /^([0-9a-f]+)\s+refs\/tags\/(.+?)(\^\{\})?$/.exec(line.trim());
    if (m && (m[3] || !tags.has(m[2]))) tags.set(m[2], m[1]); // ^{} = the commit an annotated tag points to
  }
  return tags;
}

// Names of the version tags (v1.2.3 or 1.2.3) on a commit: local ones, plus those in `remote` (a remoteTags Map).
async function versionTags(root, hash, remote = new Map()) {
  const names = (await git(root, ['tag', '--points-at', hash])).split('\n').map((t) => t.trim());
  for (const [name, commit] of remote) if (commit === hash) names.push(name);
  return [...new Set(names)].filter((t) => VERSION_TAG_RE.test(t));
}

// Oldest first. A pre-release such as 1.2.0-beta.1 comes before 1.2.0.
function compareVersions(a, b) {
  const [coreA, preA = ''] = a.split(/-(.*)/);
  const [coreB, preB = ''] = b.split(/-(.*)/);
  const x = coreA.split('.').map(Number);
  const y = coreB.split('.').map(Number);
  const core = x[0] - y[0] || x[1] - y[1] || x[2] - y[2];
  if (core || preA === preB) return core;
  if (!preA || !preB) return preA ? -1 : 1;
  return preA.localeCompare(preB, 'en', { numeric: true });
}

const tagVersion = (tag) => tag.replace(/^v/i, '');
const highestTag = (tags) => tags.filter((t) => VERSION_TAG_RE.test(t)).sort((a, b) => compareVersions(tagVersion(a), tagVersion(b))).pop() || '';

// The newest version tag at or before HEAD on the current branch, or ''. Several on one commit: the highest.
async function branchTag(root) {
  let out;
  try {
    out = await git(root, ['log', '--no-color', '--simplify-by-decoration', '--decorate-refs=refs/tags', '--format=%D', 'HEAD']);
  } catch {
    return ''; // no commits yet
  }
  for (const line of out.split('\n')) {
    const tag = highestTag(line.split(', ').filter((n) => n.startsWith('tag: ')).map((n) => n.slice(5).trim()));
    if (tag) return tag;
  }
  return '';
}

// Every version that has a tag in this copy of the repository, on any branch.
async function taggedVersions(root) {
  return new Set((await git(root, ['tag', '--list'])).split('\n').map((t) => t.trim()).filter((t) => VERSION_TAG_RE.test(t)).map(tagVersion));
}

// What the sidebar's version field is filled with: { version, source, tag }, with version '' when nothing was found.
async function filledVersion(root, selection, commits) {
  const tag = selection === UNCOMMITTED ? await branchTag(root) : highestTag(await versionTags(root, selection));
  if (tag) return { version: tagVersion(tag), source: `From tag ${tag}`, tag };
  const version = await versionFor(root, selection, commits);
  if (!VERSION_TAG_RE.test(version)) return { version: '', source: '', tag: '' };
  if (selection === UNCOMMITTED) return { version, source: 'From package.json, because there is no version tag yet', tag: '' };
  const commit = commits.find((c) => c.hash === selection);
  return { version, source: versionFromText(commit && commit.subject) ? 'From the commit message' : 'From package.json in this commit', tag: '' };
}

// Creates an annotated tag on `hash` (unless it already exists locally) and pushes it.
async function createAndPushTag(root, remote, tag, hash, existsLocally) {
  if (!existsLocally) await git(root, ['tag', '-a', tag, '-m', tag, hash]);
  await git(root, ['push', remote, `refs/tags/${tag}`]);
}

// True when `file` (relative to the repo root) has uncommitted changes or is untracked.
async function hasLocalChanges(root, file) {
  return !!(await git(root, ['status', '--porcelain', '--', file])).trim();
}

async function headHash(root) {
  return (await git(root, ['rev-parse', 'HEAD'])).trim();
}

// Commits only `files` (even if other files are staged) and returns the new HEAD hash.
// Returns '' when none of them has changes to commit.
async function commitFiles(root, files, message) {
  await git(root, ['add', '--', ...files]);
  if (!(await git(root, ['diff', '--cached', '--name-only', '--', ...files])).trim()) return '';
  await git(root, ['commit', '-m', message, '--only', '--', ...files]);
  return headHash(root);
}

function commitFile(root, file, message) {
  return commitFiles(root, [file], message);
}

async function pushBranch(root, remote, branch) {
  await git(root, ['push', remote, branch]);
}

// Tracked files as [{ path, size }]. With `ref`: the files in that commit; otherwise the working tree.
async function trackedFiles(root, ref) {
  if (ref) {
    const out = await git(root, ['ls-tree', '-r', '-l', '-z', ref]);
    return out.split('\0').filter(Boolean).map((e) => {
      const tab = e.indexOf('\t');
      const meta = e.slice(0, tab).trim().split(/\s+/);
      return { type: meta[1], size: Number(meta[3]) || 0, path: e.slice(tab + 1) };
    }).filter((f) => f.type === 'blob').map((f) => ({ path: f.path, size: f.size }));
  }
  const out = await git(root, ['ls-files', '-z']);
  const files = [];
  for (const p of out.split('\0').filter(Boolean)) {
    try {
      const st = fs.statSync(path.join(root, p));
      if (st.isFile()) files.push({ path: p, size: st.size });
    } catch { /* deleted but still tracked */ }
  }
  return files;
}

// File contents at `ref` (a commit), or from the working tree when `ref` is falsy.
async function readFileAt(root, ref, file) {
  if (ref) return git(root, ['show', `${ref}:${file}`]);
  return fs.readFileSync(path.join(root, file), 'utf8');
}

// Size of everything not yet pushed, like `git diff --shortstat <upstream>` plus brand-new untracked
// files: files changed, how many were added / deleted, and insertions / deletions (an untracked text
// file counts all its lines as insertions). Falls back to HEAD when the branch has no upstream.
// Returns null when git can't say (e.g. no commits yet).
async function changesSincePush(root) {
  let base = 'HEAD';
  let label = 'HEAD (no upstream)';
  try {
    const up = (await git(root, ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}'])).trim();
    if (up) { base = up; label = up; }
  } catch { /* no upstream configured */ }

  let status, stat;
  try {
    status = await git(root, ['diff', '--name-status', '--no-renames', base]);
    stat = (await git(root, ['diff', '--shortstat', '--no-renames', base])).trim();
  } catch {
    return null;
  }
  let files = 0, added = 0, deleted = 0;
  for (const line of status.split('\n')) {
    if (!line.trim()) continue;
    files++;
    if (line[0] === 'A') added++;
    else if (line[0] === 'D') deleted++;
  }
  const num = (re) => { const m = re.exec(stat); return m ? Number(m[1]) : 0; };
  let insertions = num(/(\d+) insertions?\(\+\)/);
  const deletions = num(/(\d+) deletions?\(-\)/);

  // Brand-new files git doesn't track yet (respecting .gitignore).
  try {
    const untracked = (await git(root, ['ls-files', '--others', '--exclude-standard', '-z'])).split('\0').filter(Boolean);
    files += untracked.length;
    added += untracked.length;
    if (untracked.length <= 2000) {
      for (const f of untracked) {
        try {
          const full = path.join(root, f);
          if (fs.statSync(full).size > 2 * 1024 * 1024) continue;
          const text = fs.readFileSync(full, 'utf8');
          if (!text || text.includes('\0')) continue;
          insertions += text.split('\n').length - (text.endsWith('\n') ? 1 : 0);
        } catch { /* unreadable: still counted as a file */ }
      }
    }
  } catch { /* leave untracked files out */ }

  return { base: label, files, added, deleted, insertions, deletions };
}

module.exports = {
  git,
  findRepos, diffRange, changesSincePush, commitFiles, trackedFiles, readFileAt, hasLocalChanges, headHash, commitFile, pushBranch,
  compareVersions, branchTag, taggedVersions, filledVersion,
  pushState, tagTarget, isPushed, pushedAt, remoteTags, versionTags, createAndPushTag,
  UNCOMMITTED, findRepoRoot, currentBranch, listCommits, diffFor, versionFromText, versionFor, previousVersion, githubRepo
};
