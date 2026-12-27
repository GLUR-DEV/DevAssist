const { spawn, execFile } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const net = require('net');
const os = require('os');
const path = require('path');
const { get } = require('./profile');
const { git } = require('./git');
const { pool } = require('./portfolio');
const { SIZES, KEYS, launch, removeDir } = require('./browser');
const { WIDTH, HEIGHT, readDiagram, readCheck, drawSide, readFonts } = require('./diagrams');

// Before and after pictures for portfolio highlights. A change with nothing to see gets a diagram from `diagrams.js`. Old versions are copied out of git into a temporary folder and run
// on this computer, the model says what to photograph from a fixed list of steps, and `browser.js` takes the pictures.
// How to run a project is described in its .devassist/screenshots.json. The format is in the README.

const SETUP_FILE = '.devassist/screenshots.json';
const OUTLINE_MAX = 90; // lines per page
const DIFF_MAX = 15 * 1024; // characters of code sent with each highlight
const CHANGELOG_MAX = 12 * 1024;
const DATA_MAX = 8 * 1024; // characters of each piece of data the pages load
const DATA_TOTAL = 24 * 1024;
const MAX_STEPS = 12;
const MAX_TRIES = 3; // at a plan, each corrected by the model after looking at the last
const REASON_MAX = 300;
const NOT_CHECKED = 'the model did not finish checking it.';
const ALT_MAX = 200;
const FILLED_MIN = 0.012; // share of a picture's squares that have something in them. Less counts as blank
const SAME_MAX = 0.002; // share of changed pixels in a pair. Less counts as no visible change
const CARD_WIDTH = 1600;
const LOOK_WIDTH = 1000;
const CLOSE_UP_MIN = 560; // CSS pixels, so a small button still has something around it
const RATIO = 16 / 10;
const FILE_MAX = 3 * 1024 * 1024; // the admin's limit
const READY_TIMEOUT = 90 * 1000;
const BUILD_TIMEOUT = 5 * 60 * 1000;
// Shown to the person who reviews the draft, never published
const DIAGRAM_NOTES = {
  changelog: 'This diagram was made from the changelog only, because the code of this version could not be found. Check it carefully.',
  guess: 'This diagram was made from the changelog and from code found by a text search. Check it carefully.'
};
const PHONE = /\b(phones?|mobile|narrow|small(er)? screens?|touch)\b/i;
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp',
  '.gif': 'image/gif', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.woff': 'font/woff', '.txt': 'text/plain; charset=utf-8', '.mp4': 'video/mp4'
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const isObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const line = (v) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : '');

/* ------------------------------ Set-up file ----------------------------- */
// The checked contents of the set-up file, or null when the project has none. Throws a plain message when it is wrong.
function readSetup(root) {
  let text;
  try {
    text = fs.readFileSync(path.join(root, SETUP_FILE), 'utf8');
  } catch {
    return null;
  }
  const bad = (what) => { throw new Error(`${SETUP_FILE}: ${what}`); };
  let s;
  try { s = JSON.parse(text); } catch (err) { bad(`it is not valid JSON (${err.message}).`); }
  if (!isObject(s) || !['static', 'app'].includes(s.type)) bad('"type" must be "static" or "app".');
  const list = (key, test, what) => {
    const v = s[key] === undefined ? [] : s[key];
    if (!Array.isArray(v) || !v.every(test)) bad(`"${key}" must be a list of ${what}.`);
    return v;
  };
  const isCommand = (c) => Array.isArray(c) && c.length > 0 && c.every((a) => typeof a === 'string');
  const setup = {
    type: s.type,
    pages: list('pages', (p) => isObject(p) && /^\//.test(p.path) && typeof p.about === 'string', '{ "path": "/…", "about": "…" }'),
    hosts: list('allowHosts', (h) => /^[a-z0-9.-]+$/.test(h), 'host names'),
    hide: s.placeholder ? String(s.placeholder) : '',
    sampleData: s.sampleData === true,
    commands: ''
  };
  if (!setup.pages.length) bad('"pages" needs at least one page.');
  try { new RegExp(setup.hide); } catch { bad('"placeholder" is not a valid regular expression.'); }
  if (s.type === 'static') {
    setup.folders = list('folders', (f) => typeof f === 'string', 'folder names');
    setup.rewrite = s.rewrite === undefined ? {} : s.rewrite;
    setup.api = s.api === undefined ? {} : s.api;
    setup.replace = s.replace === undefined ? {} : s.replace;
    if (!isObject(setup.rewrite) || !Object.values(setup.rewrite).every((v) => /^\//.test(v))) bad('"rewrite" must map a path to a file, like { "/about": "/about.html" }.');
    if (!isObject(setup.api) || !Object.entries(setup.api).every(([k, v]) => /^\/.*\/$/.test(k) && /^https:\/\/[a-z0-9.-]+$/.test(v))) bad('"api" must map a path to a website, like { "/api/": "https://example.com" }.');
    if (!isObject(setup.replace) || !Object.entries(setup.replace).every(([k, v]) => k && typeof v === 'string')) bad('"replace" must map text in the files to other text.');
    if (!setup.folders.length) setup.folders = ['.'];
    return setup;
  }
  setup.build = list('build', isCommand, 'commands, each a list of words');
  setup.start = s.start;
  setup.startIn = s.startIn || '.';
  setup.env = s.env === undefined ? {} : s.env;
  setup.ready = s.ready || '/';
  setup.requests = list('requests', (r) => isObject(r) && /^\//.test(r.path), '{ "method", "path", "body" }');
  if (!isCommand(setup.start) || !JSON.stringify([setup.start, setup.env]).includes('{port}')) bad('"start" must be a command as a list of words, and "{port}" must be in it or in "env".');
  if (typeof setup.startIn !== 'string' || path.isAbsolute(setup.startIn) || setup.startIn.split(/[\\/]/).includes('..')) bad('"startIn" must be a folder inside the project.');
  if (!isObject(setup.env) || !Object.values(setup.env).every((v) => typeof v === 'string')) bad('"env" must map names to text.');
  setup.commands = [...setup.build, setup.start].map((c) => c.join(' ')).join('\n');
  return setup;
}

// Changes when anything in .devassist/ does, so the person is asked again before new commands run.
function setupHash(root) {
  const hash = crypto.createHash('sha256');
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) walk(full);
      else if (e.isFile()) hash.update(`${path.relative(root, full)}\0`).update(fs.readFileSync(full)).update('\0');
    }
  };
  walk(path.join(root, path.dirname(SETUP_FILE)));
  return hash.digest('hex');
}

/* ----------------------------- Old versions ----------------------------- */
// Copies one commit's files to `dir`. A separate index is used, so the person's files, index and branch are not touched.
async function exportCommit(root, commit, dir) {
  fs.mkdirSync(dir, { recursive: true });
  const env = { GIT_INDEX_FILE: `${dir}.index` };
  await git(root, ['read-tree', commit], env);
  await git(root, ['-c', 'core.longpaths=true', 'checkout-index', '--all', '--force', `--prefix=${dir.split(path.sep).join('/')}/`], env);
}

// A small web server for one copied version. Only GET is answered. `api` paths are read from the live website, once each.
function serveStatic(dir, setup, cache) {
  const base = setup.folders.map((f) => path.resolve(dir, f)).find((d) => (d === dir || d.startsWith(dir + path.sep)) && fs.existsSync(path.join(d, 'index.html')));
  if (!base) throw new Error(`none of the folders ${setup.folders.join(', ')} has an index.html in this version.`);
  const state = { apiDown: false };
  const server = http.createServer(async (req, res) => {
    const reply = (code, type, body) => { res.writeHead(code, { 'content-type': type, 'cache-control': 'no-store' }); res.end(body); };
    try {
      const { pathname } = new URL(req.url, 'http://127.0.0.1');
      const api = Object.keys(setup.api).find((p) => pathname.startsWith(p));
      if (req.method !== 'GET' && req.method !== 'HEAD') return reply(503, 'application/json', '{"ok":false}');
      if (api) {
        if (state.apiDown) return reply(503, 'application/json', '{"ok":false}');
        const url = setup.api[api] + pathname;
        if (!cache.has(url)) cache.set(url, get(url));
        const r = await cache.get(url);
        return reply(r.status, r.headers['content-type'] || 'application/json', r.body);
      }
      const name = decodeURIComponent(setup.rewrite[pathname] || (pathname.endsWith('/') ? `${pathname}index.html` : pathname));
      const file = path.resolve(base, `.${name}`);
      if (!file.startsWith(base + path.sep) || !fs.statSync(file).isFile()) throw new Error('not found');
      const type = TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream';
      let body = fs.readFileSync(file);
      if (/^text\//.test(type)) body = Object.entries(setup.replace).reduce((text, [from, to]) => text.split(from).join(to), body.toString('utf8'));
      reply(200, type, body);
    } catch {
      reply(404, 'text/plain', 'Not found');
    }
  });
  return new Promise((resolve, reject) => {
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => resolve({
      origin: `http://127.0.0.1:${server.address().port}`,
      setApiDown: (v) => { state.apiDown = v; },
      close: async () => { server.close(); if (server.closeAllConnections) server.closeAllConnections(); } // Node 18.2+
    }));
  });
}

const freePort = () => new Promise((resolve, reject) => {
  const s = net.createServer().on('error', reject);
  s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); });
});

function stopTree(child) {
  if (child.exitCode !== null || !child.pid) return Promise.resolve();
  if (process.platform !== 'win32') {
    try { process.kill(-child.pid, 'SIGKILL'); } catch { /* already gone */ }
    return Promise.resolve();
  }
  return new Promise((resolve) => execFile('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true }, () => resolve()));
}

// Runs one command. Resolves { child, output(), done }, where `done` resolves with the exit code.
function startCommand(words, cwd, env) {
  const child = spawn(words[0], words.slice(1), { cwd, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], detached: process.platform !== 'win32' });
  let text = '';
  const add = (d) => { text = (text + d).slice(-20000); };
  child.stdout.on('data', add);
  child.stderr.on('data', add);
  const done = new Promise((resolve) => {
    child.on('error', (err) => { add(err.message); resolve(-1); });
    child.on('exit', (code) => resolve(code));
  });
  const output = () => { // the line that says what went wrong, else the end
    const lines = text.trim().split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    return (lines.find((l) => /exception|\berror\b/i.test(l)) || lines.slice(-3).join(' ')).slice(0, 200);
  };
  return { child, done, output };
}

// The environment an old version runs in. Its settings and home folders point at `home`, so it can't find secrets saved
// on this computer (such as .NET user secrets), and its web requests go to an address where nothing answers.
function hiddenEnv(home, extra) {
  const env = {};
  for (const [name, value] of Object.entries(process.env)) {
    if (/^(SystemRoot|windir|SystemDrive|ComSpec|PATH|PATHEXT|NUMBER_OF_PROCESSORS|PROCESSOR_ARCHITECTURE|OS|ProgramFiles|ProgramFiles\(x86\)|ProgramW6432|ProgramData|DOTNET_ROOT|LANG)$/i.test(name)) env[name] = value;
  }
  for (const name of ['HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'TEMP', 'TMP', 'TMPDIR']) env[name] = home;
  for (const name of ['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY']) env[name] = env[name.toLowerCase()] = 'http://127.0.0.1:9';
  env.NO_PROXY = env.no_proxy = '127.0.0.1,localhost';
  return { ...env, DOTNET_CLI_TELEMETRY_OPTOUT: '1', DOTNET_NOLOGO: '1', ...extra };
}

async function buildApp(dir, setup) {
  for (const command of setup.build) {
    const run = startCommand(command, dir, { ...process.env, MSBUILDDISABLENODEREUSE: '1' }); // the normal environment: a build needs its package folders
    const code = await Promise.race([run.done, sleep(BUILD_TIMEOUT).then(() => 'late')]);
    if (code !== 0) {
      await stopTree(run.child);
      throw new Error(code === 'late' ? 'building this version took too long.' : `this version does not build: ${run.output()}`);
    }
  }
}

// Starts a built version with a data folder of its own and sends it the made-up data.
async function startApp(dir, setup, setupDir, work) {
  const home = fs.mkdtempSync(path.join(work, 'run-'));
  const port = await freePort();
  const fill = (s) => s.replace(/\{port\}/g, port).replace(/\{data\}/g, home).replace(/\{setup\}/g, setupDir);
  const env = Object.fromEntries(Object.entries(setup.env).map(([k, v]) => [k, fill(v)]));
  const run = startCommand(setup.start.map(fill), path.join(dir, setup.startIn), hiddenEnv(home, env));
  const origin = `http://127.0.0.1:${port}`;
  const close = async () => { await stopTree(run.child); await removeDir(home); };
  try {
    let ended = false;
    run.done.then(() => { ended = true; });
    for (const end = Date.now() + READY_TIMEOUT; ; await sleep(200)) {
      if (ended) throw new Error(`this version stopped while starting: ${run.output()}`);
      if (Date.now() > end) throw new Error('this version did not start in time.');
      const code = await request(origin + setup.ready, 'GET').catch(() => 0);
      if (code && code < 500) break;
    }
    for (const r of setup.requests) {
      const code = await request(origin + r.path, r.method || 'POST', r.body);
      if (code >= 400) throw new Error(`the made-up data was not accepted (${r.path} answered HTTP ${code}).`);
    }
  } catch (err) {
    await close();
    throw err;
  }
  return { origin, setApiDown() {}, close };
}

function request(url, method, body) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? undefined : JSON.stringify(body);
    const req = http.request(url, { method, headers: data ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data) } : {} }, (res) => {
      res.resume();
      res.on('end', () => resolve(res.statusCode));
    });
    req.setTimeout(30000, () => req.destroy(new Error('no answer')));
    req.on('error', reject);
    req.end(data);
  });
}

/* --------------------------------- Plans -------------------------------- */
// The model's plan, checked. Returns { value, problems } like the readers in portfolio.js.
//   value: { show: false, visible, reason } | { show: true, size, before: side | null, after: side }
//   side:  { page, apiDown, placeholder, steps, focus: { selector, text }, alt }
function readPlan(json, { hasBefore, canFail }) {
  if (!isObject(json)) return { value: null, problems: ['It is not a valid JSON object.'] };
  if (json.show !== true) return { value: { show: false, visible: json.visible === true, reason: line(json.reason).slice(0, REASON_MAX) || 'the change cannot be seen on screen.' }, problems: [] };
  const problems = [];
  const target = (name, v) => {
    const t = { selector: line(v && v.selector), text: line(v && v.text) };
    if (!t.selector && !t.text) problems.push(`${name}: give a "selector", a "text", or both.`);
    return t;
  };
  const side = (name, v) => {
    if (!isObject(v)) { problems.push(`"${name}" is missing.`); return null; }
    if (!/^\/(?!\/)/.test(v.page || '')) problems.push(`${name}: "page" must be a path that starts with "/".`);
    if (v.apiDown === true && !canFail) problems.push(`${name}: "apiDown" is not available for this project.`);
    const steps = (Array.isArray(v.steps) ? v.steps : []).filter(isObject).map((s, i) => {
      const at = `${name}, step ${i + 1}`;
      switch (s.do) {
        case 'open':
          if (!/^\/(?!\/)/.test(s.page || '')) problems.push(`${at}: "page" must be a path that starts with "/".`);
          return { do: 'open', page: String(s.page) };
        case 'click': case 'hover': case 'scrollTo':
          return { do: s.do, ...target(at, s) };
        case 'type':
          if (!line(s.value) || s.value.length > 200) problems.push(`${at}: "value" must be 1 to 200 characters.`);
          return { do: 'type', ...target(at, s), value: String(s.value) };
        case 'press':
          if (!Object.prototype.hasOwnProperty.call(KEYS, s.key)) problems.push(`${at}: "key" must be one of ${Object.keys(KEYS).join(', ')}.`);
          return { do: 'press', key: s.key };
        case 'scrollBy':
          if (!Number.isFinite(s.pixels)) problems.push(`${at}: "pixels" must be a number.`);
          return { do: 'scrollBy', pixels: s.pixels };
        default:
          problems.push(`${at}: "do" must be open, click, hover, type, press, scrollTo or scrollBy.`);
          return null;
      }
    });
    if (steps.length > MAX_STEPS) problems.push(`${name}: use at most ${MAX_STEPS} steps.`);
    const alt = line(v.alt);
    if (!alt || alt.length > ALT_MAX) problems.push(`${name}: "alt" must be 1 to ${ALT_MAX} characters.`);
    return { page: String(v.page), apiDown: v.apiDown === true, placeholder: name === 'before' && v.placeholder === true, steps, focus: target(`${name}, focus`, v.focus), alt: alt.slice(0, ALT_MAX) };
  };
  if (!Object.prototype.hasOwnProperty.call(SIZES, json.size)) problems.push('"size" must be "desktop" or "phone".');
  const value = { show: true, size: json.size, before: hasBefore && json.before ? side('before', json.before) : null, after: side('after', json.after) };
  return { value: problems.length ? null : value, problems };
}

// The model's verdict on the pictures: { ok: true, before, after } with the final descriptions, or { ok: false, problem, plan }.
function readLook(json, options) {
  if (!isObject(json) || typeof json.ok !== 'boolean') return { value: null, problems: ['It is not a JSON object with "ok": true or false.'] };
  if (json.ok) {
    const alt = (v) => line(v).slice(0, ALT_MAX);
    return { value: { ok: true, before: alt(json.beforeAlt), after: alt(json.afterAlt) }, problems: [] };
  }
  const plan = json.plan ? readPlan(json.plan, options) : { value: null, problems: [] };
  return { value: { ok: false, problem: line(json.problem).slice(0, REASON_MAX) || 'the pictures do not show the change.', plan: plan.value }, problems: plan.problems };
}

// What the pages are filled with, so the model can choose an item that shows the difference. `loaded`: [{ name, text }].
function dataSection(loaded) {
  let out = '';
  for (const { name, text } of loaded.sort((a, b) => a.name.length - b.name.length)) { // lists come before single items
    const part = `\n### ${name}\n${text.length > DATA_MAX ? `${text.slice(0, DATA_MAX)}…` : text}\n`;
    if (out.length + part.length <= DATA_TOTAL) out += part;
  }
  return out && `\n## Data the pages load\n${out}`;
}

const highlightSection = (job, before) =>
  `\n## Highlight\nVersion: ${job.version}\nTitle: ${job.title}\nProblem: ${job.problem}\nFix: ${job.fix}\n${job.result ? `Result: ${job.result}\n` : ''}` +
  `Before: ${before ? `the version before it${job.beforeVersion ? `, ${job.beforeVersion}` : ''}` : 'there is no earlier version, so "before" must be null'}\n`;

const diffSection = (job) => (job.diff ? `\n## Code changes\n=====BEGIN DIFF=====\n${job.diff.slice(0, DIFF_MAX)}\n=====END DIFF=====\n` : '');

function planPrompt(preset, job, setup, outlines, loaded) {
  const { before, after } = outlines;
  let out = `${preset}\n\n## Pages\n${setup.pages.map((p) => `- ${p.path}: ${p.about}`).join('\n')}\n` +
    `"apiDown" is ${setup.type === 'static' && Object.keys(setup.api).length ? 'available' : 'not available'}.\n` +
    (setup.sampleData ? 'The app is filled with made-up data.\n' : '') + highlightSection(job, before);
  const asked = [job.kind === 'screenshot' && 'A picture of the app itself, not a diagram.', job.note].filter(Boolean).join('\n');
  if (asked) out += `\n## Asked for by the developer\n${asked}\n`;
  if (job.lastPlan && job.lastPlan.show) out += `\n## The plan of the pictures being replaced\n${JSON.stringify(job.lastPlan)}\n`;
  for (const [name, pages] of [['Before', before], ['After', after]]) {
    if (!pages) continue;
    out += `\n## ${name}: what is on each page\n`;
    for (const p of pages) {
      const same = name === 'After' && before && before.some((b) => b.title === p.title && b.text === p.text);
      out += `\n### ${p.title}\n${same ? '(Exactly the same as before.)' : p.text}\n`;
    }
  }
  return `${out}${dataSection(loaded)}${diffSection(job)}\n## Your task now\nReply with the JSON object only.`;
}

// `missing`: why no screenshot could be tried, or ''.
function diagramContext(job, missing) {
  const seen = job.kind === 'diagram' ? 'The developer asked for a diagram, so draw one.'
    : missing ? 'Not known. Decide this first.' : 'No. This was already decided.';
  let out = `\n\n## Can the change be seen on a screen?\n${seen}\n${highlightSection(job, !!job.beforeVersion)}`;
  if (job.note) out += `\n## Asked for by the developer\n${job.note}\n`;
  if (job.lastPlan && job.lastPlan.draw) out += `\n## The diagram being replaced\n${JSON.stringify(job.lastPlan)}\n`;
  if (job.changelog) out += `\n## Changelog\n=====BEGIN CHANGELOG=====\n${job.changelog.slice(0, CHANGELOG_MAX)}\n=====END CHANGELOG=====\n`;
  if (job.evidence === 'guess') out += '\nThese code changes were found by a text search. Use only what clearly belongs to the changelog.\n';
  return `${out}${diffSection(job) || '\nThe code changes are not available. Use only what the changelog states.\n'}\n## Your task now\nReply with the JSON object only.`;
}

const checkPrompt = (preset, context, plan, problem, shown) =>
  `${preset}\n\n## The diagram\n${JSON.stringify(plan)}\n\n## Result\n${problem ? `It can't be used: ${problem}` : 'It was drawn, and all text fits.'}\n` +
  `${shown.length ? `Attached, in this order: ${shown.join(', ')}.` : 'No pictures are attached.'}\n\n## What it was made from${context}`;

const lookPrompt = (preset, context, plan, problem, shown) =>
  `${preset}\n\n## The plan that was used\n${JSON.stringify(plan)}\n\n## Result\n${problem ? `It failed: ${problem}` : 'The pictures were taken.'}\n` +
  `${shown.length ? `Attached, in this order: ${shown.join(', ')}.` : 'No pictures are attached.'}\n\n` +
  `## What the plan was made from\n${context}`;

/* ------------------------------- Pictures ------------------------------- */
// The 16:10 part of the screen around each focus. A pair gets the same width, so both are at the same zoom.
function cropsFor(rects, size) {
  const screen = SIZES[size];
  const widest = Math.min(screen.width, screen.height * RATIO);
  const need = Math.max(...rects.map((r) => Math.max(r.width * 1.12, r.height * 1.12 * RATIO)));
  const close = Math.min(widest, Math.max(need, Math.min(CLOSE_UP_MIN, widest)));
  const width = Math.round(close > widest * 0.8 ? widest : close); // nearly everything: do not slice off an edge
  const height = Math.round(width / RATIO);
  const clamp = (v, max) => Math.round(Math.max(0, Math.min(v, max)));
  return rects.map((r) => ({
    x: clamp(r.x + r.width / 2 - width / 2, screen.width - width),
    y: clamp(r.height > height ? r.y - 12 : r.y + r.height / 2 - height / 2, screen.height - height), // too tall to fit: show its top
    width, height
  }));
}

const overlaps = (a, b) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

// Takes the pictures of every job. `jobs`: [{ key, title, version, beforeVersion, problem, fix, result, changelog, diff, evidence,
// note, lastPlan, after, before, kind }], where after and before are commits ('' = none), evidence is 'code', 'guess' or
// 'changelog', and kind is 'screenshot', 'diagram' or '' to decide here. `setup` is null when the app can't be run, and `noSetup`
// says why. `ask(prompt, read, images)` sends a prompt and returns the checked reply. `look`: whether the model can see
// pictures. Returns a Map of key -> { pictures, files, plan } for the draft. Diagrams also have `diagram: true`.
// One highlight that fails never stops the others: it gets a note that says why. Real pictures that were not good enough
// (placeholder text, or the model is not happy with them) are in `pictures.unused`: { before, after, sampleData, reason }.
async function takePictures({ root, setup, noSetup, browserPath, jobs, prompts, ask, look, token, report, log }) {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'devassist-pictures-'));
  const cache = new Map();
  const versions = new Map(); // commit -> promise of its folder
  const outlines = new Map(); // commit + size -> promise of its pages
  const open = new Set(); // running versions, so all of them can be stopped
  const results = new Map();
  const rejected = new Map(); // key -> { plan, sides, reason }: the last real pictures that are not good enough to use by default
  let browser;
  const check = () => { if (token.isCancellationRequested) throw new Error('Cancelled.'); };
  const stopAll = () => Promise.all([...open].map((v) => v.close()));
  const onCancel = token.onCancellationRequested(() => { stopAll(); if (browser) browser.close(); });

  const folderOf = (commit) => {
    if (!versions.has(commit)) {
      versions.set(commit, (async () => {
        const dir = path.join(work, commit.slice(0, 12));
        await exportCommit(root, commit, dir);
        if (setup.type === 'app') await buildApp(dir, setup);
        return dir;
      })());
    }
    return versions.get(commit);
  };
  const run = async (commit) => {
    const dir = await folderOf(commit);
    check();
    const v = setup.type === 'app' ? await startApp(dir, setup, path.join(root, path.dirname(SETUP_FILE)), work) : await serveStatic(dir, setup, cache);
    open.add(v);
    return { ...v, close: async () => { open.delete(v); await v.close(); } };
  };
  // What is on every page of a version. A page that an old version does not have is left out.
  const outlineOf = (commit, size) => {
    const id = `${commit} ${size}`;
    if (!outlines.has(id)) {
      outlines.set(id, (async () => {
        const app = await run(commit);
        try {
          const pages = (await pool(setup.pages, 4, async (p) => {
            check();
            const page = await browser.page(app.origin, size);
            try {
              await page.open(p.path, false);
              return { title: `${p.path} (${size})`, text: await page.outline(OUTLINE_MAX) };
            } catch (err) {
              log(`Pictures: ${p.path} of ${commit.slice(0, 7)} was left out: ${err.message}`);
              return null;
            } finally {
              await page.close();
            }
          })).filter(Boolean);
          if (!pages.length) throw new Error('none of its pages could be opened.');
          return pages;
        } finally {
          await app.close();
        }
      })());
    }
    return outlines.get(id);
  };
  const outlinesOf = async (commit, sizes) => (await Promise.all(sizes.map((s) => outlineOf(commit, s)))).flat();

  // Follows one side of a plan in a fresh copy of the app and photographs the result.
  const shoot = async (name, commit, side, size) => {
    const app = await run(commit);
    let page;
    try {
      app.setApiDown(side.apiDown);
      page = await browser.page(app.origin, size);
      let at = 'opening the page';
      try {
        await page.open(side.page);
        for (const [i, s] of side.steps.entries()) {
          check();
          at = `step ${i + 1} (${s.do})`;
          await page.step(s);
        }
        at = 'focus';
        return await page.capture(side.focus, side.placeholder ? '' : setup.hide);
      } catch (err) {
        const [now, seen] = await Promise.all([page.outline(OUTLINE_MAX).catch(() => ''), page.glance().catch(() => '')]);
        throw Object.assign(new Error(`"${name}", ${at}: ${err.message}`), { now, seen, name });
      }
    } finally {
      if (page) await page.close();
      await app.close();
    }
  };

  // One try at a plan: { problem }, with `sides` when it gave real pictures.
  const attempt = async (job, plan) => {
    const sides = [plan.before && ['before', job.before, plan.before], ['after', job.after, plan.after]].filter(Boolean);
    let shots;
    try {
      const both = await Promise.allSettled(sides.map(([name, commit, side]) => shoot(name, commit, side, plan.size)));
      const failed = both.find((r) => r.status === 'rejected');
      if (failed) throw failed.reason;
      shots = both.map((r) => r.value);
    } catch (err) {
      check();
      return { problem: `${err.message}${err.now ? `\nWhat was on the page then:\n${err.now}` : ''}`, short: err.message, images: err.seen ? [err.seen] : [], shown: err.seen ? [`the "${err.name}" screen when it failed`] : [] };
    }
    const crops = cropsFor(shots.map((s) => s.rect), plan.size);
    const cut = await browser.work(shots.map((s, i) => ({ png: s.png, crop: crops[i] })), { cardWidth: CARD_WIDTH, lookWidth: LOOK_WIDTH });
    const problems = []; // [what is wrong, advice for the model]
    const same = cut.different !== null && cut.different < SAME_MAX;
    const isReal = !same && cut.sides.every((s) => s.filled >= FILLED_MIN);
    sides.forEach(([name], i) => {
      if (cut.sides[i].filled < FILLED_MIN) problems.push([`the "${name}" close-up is blank.`]);
      if (shots[i].avoid.some((r) => overlaps(r, crops[i]))) problems.push([`the "${name}" close-up shows placeholder text.`, ' Focus on something else.']);
    });
    if (same) problems.push(['the two close-ups look the same.']);
    log(`Pictures: "${job.title}": filled ${cut.sides.map((s) => s.filled.toFixed(3)).join(' / ')}, changed ${cut.different === null ? 'n/a' : cut.different.toFixed(4)}.`);
    const names = sides.map(([name]) => name);
    return {
      problem: problems.map((p) => p.join('')).join(' '), short: problems.map(([what]) => what).join(' '),
      images: cut.sides.flatMap((s) => s.look), shown: names.flatMap((n) => [`the "${n}" close-up`, `the "${n}" whole screen`]),
      sides: isReal ? names.map((name, i) => ({ name, card: Buffer.from(cut.sides[i].card, 'base64'), full: Buffer.from(cut.sides[i].full, 'base64'), hasPlaceholder: shots[i].avoid.length > 0 })) : null
    };
  };

  // No picture to use. Real ones that were not good enough go along as `unused`, for a person to decide.
  const none = (job, note, plan) => {
    const last = rejected.get(job.key);
    log(`Pictures: "${job.title}": none. ${note}${last ? ' The last ones are sent as unused.' : ''}`);
    const pictures = { before: null, after: null, sampleData: false, note: `No picture: ${note}`.slice(0, REASON_MAX) };
    if (!last) return { pictures, files: [], plan };
    const { before, after, sampleData, note: caution, files } = pack(job, last.plan, last.sides, true);
    pictures.unused = { before, after, sampleData, reason: [last.reason, caution].filter(Boolean).join(' ').slice(0, REASON_MAX) };
    return { pictures, files, plan: plan || last.plan };
  };

  // A screenshot when the change can be seen, else a diagram.
  const picture = async (job) => {
    let missing = !setup ? noSetup : !job.after ? 'the code of this version could not be found.' : '';
    if (job.kind !== 'diagram' && !missing) {
      const result = await photograph(job);
      if (job.kind === 'screenshot' || (!result.unseen && !result.unopened)) return result;
      missing = result.unopened || '';
    }
    return job.kind === 'screenshot' ? none(job, missing) : diagram(job, missing);
  };

  // The result has `unseen` when there is nothing to see, and `unopened` with the reason when the app did not run.
  const photograph = async (job) => {
    const options = { hasBefore: !!job.before, canFail: setup.type === 'static' && Object.keys(setup.api).length > 0 };
    const sizes = PHONE.test(`${job.title} ${job.problem} ${job.fix} ${job.note || ''}`) ? ['desktop', 'phone'] : ['desktop'];
    let before;
    let after;
    try {
      [before, after] = await Promise.all([job.before ? outlinesOf(job.before, sizes) : null, outlinesOf(job.after, sizes)]);
    } catch (err) {
      check();
      return { ...none(job, err.message), unopened: err.message };
    }
    check();
    const loaded = setup.type === 'app' ? setup.requests.map((r) => ({ name: r.path, text: JSON.stringify(r.body) || '' }))
      : await Promise.all([...cache].map(async ([url, reply]) => { const r = await reply.catch(() => null); return { name: new URL(url).pathname, text: r && r.status === 200 ? r.body : '' }; }));
    const context = planPrompt('', job, setup, { before, after }, loaded.filter((d) => d.text));
    let plan = await ask(prompts.plan + context, (json) => readPlan(json, options));
    if (!plan.show) return { ...none(job, plan.reason), unseen: !plan.visible };
    let problem = '';
    for (let i = 0; i < MAX_TRIES; i++) {
      check();
      const shot = await attempt(job, plan);
      problem = shot.short;
      if (shot.sides) rejected.set(job.key, { plan, sides: shot.sides, reason: problem || NOT_CHECKED });
      let next = null;
      if (look && !(problem && i === MAX_TRIES - 1)) { // the last try is only looked at when it worked
        const verdict = await ask(lookPrompt(prompts.look, context, plan, shot.problem, shot.shown), (json) => readLook(json, options), shot.images);
        if (verdict.ok && !shot.problem) {
          if (plan.before) plan.before.alt = verdict.before || plan.before.alt;
          plan.after.alt = verdict.after || plan.after.alt;
        } else {
          problem = problem || verdict.problem || 'the pictures do not show the change.';
          if (shot.sides) rejected.get(job.key).reason = problem;
          next = verdict.plan;
        }
      }
      if (!problem) return finished(job, plan, shot.sides);
      log(`Pictures: "${job.title}", try ${i + 1}: ${problem}`);
      if (!next) break;
      if (!next.show) return none(job, next.reason, plan);
      plan = next;
    }
    return none(job, problem, plan);
  };

  // Both sides of a diagram, drawn: { sides, problem, images }
  const drawBoth = async (plan) => {
    const names = ['before', 'after'].filter((n) => plan[n]);
    const drawn = await Promise.all(names.map((n) => browser.draw(drawSide(n, plan[n]), readFonts())));
    const crop = { x: 0, y: 0, width: WIDTH, height: HEIGHT };
    const cut = await browser.work(drawn.map((d) => ({ png: d.png, crop })), { cardWidth: CARD_WIDTH, lookWidth: LOOK_WIDTH });
    const tooLong = drawn.flatMap((d) => d.tooLong);
    return {
      problem: tooLong.length ? `these texts do not fit in their boxes, so shorten them: ${tooLong.map((t) => `"${t}"`).join(', ')}.` : '',
      images: cut.sides.map((s) => s.look[0]), shown: names.map((n) => `the "${n}" diagram`),
      sides: names.map((name, i) => ({ name, card: Buffer.from(cut.sides[i].card, 'base64'), full: null }))
    };
  };

  const diagram = async (job, missing) => {
    const options = { hasBefore: !!job.beforeVersion };
    const context = diagramContext(job, missing);
    let plan = await ask(prompts.describe + context, (json) => readDiagram(json, options));
    if (!plan.draw) return none(job, plan.visible && missing ? `the change can be seen on screen, but ${missing}` : plan.reason || 'a diagram would not make this change clearer.');
    let problem = '';
    for (let i = 0; i < MAX_TRIES; i++) {
      check();
      const drawn = await drawBoth(plan);
      problem = drawn.problem;
      if (!problem) rejected.set(job.key, { plan, sides: drawn.sides, reason: NOT_CHECKED });
      else if (i === MAX_TRIES - 1) break;
      const verdict = await ask(checkPrompt(prompts.check, context, plan, problem, look ? drawn.shown : []), (json) => readCheck(json, options), look ? drawn.images : []);
      if (verdict.ok && !problem) return finished(job, plan, drawn.sides);
      if (!problem) rejected.get(job.key).reason = verdict.problem;
      problem = problem || verdict.problem;
      log(`Pictures: "${job.title}", diagram ${i + 1}: ${problem}`);
      if (!verdict.diagram) break;
      if (!verdict.diagram.draw) { problem = verdict.diagram.reason || problem; break; }
      plan = verdict.diagram;
    }
    return none(job, `the diagram was not good enough: ${problem}`, plan);
  };

  const finished = (job, plan, sides) => {
    const { files, ...pictures } = pack(job, plan, sides, false);
    return { pictures, files, plan, diagram: !!plan.draw };
  };

  // The pictures of a highlight as the draft describes them, with their files. A whole screen with placeholder text on it
  // is only kept for unused pictures, which a person has to choose first.
  const pack = (job, plan, sides, isUnused) => {
    const isDiagram = !!plan.draw;
    const packed = { before: null, after: null, sampleData: !isDiagram && setup.sampleData, note: isDiagram ? DIAGRAM_NOTES[job.evidence] || null : null };
    const files = [];
    for (const { name, card, full, hasPlaceholder } of sides) {
      const file = `${jobs.indexOf(job) + 1}-${isUnused ? 'unused-' : ''}${name}`;
      const item = { card: `${file}.webp`, full: null, alt: plan[name].alt };
      if (name === 'before') item.version = job.beforeVersion;
      files.push({ name: item.card, content: card });
      if (full && full.length <= FILE_MAX && (isUnused || !hasPlaceholder)) {
        item.full = `${file}-full.webp`;
        files.push({ name: item.full, content: full });
      }
      packed[name] = item;
    }
    return { ...packed, files };
  };

  try {
    browser = await launch(browserPath, setup ? setup.hosts : []);
    let done = 0;
    const queue = [...jobs];
    const worker = async () => {
      while (queue.length) {
        check();
        const job = queue.shift();
        let result;
        try {
          result = await picture(job);
        } catch (err) {
          check();
          result = none(job, err.message);
        }
        results.set(job.key, result);
        report(`${++done} of ${jobs.length} done`);
      }
    };
    report(`0 of ${jobs.length} done`);
    await Promise.all(Array.from({ length: Math.min(setup && setup.type === 'app' ? 1 : 3, jobs.length) }, worker));
    return results;
  } finally {
    onCancel.dispose();
    await Promise.allSettled([...versions.values(), ...outlines.values()]); // nothing may still be starting when the folder goes
    await stopAll();
    if (browser) await browser.close();
    await removeDir(work);
  }
}

module.exports = { SETUP_FILE, readSetup, setupHash, exportCommit, readPlan, readLook, cropsFor, hiddenEnv, takePictures };
