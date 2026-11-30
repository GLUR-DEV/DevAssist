const { execFile } = require('child_process');
const fs = require('fs');
const path = require('path');

// Diff scopes the user can pick in Settings.
//   uncommittedNoUntracked: `git diff HEAD`                  (tracked files only)
//   uncommitted:            `git diff HEAD` + untracked files
//   branch:                 `git diff <base>` + untracked    (branch commits + uncommitted)
const SCOPES = ['uncommittedNoUntracked', 'uncommitted', 'branch'];
const MAX_UNTRACKED_FILE = 200 * 1024; // skip single untracked files bigger than this

function git(cwd, args) {
  return new Promise((resolve, reject) => {
    execFile('git', args, { cwd, maxBuffer: 64 * 1024 * 1024 }, (err, stdout, stderr) => {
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

async function untrackedAsDiff(root) {
  const out = await git(root, ['ls-files', '--others', '--exclude-standard', '-z']);
  const files = out.split('\0').filter(Boolean);
  let text = '';
  for (const f of files) {
    const full = path.join(root, f);
    let buf;
    try {
      const st = fs.statSync(full);
      if (!st.isFile()) continue;
      if (st.size > MAX_UNTRACKED_FILE) {
        text += `\n# New file (not shown, too large): ${f}\n`;
        continue;
      }
      buf = fs.readFileSync(full);
    } catch {
      continue;
    }
    if (buf.includes(0)) {
      text += `\n# New binary file: ${f}\n`;
      continue;
    }
    const lines = buf.toString('utf8').replace(/\r?\n$/, '').split(/\r?\n/);
    text += `\ndiff --git a/${f} b/${f}\nnew file\n--- /dev/null\n+++ b/${f}\n` +
      lines.map((l) => '+' + l).join('\n') + '\n';
  }
  return { text, count: files.length };
}

// Captures the changes for the given scope.
// Returns { inRepo, root, branch, base, scope, diff, files } — diff is '' when nothing changed.
async function captureChanges(dir, { scope, baseBranch }) {
  const root = await findRepoRoot(dir);
  if (!root) return { inRepo: false };
  if (!SCOPES.includes(scope)) scope = 'uncommittedNoUntracked';

  let branch = '';
  try { branch = (await git(root, ['rev-parse', '--abbrev-ref', 'HEAD'])).trim(); } catch { /* no commits */ }

  const base = scope === 'branch' ? baseBranch : 'HEAD';
  if (scope === 'branch') {
    try {
      await git(root, ['rev-parse', '--verify', '--quiet', baseBranch + '^{commit}']);
    } catch {
      throw new Error(`Base branch "${baseBranch}" was not found in this repository.`);
    }
  }

  let diff = await git(root, ['diff', '--no-color', base]);
  const stat = (await git(root, ['diff', '--name-only', base])).split('\n').filter(Boolean);
  let files = stat.length;
  if (scope !== 'uncommittedNoUntracked') {
    const u = await untrackedAsDiff(root);
    diff += u.text;
    files += u.count;
  }
  return { inRepo: true, root, branch, base, scope, diff: diff.trim(), files };
}

// Latest semver tag (vX.Y.Z or X.Y.Z) that isn't `current`, without the leading v. '' if none.
async function previousVersion(root, current) {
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
    const url = (await git(root, ['remote', 'get-url', 'origin'])).trim();
    const m = url.match(/github\.com[:/]([^/]+)\/([^/]+?)(?:\.git)?\/?$/i);
    return m ? `${m[1]}/${m[2]}` : '';
  } catch {
    return '';
  }
}

module.exports = { SCOPES, findRepoRoot, captureChanges, previousVersion, githubRepo };
