const fs = require('fs');
const path = require('path');

// Simple diagrams for portfolio highlights with nothing to see on a screen. The model only describes up to four boxes: an
// icon, a name and one line each. This file checks that description and draws it, so every diagram looks the same.
// The colours and fonts are those of the portfolio website.

const WIDTH = 1280; // 16:10, like the screenshots
const HEIGHT = 800;
const MIN_BOXES = 2;
const MAX_BOXES = 4;
const MAX_MARKED = 2; // more, and nothing stands out
const NAME_MAX = 24;
const TEXT_MAX = 42;
const ALT_MAX = 180; // the admin allows 200, and "Diagram: " is added
const REASON_MAX = 300;
const MARK = { before: 'Old', after: 'New' };
const COLOR = {
  background: '#1b1e1d', box: '#242826', border: '#3a403d', arrow: '#818b87', name: '#e4e8e5', text: '#a9b2ad', ink: '#13201a',
  before: '#c98577', after: '#7fb896'
};
// 24 x 24, drawn as lines
const ICONS = {
  person: '<circle cx="12" cy="8" r="4"/><path d="M4 21c0-4.4 3.6-7 8-7s8 2.6 8 7"/>',
  browser: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 9h18M6.5 6.5h.01M9.5 6.5h.01"/>',
  phone: '<rect x="7" y="2.5" width="10" height="19" rx="2"/><path d="M11 18.5h2"/>',
  cloud: '<path d="M7 18h10a4 4 0 0 0 .6-7.95A6 6 0 0 0 6.1 11.1 3.5 3.5 0 0 0 7 18z"/>',
  server: '<rect x="4" y="4" width="16" height="7" rx="1.5"/><rect x="4" y="13" width="16" height="7" rx="1.5"/><path d="M7.5 7.5h.01M7.5 16.5h.01M11 7.5h5.5M11 16.5h5.5"/>',
  database: '<ellipse cx="12" cy="6" rx="7" ry="3"/><path d="M5 6v12c0 1.7 3.1 3 7 3s7-1.3 7-3V6M5 12c0 1.7 3.1 3 7 3s7-1.3 7-3"/>',
  file: '<path d="M6 3h8l4 4v14H6z"/><path d="M14 3v4h4M9 12h6M9 16h6"/>',
  image: '<rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="8.5" cy="9.5" r="1.5"/><path d="M4 18l5.5-5 3.5 3 3-2.5 4.5 4"/>',
  code: '<path d="M8 7l-5 5 5 5M16 7l5 5-5 5M13.5 5l-3 14"/>',
  settings: '<path d="M4 7h9M19 7h1M4 17h1M11 17h9"/><circle cx="16" cy="7" r="2.5"/><circle cx="8" cy="17" r="2.5"/>',
  shield: '<path d="M12 3l7 3v5c0 5-3 8.5-7 10-4-1.5-7-5-7-10V6z"/><path d="M9 12l2.2 2.2L15 10"/>',
  lock: '<rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3M12 15v2"/>',
  key: '<circle cx="8" cy="15" r="4"/><path d="M11 12l8-8M16 7l3 3"/>',
  mail: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M4 7l8 6 8-6"/>',
  bell: '<path d="M6 17V11a6 6 0 0 1 12 0v6l1.5 1.5h-15zM10 21.5h4"/>',
  link: '<path d="M10 14a4 4 0 0 0 6 .4l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-6-.4l-3 3a4 4 0 0 0 5.7 5.7l1-1"/>',
  search: '<circle cx="11" cy="11" r="6.5"/><path d="M16 16l5 5"/>',
  clock: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7v5l3.5 2"/>',
  list: '<path d="M9 6h11M9 12h11M9 18h11M4.5 6h.01M4.5 12h.01M4.5 18h.01"/>',
  check: '<circle cx="12" cy="12" r="8.5"/><path d="M8 12.5l2.7 2.7L16 9.5"/>',
  warning: '<path d="M12 4l9 16H3zM12 10v4.5M12 17.5h.01"/>'
};
// Things that must not end up inside a picture, where the admin's own check can't read them
const PRIVATE = /\S@\S|https?:|\b\d{1,3}(\.\d{1,3}){3}\b|\.(azurewebsites|windows|database|core)\b/i;

const isObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const line = (v) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : '');

/* ------------------------------ Description ----------------------------- */
// The model's description, checked. Returns { value, problems } like the readers in portfolio.js.
//   value: { draw: false, visible, reason } | { draw: true, security, before: side | null, after: side }
//   side:  { boxes: [{ icon, name, text, mark }], alt }
function readDiagram(json, { hasBefore }) {
  if (!isObject(json) || typeof json.draw !== 'boolean') return { value: null, problems: ['It is not a JSON object with "draw": true or false.'] };
  if (!json.draw) return { value: { draw: false, visible: json.visible === true, reason: line(json.reason).slice(0, REASON_MAX) }, problems: [] };
  const problems = [];
  const side = (name, v) => {
    if (!isObject(v) || !Array.isArray(v.boxes)) { problems.push(`"${name}" needs a "boxes" list.`); return null; }
    if (v.boxes.length < MIN_BOXES || v.boxes.length > MAX_BOXES) problems.push(`${name}: use ${MIN_BOXES} to ${MAX_BOXES} boxes.`);
    const boxes = v.boxes.filter(isObject).map((b, i) => {
      const at = `${name}, box ${i + 1}`;
      const box = { icon: line(b.icon), name: line(b.name), text: line(b.text), mark: b.mark === true };
      if (!Object.prototype.hasOwnProperty.call(ICONS, box.icon)) problems.push(`${at}: "icon" must be one of ${Object.keys(ICONS).join(', ')}.`);
      if (!box.name || box.name.length > NAME_MAX) problems.push(`${at}: "name" must be 1 to ${NAME_MAX} characters.`);
      if (!box.text || box.text.length > TEXT_MAX) problems.push(`${at}: "text" must be 1 to ${TEXT_MAX} characters.`);
      if (PRIVATE.test(`${box.name} ${box.text}`)) problems.push(`${at}: leave out email, web, server and IP addresses.`);
      return box;
    });
    const marked = boxes.filter((b) => b.mark).length;
    if (!marked) problems.push(`${name}: set "mark": true on the box that ${name === 'before' ? 'was changed' : 'is new or different'}.`);
    if (marked > MAX_MARKED) problems.push(`${name}: set "mark": true on at most ${MAX_MARKED} boxes, those that matter most.`);
    const alt = line(v.alt).replace(/^diagram(?: of|:)?\s+/i, '');
    if (!alt || alt.length > ALT_MAX) problems.push(`${name}: "alt" must be 1 to ${ALT_MAX} characters.`);
    return { boxes, alt: `Diagram: ${alt}` };
  };
  const value = {
    draw: true, security: json.security === true,
    before: hasBefore && json.before ? side('before', json.before) : null, after: side('after', json.after)
  };
  if (value.security && value.before) problems.push('For security work "before" must be null.');
  const said = (s) => s && JSON.stringify(s.boxes.map((b) => [b.name.toLowerCase(), b.text.toLowerCase()]));
  if (value.before && said(value.before) === said(value.after)) problems.push('"before" and "after" say the same.');
  return { value: problems.length ? null : value, problems };
}

// The model's verdict on a diagram: { ok: true } or { ok: false, problem, diagram }.
function readCheck(json, options) {
  if (!isObject(json) || typeof json.ok !== 'boolean') return { value: null, problems: ['It is not a JSON object with "ok": true or false.'] };
  if (json.ok) return { value: { ok: true }, problems: [] };
  const next = json.diagram ? readDiagram(json.diagram, options) : { value: null, problems: [] };
  return { value: { ok: false, problem: line(json.problem).slice(0, REASON_MAX) || 'the diagram does not match the change.', diagram: next.value }, problems: next.problems };
}

/* -------------------------------- Drawing ------------------------------- */
const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

// One side as SVG. `name`: "before" or "after". Text that must fit has data-right: how far it may go.
function drawSide(name, { boxes }) {
  const gap = 46;
  const height = Math.min(176, (704 - gap * (boxes.length - 1)) / boxes.length);
  const top = (HEIGHT - (height * boxes.length + gap * (boxes.length - 1))) / 2;
  const left = 56;
  const right = WIDTH - left;
  const round = 'fill="none" stroke-linecap="round" stroke-linejoin="round"';
  const parts = boxes.map((b, i) => {
    const y = top + i * (height + gap);
    const middle = y + height / 2;
    const color = b.mark ? COLOR[name] : COLOR.border;
    const chip = { width: 98, height: 50 };
    const arrow = i ? `<path d="M${WIDTH / 2} ${y - gap + 6}v${gap - 15}m-11-11l11 11 11-11" ${round} stroke="${b.mark ? color : COLOR.arrow}" stroke-width="5"/>` : '';
    const mark = b.mark ? `<rect x="${right - 24 - chip.width}" y="${y + 20}" width="${chip.width}" height="${chip.height}" rx="25" fill="${color}"/>` +
      `<text x="${right - 24 - chip.width / 2}" y="${y + 56}" text-anchor="middle" font-family="DiagramMono" font-weight="700" font-size="30" fill="${COLOR.ink}">${MARK[name]}</text>` : '';
    return `${arrow}<rect x="${left}" y="${y}" width="${right - left}" height="${height}" rx="22" fill="${COLOR.box}" stroke="${color}" stroke-width="${b.mark ? 5 : 3}"/>` +
      `<g transform="translate(92 ${middle - 42}) scale(3.5)" ${round} stroke="${b.mark ? color : COLOR.text}" stroke-width="1.7">${ICONS[b.icon]}</g>` +
      `<text x="216" y="${middle - 6}" font-weight="700" font-size="58" letter-spacing="0.5" fill="${COLOR.name}" data-right="${b.mark ? right - 48 - chip.width : right - 28}">${esc(b.name)}</text>` +
      `<text x="216" y="${middle + 48}" font-weight="500" font-size="42" letter-spacing="0.8" fill="${COLOR.text}" data-right="${right - 28}">${esc(b.text)}</text>${mark}`;
  });
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${WIDTH}" height="${HEIGHT}" viewBox="0 0 ${WIDTH} ${HEIGHT}" font-family="Diagram, DiagramExt, system-ui, sans-serif">` +
    `<rect width="${WIDTH}" height="${HEIGHT}" fill="${COLOR.background}"/>${parts.join('')}</svg>`;
}

let fonts;
// [{ family, weight, data }], data as base64
const readFonts = () => fonts || (fonts = [
  ['Diagram', '200 800', 'bricolage-grotesque-latin.woff2'], ['DiagramExt', '200 800', 'bricolage-grotesque-latin-ext.woff2'], ['DiagramMono', '700', 'jetbrains-mono-latin-700.woff2']
].map(([family, weight, file]) => ({ family, weight, data: fs.readFileSync(path.join(__dirname, 'fonts', file)).toString('base64') })));

module.exports = { WIDTH, HEIGHT, ICONS, NAME_MAX, TEXT_MAX, readDiagram, readCheck, drawSide, readFonts };
