const crypto = require('crypto');

// The preview of a code map: a page in an editor tab. It is drawn on a plain 2D canvas, so it shows the layout and the
// links, not the final look of the website. It loads nothing from outside.

const COLOURS = { csharp: '#a893d6', razor: '#d08fb5', js: '#d9c26a', python: '#74a9d8', html: '#d98c6a', css: '#6cc4bd', sql: '#9fb0bf' };
const NAMES = { csharp: 'C#', razor: 'Razor', js: 'JavaScript', python: 'Python', html: 'HTML', css: 'CSS', sql: 'SQL' };

// The page's own script. It runs in the webview, never here: only its text is used.
/* global acquireVsCodeApi, document, window, devicePixelRatio, requestAnimationFrame, addEventListener */
function page(map, COLOURS) {
  const vscode = acquireVsCodeApi();
  const $ = (id) => document.getElementById(id);
  const canvas = $('map');
  const g = canvas.getContext('2d');
  const degree = map.files.map(() => 0);
  for (const l of map.links) { degree[l.from]++; degree[l.to]++; }
  const size = (i) => 1.3 + Math.sqrt(degree[i]) * 0.55;
  const key = new Set(map.files.map((f) => f.id).sort((a, b) => degree[b] - degree[a]).slice(0, 5));
  const nameOf = (f) => f.path.split('/').pop();
  let turn = 0.5, tilt = 0.35, zoom = 1, hover = -1, picked = -1, drag = null, spots = [], queued = false;

  const project = ([x, y, z]) => {
    const a = x * Math.cos(turn) + z * Math.sin(turn);
    const b = z * Math.cos(turn) - x * Math.sin(turn);
    const c = y * Math.cos(tilt) - b * Math.sin(tilt);
    const d = y * Math.sin(tilt) + b * Math.cos(tilt);
    const k = (Math.min(canvas.clientWidth, canvas.clientHeight) / 200) * zoom * (320 / (320 + d));
    return { x: canvas.clientWidth / 2 + a * k, y: canvas.clientHeight / 2 - c * k, k, d };
  };

  function draw() {
    queued = false;
    const [w, h] = [canvas.clientWidth, canvas.clientHeight];
    canvas.width = w * devicePixelRatio;
    canvas.height = h * devicePixelRatio;
    g.scale(devicePixelRatio, devicePixelRatio);
    const focus = hover >= 0 ? hover : picked;
    const near = new Set([focus]);
    for (const l of map.links) { if (l.from === focus) near.add(l.to); if (l.to === focus) near.add(l.from); }
    const text = (s, x, y, colour, font) => {
      g.font = font; g.textAlign = 'center'; g.lineWidth = 3; g.strokeStyle = '#1b1e1d'; g.fillStyle = colour;
      g.strokeText(s, x, y); g.fillText(s, x, y);
    };
    for (const f of map.folders) {
      const p = project(f.pos);
      const r = f.radius * p.k * 1.25;
      const haze = g.createRadialGradient(p.x, p.y, 0, p.x, p.y, r);
      haze.addColorStop(0, 'rgba(127,184,150,.13)');
      haze.addColorStop(1, 'rgba(127,184,150,0)');
      g.fillStyle = haze;
      g.beginPath(); g.arc(p.x, p.y, r, 0, 7); g.fill();
    }
    spots = map.files.map((f) => ({ ...project(f.pos), i: f.id }));
    for (const l of map.links) {
      const on = focus >= 0 && (l.from === focus || l.to === focus);
      g.strokeStyle = on ? '#7fb896' : focus >= 0 ? 'rgba(169,178,173,.06)' : 'rgba(169,178,173,.24)';
      g.lineWidth = on ? 1.6 : 1;
      g.setLineDash(l.kind === 'manual' ? [5, 4] : []);
      g.beginPath(); g.moveTo(spots[l.from].x, spots[l.from].y); g.lineTo(spots[l.to].x, spots[l.to].y); g.stroke();
    }
    g.setLineDash([]);
    for (const s of spots.slice().sort((a, b) => b.d - a.d)) {
      g.globalAlpha = focus >= 0 && !near.has(s.i) ? 0.22 : 1;
      g.fillStyle = COLOURS[map.files[s.i].lang];
      g.beginPath(); g.arc(s.x, s.y, size(s.i) * s.k, 0, 7); g.fill();
    }
    g.globalAlpha = 1;
    for (const f of map.folders) { const p = project(f.pos); text(f.name, p.x, p.y - f.radius * p.k - 8, '#a9b2ad', '12px monospace'); }
    for (const s of spots) if (focus >= 0 ? near.has(s.i) : key.has(s.i)) text(nameOf(map.files[s.i]), s.x, s.y - size(s.i) * s.k - 5, '#e4e8e5', '12px sans-serif');
  }
  const redraw = () => { if (!queued) { queued = true; requestAnimationFrame(draw); } };
  const at = (e) => {
    const box = canvas.getBoundingClientRect();
    const [x, y] = [e.clientX - box.left, e.clientY - box.top];
    const hit = spots.filter((s) => Math.hypot(s.x - x, s.y - y) < Math.max(8, size(s.i) * s.k)).sort((a, b) => a.d - b.d)[0];
    return hit ? hit.i : -1;
  };

  function pick(i) {
    picked = i;
    for (const b of document.querySelectorAll('[data-file]')) b.setAttribute('aria-pressed', String(Number(b.dataset.file) === i));
    const box = $('detail');
    box.replaceChildren();
    const line = (tag, s) => { const e = document.createElement(tag); e.textContent = s; box.append(e); return e; };
    if (i < 0) { line('p', 'Pick a file to see its links.'); return redraw(); }
    const f = map.files[i];
    line('h2', f.path);
    line('p', `${f.lines} lines`);
    const list = (title, rows) => {
      if (!rows.length) return;
      line('h3', `${title} (${rows.length})`);
      const ul = line('ul', '');
      for (const r of rows) { const li = document.createElement('li'); li.textContent = r; ul.append(li); }
    };
    const about = (l) => ` · ${l.kind}${l.label ? `: ${l.label}` : ''}`;
    list('Uses', map.links.filter((l) => l.from === i).map((l) => map.files[l.to].path + about(l)));
    list('Used by', map.links.filter((l) => l.to === i).map((l) => map.files[l.from].path + about(l)));
    list('Contains', f.items.map((x) => `${x.kind} ${x.name}`));
    redraw();
  }

  canvas.addEventListener('pointerdown', (e) => { drag = { x: e.clientX, y: e.clientY, moved: false }; canvas.setPointerCapture(e.pointerId); });
  canvas.addEventListener('pointermove', (e) => {
    if (drag) {
      const [dx, dy] = [e.clientX - drag.x, e.clientY - drag.y];
      if (!drag.moved && Math.hypot(dx, dy) < 4) return;
      turn -= dx * 0.008;
      tilt = Math.max(-1.5, Math.min(1.5, tilt + dy * 0.008));
      drag = { x: e.clientX, y: e.clientY, moved: true };
      return redraw();
    }
    const i = at(e);
    if (i !== hover) { hover = i; canvas.style.cursor = i >= 0 ? 'pointer' : 'grab'; redraw(); }
  });
  canvas.addEventListener('pointerup', (e) => { if (drag && !drag.moved) pick(at(e)); drag = null; });
  canvas.addEventListener('pointercancel', () => { drag = null; });
  canvas.addEventListener('pointerleave', () => { hover = -1; redraw(); });
  canvas.addEventListener('wheel', (e) => { e.preventDefault(); zoom = Math.max(0.5, Math.min(6, zoom * Math.exp(-e.deltaY * 0.001))); redraw(); }, { passive: false });
  for (const b of document.querySelectorAll('[data-file]')) b.addEventListener('click', () => pick(Number(b.dataset.file)));
  for (const b of document.querySelectorAll('[data-send]')) b.addEventListener('click', () => vscode.postMessage(b.dataset.send));
  addEventListener('message', (e) => { if (e.data && 'busy' in e.data) for (const b of document.querySelectorAll('[data-send]')) b.disabled = e.data.busy; });
  addEventListener('resize', redraw);
  pick(-1);
}

const escape = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

// `about` is { title, target, warnings }: the project, where Publish sends the map, and what to check first.
function previewHtml(map, about) {
  const nonce = crypto.randomBytes(16).toString('hex');
  const langs = [...new Set(map.files.map((f) => f.lang))];
  const folder = (f) => `<h3>${escape(f.path || f.name)}</h3><ul>${map.files.filter((x) => x.folder === f.id)
    .map((x) => `<li><button class="file" data-file="${x.id}" aria-pressed="false"><i class="${x.lang}"></i>${escape(x.path.split('/').pop())}</button></li>`).join('')}</ul>`;
  const data = JSON.stringify(map).replace(/</g, '\\u003c');
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}';">
<title>Code map preview</title>
<style nonce="${nonce}">
  * { box-sizing: border-box; }
  body { margin: 0; height: 100vh; display: grid; grid-template: auto auto minmax(0, 1fr) / minmax(0, 1fr) 340px; background: #1b1e1d; color: #e4e8e5; font: 14px/1.5 var(--vscode-font-family, sans-serif); }
  header { grid-row: 1; } .warnings { grid-row: 2; } .view, aside { grid-row: 3; }
  header, .warnings { grid-column: 1 / -1; padding: 12px 18px; border-bottom: 1px solid #3a403d; }
  header { display: flex; flex-wrap: wrap; gap: 10px; align-items: center; }
  header div { flex: 1; min-width: 240px; }
  h1 { margin: 0; font-size: 17px; } h2 { margin: 0 0 4px; font-size: 14px; overflow-wrap: anywhere; } h3 { margin: 14px 0 4px; font-size: 12px; color: #a9b2ad; overflow-wrap: anywhere; }
  p { margin: 0; color: #a9b2ad; } ul { margin: 0; padding: 0; list-style: none; } li { overflow-wrap: anywhere; }
  .warnings { max-height: 24vh; overflow: auto; background: #2b2622; } .warnings li { margin: 2px 0; } .warnings li::before { content: "! "; color: #d9ab52; font-weight: 700; }
  button { font: inherit; color: inherit; background: #2e3331; border: 1px solid #3a403d; border-radius: 6px; padding: 6px 12px; cursor: pointer; }
  button:disabled { opacity: .5; cursor: default; } button:focus-visible { outline: 2px solid #7fb896; outline-offset: 1px; }
  .main { background: #7fb896; color: #13201a; border-color: #7fb896; font-weight: 600; }
  .view { position: relative; min-width: 0; min-height: 0; } canvas { position: absolute; inset: 0; width: 100%; height: 100%; cursor: grab; touch-action: none; }
  .legend { position: absolute; left: 16px; bottom: 12px; display: flex; flex-wrap: wrap; gap: 4px 14px; font-size: 12px; color: #a9b2ad; pointer-events: none; }
  aside { min-height: 0; overflow: auto; padding: 14px 18px; border-left: 1px solid #3a403d; } #detail { padding-bottom: 12px; border-bottom: 1px solid #3a403d; }
  .file { width: 100%; padding: 2px 6px; text-align: left; background: none; border-color: transparent; } .file:hover, .file[aria-pressed="true"] { background: #2e3331; }
  i { display: inline-block; width: 9px; height: 9px; margin-right: 7px; border-radius: 50%; }
  ${Object.entries(COLOURS).map(([k, c]) => `.${k} { background: ${c}; }`).join(' ')}
</style>
</head>
<body>
<header>
  <div><h1>Code map of ${escape(about.title)}${map.version ? `, v${escape(map.version)}` : ''}</h1>
  <p>${map.files.length} files, ${map.links.length} links, commit ${escape(map.commit.slice(0, 7))}. Publish makes these file and function names public at ${escape(about.target)}.</p></div>
  <button data-send="json">Show JSON</button><button data-send="cancel">Cancel</button><button class="main" data-send="publish">Publish</button>
</header>
${about.warnings.length ? `<ul class="warnings" aria-label="Check before publishing">${about.warnings.map((w) => `<li>${escape(w)}</li>`).join('')}</ul>` : '<div hidden></div>'}
<div class="view"><canvas id="map" role="img" aria-label="Preview of the map. The same files are listed beside it."></canvas>
<div class="legend">${langs.map((l) => `<span><i class="${l}"></i>${NAMES[l]}</span>`).join('')}</div></div>
<aside><div id="detail" aria-live="polite"></div>${map.folders.map(folder).join('')}</aside>
<script nonce="${nonce}">(${page})(${data}, ${JSON.stringify(COLOURS)});</script>
</body>
</html>`;
}

module.exports = { previewHtml };
