const { execFile } = require('child_process');
const fs = require('fs');
const path = require('path');

const UNCOMMITTED = 'uncommitted';
const VERSION_RE = /\bv?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?)/;

function git(cwd, args) {
  return new Promise((resolve, reject) => {
    // GIT_TERMINAL_PROMPT=0: fail instead of hanging if a push needs credentials we can't ask for.
    const env = { ...process.env, GIT_TERMINAL_PROMPT: '0' };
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

async function currentBranch(root) {
  try {
    return (await git(root, ['rev-parse', '--abbrev-ref', 'HEAD'])).trim();
  } catch {
    return ''; // no commits yet
  }
}

// All commits reachable from HEAD, newest first: [{ hash, short, subject }].
async function listCommits(root) {
  let out;
  try {
    out = await git(root, ['log', '--no-color', '--format=%H%x1f%h%x1f%s%x1e']);
  } catch {
    return []; // no commits yet
  }
  return out
    .split('\x1e')
    .map((r) => r.trim())
    .filter(Boolean)
    .map((r) => {
      const [hash, short, subject] = r.split('\x1f');
      return { hash, short, subject: subject || '' };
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
// Returns { hash, branch, remote, pushed } or null (detached HEAD / no commits / no upstream).
async function pushState(root) {
  try {
    const branch = (await git(root, ['symbolic-ref', '--quiet', '--short', 'HEAD'])).trim();
    const hash = (await git(root, ['rev-parse', 'HEAD'])).trim();
    let remote = '';
    try { remote = (await git(root, ['config', `branch.${branch}.remote`])).trim(); } catch { /* none */ }
    let upstream;
    try {
      upstream = (await git(root, ['rev-parse', '@{u}'])).trim();
    } catch {
      if (!remote) remote = 'origin';
      upstream = (await git(root, ['rev-parse', `refs/remotes/${remote}/${branch}`])).trim();
    }
    return { hash, branch, remote: remote || 'origin', pushed: upstream === hash };
  } catch {
    return null;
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

async function remoteHasTag(root, remote, tag) {
  return !!(await git(root, ['ls-remote', '--tags', remote, `refs/tags/${tag}`])).trim();
}

// Creates an annotated tag on `hash` (unless it already exists locally) and pushes it.
async function createAndPushTag(root, remote, tag, hash, existsLocally) {
  if (!existsLocally) await git(root, ['tag', '-a', tag, '-m', tag, hash]);
  await git(root, ['push', remote, `refs/tags/${tag}`]);
}

module.exports = {
  pushState, tagTarget, remoteHasTag, createAndPushTag,
  UNCOMMITTED, findRepoRoot, currentBranch, listCommits, diffFor, versionFor, previousVersion, githubRepo
};
