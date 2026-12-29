const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

// Runs prompts through the locally installed Claude Code CLI in non-interactive mode, so they use the
// Claude account the person signed into with Claude Code. DevAssist never reads or stores its credentials.

const EXE = process.platform === 'win32' ? 'claude.exe' : 'claude';
const RUN_TIMEOUT = 10 * 60 * 1000;
const STATUS_TIMEOUT = 30 * 1000;
const SYSTEM_PROMPT = "Follow the user's instructions exactly. Reply with only what they ask for.";
// Any of these would switch Claude Code away from the subscription sign-in (and could bill an API account).
const AUTH_ENV = ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX', 'CLAUDE_CODE_USE_FOUNDRY'];

const isFile = (p) => {
  try {
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
};

// Looks in: the path set in Settings, the native installer's folder, PATH (including an npm install),
// then the copy bundled with the Claude Code VS Code extension. Returns '' when none is found.
// `extensionDir` is that extension's folder, or '' when it isn't installed.
function findClaude(configured, extensionDir) {
  const custom = String(configured || '').trim().replace(/^"(.*)"$/, '$1');
  if (custom) return isFile(custom) ? custom : ''; // an explicit path is never silently replaced
  const dirs = [path.join(os.homedir(), '.local', 'bin'), ...String(process.env.PATH || '').split(path.delimiter)];
  for (const dir of dirs.filter(Boolean)) {
    const direct = path.join(dir, EXE);
    if (isFile(direct)) return direct;
    // npm puts claude.cmd on PATH, which can't be spawned directly; use the program inside the package.
    const npm = path.join(dir, 'node_modules', '@anthropic-ai', 'claude-code', 'bin', EXE);
    if (isFile(npm)) return npm;
  }
  if (extensionDir) {
    const bundled = path.join(extensionDir, 'resources', 'native-binary', EXE);
    if (isFile(bundled)) return bundled;
  }
  return '';
}

function cleanEnv() {
  const env = { ...process.env };
  for (const name of AUTH_ENV) delete env[name];
  return env;
}

// Starts Claude Code, writes `input` to stdin and resolves with { code, stdout, stderr }.
function run(exe, args, { input, token, timeout }) {
  return new Promise((resolve, reject) => {
    if (token && token.isCancellationRequested) return reject(new Error('Cancelled.'));
    // cwd is the temp folder so no project's CLAUDE.md or settings are picked up.
    const child = spawn(exe, args, { cwd: os.tmpdir(), env: cleanEnv(), windowsHide: true });
    let stdout = '';
    let stderr = '';
    let stopped = '';
    const stop = (why) => {
      stopped = why;
      child.kill();
    };
    const timer = setTimeout(() => stop('Claude Code took too long and was stopped.'), timeout);
    if (token) token.onCancellationRequested(() => stop('Cancelled.'));
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (c) => (stdout += c));
    child.stderr.on('data', (c) => (stderr += c));
    child.on('error', (err) => {
      clearTimeout(timer);
      reject(new Error(`Could not start Claude Code: ${err.message}`));
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (stopped) reject(new Error(stopped));
      else resolve({ code, stdout, stderr });
    });
    child.stdin.on('error', () => {}); // the process exited early; 'close' reports why
    child.stdin.end(input || '');
  });
}

// { loggedIn, authMethod, subscriptionType } from `claude auth status`. Other fields are not kept.
async function authStatus(exe) {
  const r = await run(exe, ['auth', 'status', '--json'], { timeout: STATUS_TIMEOUT });
  let json;
  try {
    json = JSON.parse(r.stdout);
  } catch {
    throw new Error((r.stderr || r.stdout).trim().slice(0, 300) || 'could not read the sign-in status');
  }
  return { loggedIn: !!json.loggedIn, authMethod: String(json.authMethod || ''), subscriptionType: String(json.subscriptionType || '') };
}

// Sends one prompt and returns the reply text. The prompt goes over stdin because it can be megabytes.
// `images` are WebP pictures as base64, shown after the prompt. Temperature can't be set through Claude Code.
async function generate({ claudePath, model, prompt, token, images = [], timeout = RUN_TIMEOUT }) {
  if (!claudePath) throw new Error('Claude Code was not found. Set its path in DevAssist Settings.');
  const args = [
    '-p',
    '--model', model,
    ...(images.length ? ['--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose'] : ['--output-format', 'json']),
    '--tools', '', // text only: it can't read, edit or run anything
    '--safe-mode', // no CLAUDE.md, hooks, plugins or MCP servers
    '--strict-mcp-config',
    '--no-session-persistence',
    '--system-prompt', SYSTEM_PROMPT
  ];
  const content = [{ type: 'text', text: prompt }, ...images.map((data) => ({ type: 'image', source: { type: 'base64', media_type: 'image/webp', data } }))];
  const input = images.length ? JSON.stringify({ type: 'user', message: { role: 'user', content } }) + '\n' : prompt;
  const r = await run(claudePath, args, { input, token, timeout });
  let json;
  try {
    const parsed = JSON.parse(images.length ? `[${r.stdout.trim().split('\n').join(',')}]` : r.stdout); // one message per line with images
    json = Array.isArray(parsed) ? parsed.find((m) => m.type === 'result') : parsed;
  } catch {
    json = null;
  }
  if (!json) {
    throw new Error((r.stderr || r.stdout).trim().slice(0, 500) || `Claude Code exited with code ${r.code}.`);
  }
  if (json.is_error || r.code !== 0) throw new Error(String(json.result || json.subtype || `Claude Code exited with code ${r.code}.`));
  if (!json.result) throw new Error('The model returned no text.');
  return String(json.result);
}

module.exports = { findClaude, authStatus, generate, AUTH_ENV };
