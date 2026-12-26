const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

// Drives an installed Chrome or Edge to take pictures of a website running on this computer. It talks to the browser
// through a pipe (no open port), in a new temporary profile, and the pages can only reach this computer and the web
// hosts they are given. Every action is one of the fixed steps in `STEPS`: nothing here runs code from outside.

const SIZES = { desktop: { width: 1280, height: 800 }, phone: { width: 390, height: 844, mobile: true } };
const SCALE = 2; // pictures have twice the pixels, so close-ups stay sharp
const COMMAND_TIMEOUT = 30 * 1000;
const LOAD_TIMEOUT = 20 * 1000;
const QUIET = 400; // ms without network activity
const NOT_COMING = 1500; // a picture that has not arrived after this long without network activity never will
const STILL_MAX = 5000; // a page that never stops moving is photographed after this long
const KEYS = {
  Enter: 13, Escape: 27, Tab: 9, Space: 32, ArrowUp: 38, ArrowDown: 40, ArrowLeft: 37, ArrowRight: 39, Home: 36, End: 35, PageUp: 33, PageDown: 34
};
const ERROR_PAGE = /An unhandled exception occurred|Unhandled exception rendering component|An unhandled error has occurred|^Internal Server Error|Application startup exception/im;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const isFile = (p) => {
  try { return fs.statSync(p).isFile(); } catch { return false; }
};

// Chrome, else Edge. '' when neither is installed.
function findBrowser() {
  const e = process.env;
  const windows = [e.ProgramFiles, e['ProgramFiles(x86)'], e.LOCALAPPDATA].filter(Boolean);
  const places = process.platform === 'win32'
    ? [...windows.map((d) => path.join(d, 'Google/Chrome/Application/chrome.exe')), ...windows.map((d) => path.join(d, 'Microsoft/Edge/Application/msedge.exe'))]
    : process.platform === 'darwin'
      ? ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge']
      : ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/microsoft-edge'];
  return places.find(isFile) || '';
}

// Deletes a temporary folder. A program that has just been stopped can hold on to its files for a moment.
async function removeDir(dir) {
  for (let i = 0; i < 20; i++) {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
      return;
    } catch {
      await sleep(250);
    }
  }
}

/* ------------------------------ In the page ----------------------------- */
// These functions are sent to the page as text, so they can't use anything outside themselves.

/* eslint-env browser */
// Finds what a target describes: { selector, text }, either or both. The smallest visible match wins.
function findInPage({ selector, text, scroll }) {
  const clean = (s) => String(s || '').replace(/\s+/g, ' ').trim().toLowerCase();
  const visible = (el) => {
    const r = el.getBoundingClientRect();
    const s = getComputedStyle(el);
    return r.width > 1 && r.height > 1 && s.visibility !== 'hidden' && s.display !== 'none' && Number(s.opacity) > 0.05;
  };
  let found;
  try {
    found = [...document.querySelectorAll(selector || 'body *')];
  } catch {
    return { error: `"${selector}" is not a valid CSS selector.` };
  }
  const total = found.length;
  found = found.filter(visible);
  if (text) {
    const want = clean(text);
    const label = (el) => clean(el.innerText || el.value || el.getAttribute('aria-label') || el.getAttribute('placeholder') || el.getAttribute('alt'));
    const exact = found.filter((el) => label(el) === want);
    found = exact.length ? exact : found.filter((el) => label(el).includes(want));
    const area = (el) => { const r = el.getBoundingClientRect(); return r.width * r.height; };
    if (!selector) found.sort((a, b) => area(a) - area(b));
  }
  const el = found[0];
  const name = [selector, text && `"${text}"`].filter(Boolean).join(' with the text ');
  if (!el) return { error: total && !text ? `${name} is on the page but is not visible.` : `${name} was not found on the page.` };
  // Where the view starts: below a header that stays at the top of the screen
  const viewTop = () => {
    let bar = document.elementFromPoint(innerWidth / 2, 2);
    while (bar && !/^(fixed|sticky)$/.test(getComputedStyle(bar).position)) bar = bar.parentElement;
    const b = bar && !bar.contains(el) && !el.contains(bar) ? bar.getBoundingClientRect() : null;
    return b && b.height < innerHeight / 3 ? b.bottom : 0;
  };
  let r = el.getBoundingClientRect();
  const inView = r.top >= viewTop() && r.left >= 0 && r.bottom <= innerHeight && r.right <= innerWidth;
  if (scroll === 'top' || (scroll && !inView)) {
    const toTop = scroll === 'top' || r.height > innerHeight - viewTop();
    el.scrollIntoView({ behavior: 'instant', block: toTop ? 'start' : 'center', inline: 'nearest' });
    const start = viewTop();
    const { top } = el.getBoundingClientRect();
    if (start && top < start + 16) scrollBy({ top: top - start - 16, behavior: 'instant' });
    r = el.getBoundingClientRect();
  }
  const x = Math.max(0, r.left);
  const y = Math.max(0, viewTop(), r.top);
  const rect = { x, y, width: Math.min(innerWidth, r.right) - x, height: Math.min(innerHeight, r.bottom) - y };
  if (rect.width < 1 || rect.height < 1) return { error: `${name} could not be scrolled into view.` };
  const hit = document.elementFromPoint(x + rect.width / 2, y + rect.height / 2);
  const covered = hit && !el.contains(hit) && !hit.contains(el) ? hit.tagName.toLowerCase() + (hit.id ? `#${hit.id}` : '') : '';
  return { rect, covered, name };
}

// The page as a list of lines: `selector  x,y widthxheight  "text"`, so a model can say where to click and look.
function outlineOfPage({ max }) {
  const clean = (s) => String(s || '').replace(/\s+/g, ' ').trim();
  const lines = [];
  const count = (q) => { try { return document.querySelectorAll(q).length; } catch { return 0; } };
  const own = (el) => {
    if (el.id && count(`#${CSS.escape(el.id)}`) === 1) return `#${CSS.escape(el.id)}`;
    const tag = el.tagName.toLowerCase();
    const classes = [...el.classList].filter((c) => /^[\w-]+$/.test(c)).slice(0, 3);
    return tag + classes.map((c) => `.${c}`).join('');
  };
  const selectorOf = (el) => {
    let q = own(el);
    for (let up = el.parentElement; up && count(q) !== 1; up = up.parentElement) {
      if (up === document.body || up === document.documentElement) break;
      const o = own(up);
      if (o.startsWith('#') || o.includes('.')) q = `${o} ${q}`;
      if (o.startsWith('#')) break;
    }
    return q;
  };
  const isText = 'h1,h2,h3,h4,h5,a,button,input,select,textarea,summary,label,p,li,td,th,[role=button],[role=tab],[role=alert],[role=status]';
  const isBox = 'nav,header,footer,main,section,article,aside,form,table,dialog,ul,ol,figure,img,video,canvas,[role],[id],div[class]';
  const seen = new Map();
  let more = 0;
  for (const el of document.body.querySelectorAll(`${isText},${isBox}`)) {
    const r = el.getBoundingClientRect();
    if (r.width < 8 || r.height < 8 || getComputedStyle(el).visibility === 'hidden') continue;
    const text = el.matches(isText) ? clean(el.innerText || el.value || el.getAttribute('aria-label') || el.getAttribute('placeholder')) : clean(el.getAttribute('aria-label') || el.getAttribute('alt'));
    const kind = `${el.tagName}.${el.className && el.className.baseVal === undefined ? el.className : ''}`;
    const like = (seen.get(kind) || 0) + 1;
    seen.set(kind, like);
    if (!el.id && (like > 6 || (!text && like > 2))) continue; // lists: a few show the pattern
    if (lines.length >= max) { more++; continue; }
    lines.push(`${selectorOf(el)}  ${Math.round(r.left + scrollX)},${Math.round(r.top + scrollY)} ${Math.round(r.width)}x${Math.round(r.height)}` +
      (text ? `  "${text.length > 70 ? `${text.slice(0, 70)}…` : text}"` : ''));
  }
  return `Title: ${document.title}\nPage height: ${document.documentElement.scrollHeight}\n${lines.join('\n')}${more ? `\n(${more} more left out)` : ''}`;
}

// Where text matching `pattern` is on the screen, as rectangles.
function textRects({ pattern }) {
  const re = new RegExp(pattern, 'i');
  const out = [];
  const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  while (walk.nextNode()) {
    const node = walk.currentNode;
    if (!re.test(node.data) || getComputedStyle(node.parentElement).visibility === 'hidden') continue;
    const range = document.createRange();
    range.selectNodeContents(node);
    for (const r of range.getClientRects()) {
      if (r.width && r.height && r.bottom > 0 && r.top < innerHeight && r.right > 0 && r.left < innerWidth) out.push({ x: r.left, y: r.top, width: r.width, height: r.height });
    }
  }
  return out;
}

// Ends running animations and says whether everything on the screen has loaded.
function settleInPage({ images }) {
  for (const a of document.getAnimations()) {
    try { a.finish(); } catch { /* endless */ }
  }
  const pending = images && [...document.images].some((i) => {
    const r = i.getBoundingClientRect();
    return !i.complete && r.width && r.bottom > 0 && r.top < innerHeight && r.right > 0 && r.left < innerWidth;
  });
  return document.readyState === 'complete' && document.fonts.status === 'loaded' && !pending;
}

// Cuts and checks the pictures of one highlight. `sides`: [{ png, crop }], crop in CSS pixels.
async function workOnPictures({ sides, scale, cardWidth, lookWidth }) {
  const cells = 64;
  const loaded = [];
  for (const side of sides) {
    const img = new Image();
    img.src = `data:image/png;base64,${side.png}`;
    await img.decode();
    loaded.push(img);
  }
  const draw = (img, c, width) => {
    const w = Math.min(width, Math.round(c.width * scale));
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = Math.round((w * c.height) / c.width);
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, c.x * scale, c.y * scale, c.width * scale, c.height * scale, 0, 0, canvas.width, canvas.height);
    return canvas;
  };
  const webp = (canvas, quality) => canvas.toDataURL('image/webp', quality).split(',')[1];
  const pixels = (canvas) => canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
  // How many of the picture's 64x40 squares have anything in them: a line of text on a plain page is a few percent.
  const filled = (canvas) => {
    const d = pixels(canvas);
    const rows = Math.round((cells * canvas.height) / canvas.width);
    let n = 0;
    for (let cy = 0; cy < rows; cy++) {
      for (let cx = 0; cx < cells; cx++) {
        let min = 255;
        let max = 0;
        for (let y = Math.floor((cy * canvas.height) / rows); y < Math.floor(((cy + 1) * canvas.height) / rows); y++) {
          for (let x = Math.floor((cx * canvas.width) / cells); x < Math.floor(((cx + 1) * canvas.width) / cells); x++) {
            const i = (y * canvas.width + x) * 4;
            const l = (d[i] * 3 + d[i + 1] * 6 + d[i + 2]) / 10;
            if (l < min) min = l;
            if (l > max) max = l;
          }
        }
        if (max - min > 40) n++;
      }
    }
    return n / (cells * rows);
  };
  const out = { sides: [], different: null };
  const cards = [];
  sides.forEach((side, i) => {
    const full = { x: 0, y: 0, width: loaded[i].width / scale, height: loaded[i].height / scale };
    const card = draw(loaded[i], side.crop, cardWidth);
    const small = draw(loaded[i], side.crop, 640);
    cards.push(small);
    out.sides.push({
      card: webp(card, 0.88), full: webp(draw(loaded[i], full, 1e5), 0.82), filled: filled(small),
      look: [webp(draw(loaded[i], side.crop, lookWidth), 0.8), webp(draw(loaded[i], full, lookWidth), 0.8)]
    });
  });
  if (cards.length === 2) {
    const [a, b] = cards.map(pixels);
    let n = 0;
    for (let i = 0; i < Math.min(a.length, b.length); i += 4) {
      if (Math.max(Math.abs(a[i] - b[i]), Math.abs(a[i + 1] - b[i + 1]), Math.abs(a[i + 2] - b[i + 2])) > 24) n++;
    }
    out.different = n / (Math.min(a.length, b.length) / 4);
  }
  return out;
}

// Puts an SVG in an empty page. Returns the texts that are wider than their data-right allows.
async function drawInPage({ svg, fonts }) {
  await Promise.all(fonts.map(async ({ family, weight, data }) => {
    const bytes = Uint8Array.from(atob(data), (ch) => ch.charCodeAt(0));
    document.fonts.add(await new FontFace(family, bytes, { weight }).load());
  }));
  document.body.style.margin = 0;
  document.body.innerHTML = svg;
  return [...document.querySelectorAll('[data-right]')].filter((t) => { const b = t.getBBox(); return b.x + b.width > Number(t.dataset.right); }).map((t) => t.textContent);
}

/* -------------------------------- Browser ------------------------------- */
// Starts the browser. `hosts`: the web hosts pages may read from, besides this computer.
async function launch(exe, hosts) {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'devassist-browser-'));
  const rules = ['MAP * ~NOTFOUND', 'EXCLUDE 127.0.0.1', ...hosts.map((h) => `EXCLUDE ${h}`)].join(', ');
  const child = spawn(exe, [
    '--headless=new', '--remote-debugging-pipe', `--user-data-dir=${profile}`, `--host-resolver-rules=${rules}`, '--no-proxy-server',
    '--no-first-run', '--no-default-browser-check', '--disable-extensions', '--disable-background-networking', '--disable-component-update',
    '--disable-sync', '--disable-default-apps', '--disable-breakpad', '--block-new-web-contents', '--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
    '--hide-scrollbars', '--mute-audio', '--force-color-profile=srgb', '--lang=en-NZ', 'about:blank'
  ], { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'], windowsHide: true });

  const waiting = new Map();
  const listeners = new Map(); // session id -> function
  let nextId = 0;
  let gone = null;
  const fail = (err) => {
    gone = gone || err;
    for (const w of waiting.values()) w.reject(gone);
    waiting.clear();
  };
  const exited = new Promise((resolve) => {
    child.on('error', (err) => { fail(new Error(`The browser could not be started: ${err.message}`)); resolve(); });
    child.on('exit', () => { fail(new Error('The browser closed unexpectedly.')); resolve(); });
  });
  child.stdio[3].on('error', () => {}); // 'exit' reports it
  child.stdio[4].on('error', () => {});
  let parts = [];
  child.stdio[4].on('data', (chunk) => {
    let from = 0;
    for (let end = chunk.indexOf(0); end >= 0; end = chunk.indexOf(0, from)) {
      parts.push(chunk.subarray(from, end));
      const msg = JSON.parse(Buffer.concat(parts).toString('utf8'));
      parts = [];
      from = end + 1;
      if (msg.id) {
        const w = waiting.get(msg.id);
        waiting.delete(msg.id);
        if (w && msg.error) w.reject(new Error(msg.error.message));
        else if (w) w.resolve(msg.result);
      } else if (listeners.has(msg.sessionId)) listeners.get(msg.sessionId)(msg.method, msg.params);
    }
    if (from < chunk.length) parts.push(chunk.subarray(from));
  });
  const send = (method, params, sessionId) => new Promise((resolve, reject) => {
    if (gone) return reject(gone);
    const id = ++nextId;
    const timer = setTimeout(() => { waiting.delete(id); reject(new Error(`The browser did not answer (${method}).`)); }, COMMAND_TIMEOUT);
    const done = (f) => (v) => { clearTimeout(timer); f(v); };
    waiting.set(id, { resolve: done(resolve), reject: done(reject) });
    child.stdio[3].write(JSON.stringify({ id, method, params: params || {}, sessionId }) + '\0');
  });

  const close = async () => {
    child.kill();
    await Promise.race([exited, sleep(5000)]);
    await removeDir(profile);
  };
  try {
    await send('Browser.getVersion');
  } catch (err) {
    await close();
    throw err;
  }
  let tool; // an empty tab for cutting pictures
  return {
    close,
    page: (origin, size) => openPage({ send, listeners, origin, hosts, size: SIZES[size] }),
    // An SVG the size of the desktop screen as { png, tooLong }
    async draw(svg, fonts) {
      const page = await openPage({ send, listeners, origin: '', hosts: [], size: SIZES.desktop });
      try {
        const tooLong = await page.evaluate(drawInPage, { svg, fonts });
        return { png: await page.screen(), tooLong };
      } finally {
        await page.close();
      }
    },
    async work(sides, options) {
      tool = tool || openPage({ send, listeners, origin: '', hosts: [], size: SIZES.desktop });
      return (await tool).evaluate(workOnPictures, { sides, scale: SCALE, ...options });
    }
  };
}

// One tab with its own cookies and storage. It may only show pages of `origin`.
async function openPage({ send, listeners, origin, hosts, size }) {
  const { browserContextId } = await send('Target.createBrowserContext', { disposeOnDetach: true });
  const { targetId } = await send('Target.createTarget', { url: 'about:blank', browserContextId });
  const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
  const c = (method, params) => send(method, params, sessionId);
  const loading = new Set();
  let lastActivity = Date.now();
  let status = 0; // of the last page that was opened
  let mainFrame = '';
  let hovering = false;

  const allowed = (request) => {
    let u;
    try { u = new URL(request.url); } catch { return false; }
    if (u.origin === origin || u.protocol === 'data:' || u.protocol === 'blob:') return true;
    return u.protocol === 'https:' && hosts.includes(u.hostname) && /^(GET|HEAD)$/.test(request.method);
  };
  listeners.set(sessionId, (method, p) => {
    if (method === 'Fetch.requestPaused') {
      const ok = allowed(p.request) && (p.resourceType !== 'Document' || p.request.url.startsWith(`${origin}/`));
      c(ok ? 'Fetch.continueRequest' : 'Fetch.failRequest', ok ? { requestId: p.requestId } : { requestId: p.requestId, errorReason: 'BlockedByClient' }).catch(() => {});
    } else if (method === 'Network.requestWillBeSent') {
      if (!/^(WebSocket|EventSource)$/.test(p.type)) loading.add(p.requestId);
      lastActivity = Date.now();
    } else if (method === 'Network.loadingFinished' || method === 'Network.loadingFailed') {
      loading.delete(p.requestId);
      lastActivity = Date.now();
    } else if (method === 'Network.dataReceived') {
      lastActivity = Date.now();
    } else if (method === 'Network.responseReceived') {
      if (p.type === 'Document' && p.frameId === mainFrame) status = p.response.status;
      if (/^(Fetch|XHR)$/.test(p.type)) loading.delete(p.requestId); // a reply the page does not read never counts as finished
      lastActivity = Date.now();
    } else if (method === 'Page.javascriptDialogOpening') {
      c('Page.handleJavaScriptDialog', { accept: false }).catch(() => {});
    }
  });
  await Promise.all([
    c('Page.enable'), c('Network.enable'), c('Fetch.enable', { patterns: [{ urlPattern: '*' }] }),
    send('Browser.setDownloadBehavior', { behavior: 'deny', browserContextId }),
    c('Emulation.setDeviceMetricsOverride', { width: size.width, height: size.height, deviceScaleFactor: SCALE, mobile: !!size.mobile }),
    c('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] }),
    ...(size.mobile ? [c('Emulation.setTouchEmulationEnabled', { enabled: true })] : [])
  ]);
  mainFrame = (await c('Page.getFrameTree')).frameTree.frame.id;

  async function evaluate(fn, args) {
    const r = await c('Runtime.evaluate', { expression: `(${fn})(${JSON.stringify(args || {})})`, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error((r.exceptionDetails.exception && r.exceptionDetails.exception.description) || r.exceptionDetails.text);
    return r.result.value;
  }

  // Waits until the network is quiet, images and fonts are in and, with `still`, two pictures in a row are the same.
  async function settle(still = true) {
    const end = Date.now() + LOAD_TIMEOUT;
    let since = 0; // when the page was first ready
    let last = '';
    while (Date.now() < end) {
      const idle = loading.size ? 0 : Date.now() - lastActivity;
      const ready = idle > QUIET && (await evaluate(settleInPage, { images: idle < NOT_COMING }).catch(() => false)); // it fails while a new page is loading
      if (ready) {
        if (!still) break;
        since = since || Date.now();
        const { data } = await c('Page.captureScreenshot', { format: 'jpeg', quality: 30, optimizeForSpeed: true });
        if (data === last || Date.now() - since > STILL_MAX) break;
        last = data;
      }
      await sleep(ready ? 200 : 100);
    }
    const at = await evaluate(() => ({ origin: location.origin, text: document.body ? document.body.innerText.slice(0, 5000) : '', blazor: [...document.querySelectorAll('#blazor-error-ui')].some((e) => getComputedStyle(e).display !== 'none') }));
    if (at.origin !== origin) throw new Error('the page went to an address outside the app.');
    if (at.blazor || ERROR_PAGE.test(at.text)) throw new Error('the app showed an error page.');
  }

  async function open(pathname, still) {
    status = 0;
    const url = new URL(pathname, `${origin}/`);
    if (url.origin !== origin) throw new Error(`"${pathname}" is not a page of the app.`);
    const r = await c('Page.navigate', { url: url.href });
    if (r.errorText) throw new Error(`${pathname} did not open (${r.errorText}).`);
    await settle(still);
    if (status >= 400) throw new Error(`${pathname} answered HTTP ${status}.`);
  }

  async function find(target, scroll) {
    let r = await evaluate(findInPage, { ...target, scroll });
    if (scroll && !r.error) { // things can load or move while scrolling
      await settle();
      r = await evaluate(findInPage, { ...target, scroll: scroll === 'top' ? '' : scroll });
    }
    if (r.error) throw new Error(r.error);
    return r;
  }

  async function pointAt(target) {
    const r = await find(target, 'center');
    if (r.covered) throw new Error(`${r.name} is covered by ${r.covered}.`);
    const at = { x: r.rect.x + r.rect.width / 2, y: r.rect.y + r.rect.height / 2 };
    await c('Input.dispatchMouseEvent', { type: 'mouseMoved', ...at });
    hovering = true;
    return at;
  }

  async function pointAway() {
    hovering = false;
    await c('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 0, y: size.height - 1 });
  }

  async function click(target) {
    const at = await pointAt(target);
    for (const type of ['mousePressed', 'mouseReleased']) await c('Input.dispatchMouseEvent', { type, ...at, button: 'left', clickCount: 1 });
  }

  const STEPS = {
    open: (s) => open(s.page),
    click,
    hover: pointAt,
    async type(s) {
      await click(s);
      await c('Input.insertText', { text: s.value });
    },
    async press(s) {
      const key = s.key === 'Space' ? ' ' : s.key;
      const event = { key, code: s.key, windowsVirtualKeyCode: KEYS[s.key] };
      const text = s.key === 'Enter' ? '\r' : s.key === 'Space' ? ' ' : undefined;
      await c('Input.dispatchKeyEvent', { type: text ? 'keyDown' : 'rawKeyDown', ...event, text });
      await c('Input.dispatchKeyEvent', { type: 'keyUp', ...event });
    },
    scrollTo: (s) => find(s, 'top'),
    scrollBy: (s) => evaluate(({ y }) => { scrollBy({ top: y, behavior: 'instant' }); }, { y: s.pixels })
  };

  const screen = async () => (await c('Page.captureScreenshot', { format: 'png' })).data;

  return {
    evaluate, open, screen,
    async step(s) {
      if (hovering) await pointAway(); // a click must not leave its item lit up
      await STEPS[s.do](s);
      if (s.do === 'click' || s.do === 'type') await pointAway();
      await sleep(80); // lets a click start its request
      await settle();
    },
    outline: (max) => evaluate(outlineOfPage, { max }),
    glance: async () => (await c('Page.captureScreenshot', { format: 'webp', quality: 60, clip: { x: await evaluate(() => scrollX), y: await evaluate(() => scrollY), width: size.width, height: size.height, scale: 0.4 } })).data,
    // The whole screen as PNG, with `target` in view: { png, rect, avoid }. `avoid`: where text matching `pattern` is.
    async capture(target, pattern) {
      const { rect } = await find(target, 'center');
      const avoid = pattern ? await evaluate(textRects, { pattern }) : [];
      return { png: await screen(), rect, avoid };
    },
    close: async () => {
      listeners.delete(sessionId);
      await send('Target.disposeBrowserContext', { browserContextId }).catch(() => {});
    }
  };
}

module.exports = { SIZES, KEYS, findBrowser, launch, removeDir };
