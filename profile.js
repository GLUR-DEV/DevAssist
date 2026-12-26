const https = require('https');

// GitHub profile READMEs: reads a person's public profile and repositories, and turns the short tokens the
// presets work with into the banner, cards and icons. Requests carry no token, so private repositories are never seen.

const USER_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
const TIMEOUT = 20 * 1000;
const README_MAX = 5000; // characters of each repository's README that are sent
const MAX_DETAILS = 20; // repositories read in full; GitHub allows 60 requests an hour without signing in

/* ------------------------------- GitHub -------------------------------- */
// GET that follows redirects (renamed repositories). Resolves with { status, headers, body }.
function get(url, token, hops = 3) {
  return new Promise((resolve, reject) => {
    const headers = { 'User-Agent': 'DevAssist-VSCode' };
    if (new URL(url).hostname === 'api.github.com') {
      headers.Accept = 'application/vnd.github+json';
      headers['X-GitHub-Api-Version'] = '2022-11-28';
    }
    const req = https.get(url, { headers }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && hops > 0) {
        res.resume();
        const next = new URL(res.headers.location, url);
        if (next.protocol !== 'https:') return reject(new Error(`${new URL(url).hostname} redirected to an address that is not https.`));
        return resolve(get(next.href, token, hops - 1));
      }
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (c) => (body += c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
    });
    req.setTimeout(TIMEOUT, () => req.destroy(new Error(`${new URL(url).hostname} took too long to answer.`)));
    req.on('error', reject);
    if (token) token.onCancellationRequested(() => req.destroy(new Error('Cancelled.')));
  });
}

async function api(path, token) {
  const r = await get(`https://api.github.com${path}`, token);
  let json = null;
  try { json = JSON.parse(r.body); } catch { /* reported below */ }
  if (r.status === 200 && json) return json;
  if ((r.status === 403 || r.status === 429) && r.headers['x-ratelimit-remaining'] === '0') {
    const at = new Date(Number(r.headers['x-ratelimit-reset']) * 1000);
    throw new Error(`GitHub's hourly limit for requests without sign-in is used up. Try again after ${at.toLocaleTimeString()}.`);
  }
  const err = new Error((json && json.message) || `GitHub answered HTTP ${r.status}.`);
  err.status = r.status;
  throw err;
}

// A repository's README.md on its default branch, or '' when it has none.
async function rawReadme(user, repo, token) {
  const r = await get(`https://raw.githubusercontent.com/${user}/${encodeURIComponent(repo)}/HEAD/README.md`, token);
  if (r.status === 200) return r.body;
  if (r.status === 404) return '';
  throw new Error(`could not read the README of ${repo} (HTTP ${r.status}).`);
}

// { user, readme, repos }: the profile, the live profile README ('' if none) and the public repositories,
// most recently pushed first, without the profile repository itself.
async function fetchProfile(login, token) {
  let user;
  try {
    user = await api(`/users/${login}`, token);
  } catch (err) {
    throw err.status === 404 ? new Error(`there is no GitHub user called "${login}".`) : err;
  }
  if (user.type !== 'User') throw new Error(`"${login}" is an organisation. Enter your own GitHub username in Settings.`);
  const [repos, readme] = await Promise.all([
    api(`/users/${user.login}/repos?per_page=100&sort=pushed`, token),
    rawReadme(user.login, user.login, token)
  ]);
  return { user, readme, repos: repos.filter((r) => !r.private && r.name.toLowerCase() !== user.login.toLowerCase()) };
}

// Adds each repository's languages and the start of its README.
function fetchDetails(login, repos, token) {
  return Promise.all(repos.slice(0, MAX_DETAILS).map(async (repo) => {
    const [languages, readme] = await Promise.all([
      api(`/repos/${login}/${encodeURIComponent(repo.name)}/languages`, token),
      rawReadme(login, repo.name, token)
    ]);
    return { ...repo, languages, readme };
  }));
}

function languageShares(languages) {
  const entries = Object.entries(languages || {});
  const total = entries.reduce((n, [, bytes]) => n + bytes, 0);
  return entries.map(([name, bytes]) => [name, Math.round((bytes / total) * 100)])
    .filter(([, pct]) => pct >= 1).map(([name, pct]) => `${name} ${pct}%`).join(', ');
}

// The facts sent to the model. `others` are repositories it should know about but not feature.
function profileFacts(user, repos, others) {
  const line = (label, value) => (value ? `${label}: ${value}\n` : '');
  let out = '## GitHub profile\n' + line('Username', user.login) + line('Name', user.name) + line('Bio', user.bio) +
    line('Company', user.company) + line('Location', user.location) + line('Website', user.blog) + line('Public email', user.email);
  out += '\n## Repositories\n';
  for (const r of repos) {
    out += `\n### ${r.name}\n` + line('URL', r.html_url) + line('Description', r.description) + line('Live site', r.homepage) +
      line('Languages', languageShares(r.languages)) + line('Topics', (r.topics || []).join(', ')) +
      line('Archived', r.archived && 'yes') + line('Last push', String(r.pushed_at || '').slice(0, 10));
    const readme = String(r.readme || '').trim();
    if (readme) {
      out += `=====BEGIN README OF ${r.name}=====\n${readme.slice(0, README_MAX)}\n` +
        (readme.length > README_MAX ? '(cut off here)\n' : '') + '=====END README=====\n';
    }
  }
  if (others.length) {
    out += '\n## Other repositories\n' + others.map((r) => `- ${r.name}${r.language ? ` (${r.language})` : ''}: ${r.html_url}`).join('\n') + '\n';
  }
  return out;
}

/* ------------------------------- Tokens -------------------------------- */
// The presets see and write these, one per line except skills; the saved README holds the HTML they stand for:
//   {{banner: Name | Tagline | Small line}}
//   {{link: Label | logo | address}}
//   {{heading: Text}}   {{group: Text}}
//   {{card: Title | Description | tech, tech | Label address | Label address}}   (2 cards to a row)
//     The card itself opens the first address; any others become buttons under it.
//   {{skill: Label | logo}}
// Every image is an SVG in assets/, with a light and a dark version. Expanding and collapsing are exact
// opposites, so lines nobody edits come back unchanged.
const ICON_URLS = [ // pinned; the first release still has the Microsoft and LinkedIn logos
  'https://cdn.jsdelivr.net/npm/simple-icons@9.21.0/icons/',
  'https://cdn.jsdelivr.net/npm/simple-icons@13.21.0/icons/'
];
const DATABASE_ICON = 'M12 2C7 2 3 3.600 3 5.500v2C3 9.400 7 11 12 11s9-1.600 9-3.500v-2C21 3.600 17 2 12 2zM3 10.500v3C3 15.400 7 17 12 17s9-1.600 9-3.500v-3c-1.500 1.700-5 2.500-9 2.500s-7.500-.8-9-2.500zM3 16.500v2C3 20.400 7 22 12 22s9-1.600 9-3.500v-2c-1.500 1.700-5 2.500-9 2.500s-7.500-.8-9-2.500z';
const LOGO_ALIASES = { java: 'openjdk', css: 'css3', html: 'html5', email: 'gmail', website: 'googlechrome', azure: 'microsoftazure', net: 'dotnet', netmaui: 'dotnet', aspnetcore: 'dotnet' };
const THEMES = ['dark', 'light'];
const ASSET_FILE = /^(banner|link|heading|group|card|cardlink|skill)(-[a-z0-9-]+)?-(dark|light)\.svg$/; // what DevAssist generates
const URL_RE = /^(https?:\/\/|mailto:)[^\s|]+$/i;

const escapeHtml = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const unescapeHtml = (s) => String(s).replace(/&quot;/g, '"').replace(/&gt;/g, '>').replace(/&lt;/g, '<').replace(/&amp;/g, '&');
const slugOf = (s) => String(s).toLowerCase().replace(/#/g, '-sharp').replace(/\+/g, '-plus').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'x';

function logoSlug(value) {
  const slug = String(value || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  return LOGO_ALIASES[slug] || slug;
}

// `name` is the file without its theme; `attrs` are extra attributes for the image.
function picture(name, alt, attrs = '') {
  return `<picture><source media="(prefers-color-scheme: dark)" srcset="assets/${name}-dark.svg"><img alt="${escapeHtml(alt)}" src="assets/${name}-light.svg"${attrs}></picture>`;
}
const anchor = (url, html, title) => `<a href="${escapeHtml(url)}"${title ? ` title="${escapeHtml(title)}"` : ''}>${html}</a>`;
const bannerHtml = (parts) => picture('banner', parts.join(' | '), ' width="100%"');
const linkHtml = (label, logo, url) => anchor(url, picture(`link-${slugOf(label)}--${logo}`, label));
const headingHtml = (kind, text) => `${kind === 'heading' ? '###' : '####'} ${picture(`${kind}-${slugOf(text)}`, text)}`;
const skillHtml = (label, logo) => picture(`skill-${slugOf(label)}--${logo}`, label);

// { title, description, tech, links: [{ label, url }] } from a card token's body, or null when it can't be used.
function parseCard(body) {
  const parts = body.split('|').map((p) => p.trim());
  const links = parts.slice(3).map((p) => /^(.+?)\s+(\S+)$/.exec(p)).filter((m) => m && URL_RE.test(m[2])).slice(0, 3)
    .map((m) => ({ label: m[1], url: m[2] }));
  if (!parts[0] || !links.length) return null;
  return { title: parts[0].replace(/: /g, ' - '), description: parts[1] || '', tech: (parts[2] || '').split(',').map((t) => t.trim()).filter(Boolean), links };
}
const cardToken = (c) => `{{card: ${[c.title, c.description, c.tech.join(', '), ...c.links.map((l) => `${l.label} ${l.url}`)].join(' | ')}}}`;
const needsButtons = (cards) => cards.some((c) => c.links.length > 1);
const cardLinkName = (link, count) => `cardlink-${slugOf(link.label)}-${count}`;

// One row: the cards side by side, each opening its first link. Further links are buttons below the card that
// together are as wide as it is; a blank image holds the place of a card without any.
function cardRowHtml(cards) {
  const width = (n) => ` width="${Math.floor(4900 / n) / 100}%"`;
  const tops = cards.map((c) => anchor(c.links[0].url, picture(`card-${slugOf(c.title)}`, `${c.title}: ${c.description} [${c.tech.join(', ')}]`, width(1)), c.links[0].label));
  const buttons = cards.map(({ links: [, ...more] }) => more.map((l) => anchor(l.url, picture(cardLinkName(l, more.length), l.label, width(more.length)))).join('') ||
    picture('cardlink-blank', '', width(1)));
  const below = needsButtons(cards) ? `<br>\n${buttons.join('\n')}\n` : '';
  return `<p align="center">\n${tops.join('\n')}\n${below}</p>`;
}

// { text, assets }: `assets` maps each image's name to what renderAssets needs to draw it.
function expandTokens(text) {
  const assets = {};
  const rows = text.replace(/(?:^\{\{\s*card\s*:[^{}\n]*\}\}[ \t]*(?:\n+|$))+/gm, (block) => {
    const found = [...block.matchAll(/\{\{\s*card\s*:([^{}\n]*)\}\}/g)].map((m) => ({ raw: m[0], card: parseCard(m[1]) }));
    const cards = found.filter((f) => f.card).map((f) => f.card);
    const out = [];
    for (let i = 0; i < cards.length; i += 2) {
      const row = cards.slice(i, i + 2);
      out.push(cardRowHtml(row));
      if (needsButtons(row) && row.some((c) => c.links.length < 2)) assets['cardlink-blank'] = { kind: 'blank' };
    }
    for (const c of cards) {
      assets[`card-${slugOf(c.title)}`] = { kind: 'card', card: c };
      const more = c.links.slice(1);
      for (const l of more) assets[cardLinkName(l, more.length)] = { kind: 'cardlink', label: l.label, count: more.length };
    }
    out.push(...found.filter((f) => !f.card).map((f) => f.raw)); // left as it is, so nothing disappears unnoticed
    return out.join('\n\n') + /\n*$/.exec(block)[0];
  });
  const out = rows.replace(/\{\{\s*(banner|link|heading|group|skill)\s*:\s*([^{}\n]*?)\s*\}\}/g, (all, kind, body) => {
    const parts = body.split('|').map((p) => p.trim());
    if (!parts[0]) return '';
    if (kind === 'banner') {
      if (assets.banner) return ''; // one banner only
      const banner = [parts[0], parts[1] || '', parts[2] || ''];
      while (!banner[banner.length - 1]) banner.pop();
      assets.banner = { kind, parts: banner };
      return bannerHtml(banner);
    }
    if (kind === 'heading' || kind === 'group') {
      assets[`${kind}-${slugOf(body)}`] = { kind, text: body };
      return headingHtml(kind, body);
    }
    const logo = logoSlug(parts[1]) || 'none';
    if (kind === 'link' && !URL_RE.test(parts[2] || '')) return escapeHtml(parts[0]);
    assets[`${kind}-${slugOf(parts[0])}--${logo}`] = { kind, label: parts[0], logo };
    return kind === 'link' ? linkHtml(parts[0], logo, parts[2]) : skillHtml(parts[0], logo);
  });
  return { text: out, assets };
}

// Turns HTML written by expandTokens back into tokens. Anything that isn't exactly that HTML is left alone.
function collapseTokens(text) {
  const nl = text.includes('\r\n') ? '\r\n' : '\n';
  let t = text.replace(/\r\n/g, '\n');
  const images = (html) => [...html.matchAll(/<a href="([^"]*)"(?: title="([^"]*)")?><picture><source [^>]*><img alt="([^"]*)"[^>]*><\/picture><\/a>/g)]
    .map((m) => ({ url: unescapeHtml(m[1]), title: unescapeHtml(m[2] || ''), alt: unescapeHtml(m[3]) }));
  t = t.replace(/<p align="center">\n(.*assets\/card-[\s\S]*?)\n(?:<br>\n([\s\S]*?)\n)?<\/p>/g, (all, top, bottom = '') => {
    const buttons = bottom.split('\n').map(images);
    const cards = images(top).map((img, i) => {
      const m = /^(.*?): (.*) \[(.*)\]$/.exec(img.alt);
      return m && { title: m[1], description: m[2], tech: m[3] ? m[3].split(', ') : [], links: [{ label: img.title, url: img.url }, ...(buttons[i] || []).map((b) => ({ label: b.alt, url: b.url }))] };
    });
    if (!cards.length || cards.some((c) => !c) || cardRowHtml(cards) !== all) return all;
    return cards.map(cardToken).join('\n');
  });
  t = t.replace(/(\{\{card: [^\n]*\}\})\n\n(?=\{\{card: )/g, '$1\n'); // rows become one list of cards again
  t = t.replace(/(?:(#{3,4}) |<a href="([^"]*)">)?<picture><source [^>]*><img alt="([^"]*)" src="assets\/(banner|link|heading|group|skill)(?:-[a-z0-9-]*?(?:--([a-z0-9]+))?)?-light\.svg"[^>]*><\/picture>(?:<\/a>)?/g, (all, hashes, href, rawAlt, kind, logo) => {
    const label = unescapeHtml(rawAlt);
    if (kind === 'banner') return bannerHtml(label.split(' | ')) === all ? `{{banner: ${label}}}` : all;
    if (hashes) return headingHtml(kind, label) === all ? `{{${kind}: ${label}}}` : all;
    if (kind === 'link') return linkHtml(label, logo, unescapeHtml(href || '')) === all ? `{{link: ${label} | ${logo} | ${unescapeHtml(href)}}}` : all;
    return skillHtml(label, logo) === all ? `{{skill: ${label} | ${logo}}}` : all;
  });
  return nl === '\n' ? t : t.replace(/\n/g, nl);
}

// Web and email addresses in the README (before tokens are expanded) that the facts don't contain.
function unknownLinks(text, facts) {
  const clean = (u) => u.toLowerCase().replace(/^mailto:/, '').replace(/^https?:\/\/(www\.)?/, '').replace(/[/#?.,]+$/, '');
  const known = facts.toLowerCase();
  const found = (text.match(/(?:https?:\/\/|mailto:)[^\s|(){}<>"'\]]+/gi) || []).filter((u) => !known.includes(clean(u)));
  return [...new Set(found)];
}

/* ------------------------------- Images -------------------------------- */
// The colours of glursolutions.com, and a light counterpart.
const COLORS = {
  dark: { bg: '#1b1e1d', surface: '#242826', edge: '#3a403d', strong: '#e4e8e5', text: '#b4bdb8', accent: '#7fb896', second: '#c98577', pill: '#1b1e1d', a: '#5fcd96', b: '#7fb896', c: '#c98577', glow: 0.5 },
  light: { bg: '#f4f8f5', surface: '#f4f8f5', edge: '#c9d6ce', strong: '#1b1e1d', text: '#4a534e', accent: '#2f6b4b', second: '#a05a4c', pill: '#e0ece5', a: '#8fd9b3', b: '#a9d6bd', c: '#e5b3a8', glow: 0.75 }
};
const FONT_CSS = '.s{font-family:"Segoe UI",-apple-system,BlinkMacSystemFont,Roboto,Helvetica,Arial,sans-serif}.m{font-family:ui-monospace,"Cascadia Code",Consolas,Menlo,monospace}';
const cut = (s, max) => (s.length > max ? s.slice(0, max - 1).trimEnd() + '…' : s);

function wrapWords(text, width, maxLines = 99) {
  const lines = [''];
  for (const word of text.split(/\s+/).filter(Boolean)) {
    const last = lines[lines.length - 1];
    if (last && last.length + 1 + word.length > width) lines.push(word);
    else lines[lines.length - 1] = last ? `${last} ${word}` : word;
  }
  const kept = lines.slice(0, maxLines).filter(Boolean).map((l) => cut(l, width));
  if (lines.length > maxLines) kept[maxLines - 1] = cut(kept[maxLines - 1] + ' …', width);
  return kept;
}

function svg(width, height, label, body, css = '') {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-label="${escapeHtml(label)}">\n<style>${FONT_CSS}${css}</style>\n${body}\n</svg>\n`;
}
const line = (x, y, cls, size, fill, text, attrs = '') => `<text x="${x}" y="${y}" class="${cls}" font-size="${size}" fill="${fill}"${attrs}>${escapeHtml(text)}</text>`;
const box = (w, h, r, c) => `<rect x="1" y="1" width="${w - 2}" height="${h - 2}" rx="${r}" fill="${c.surface}" stroke="${c.edge}" stroke-width="1.500"/>`;

// A logo `size` pixels wide, or the label's first letters when there is no logo of that name.
function logoSvg(icon, label, x, y, size, color) {
  if (icon) return `<path transform="translate(${x} ${y}) scale(${size / 24})" fill="${color}" d="${icon}"/>`;
  return line(x + size / 2, y + size * 0.72, 'm', Math.round(size * 0.6), color, label.replace(/[^A-Za-z0-9#+]/g, '').slice(0, 2), ' font-weight="700" text-anchor="middle"');
}

// Text on the left, slow glowing shapes on the right that stand still for people who prefer reduced motion.
// Long text gets smaller, then is cut, so it can't run off the edge.
function bannerSvg(theme, [name, tagline = '', small = '']) {
  const c = COLORS[theme];
  const nameText = cut(name, 40);
  const nameSize = Math.min(56, Math.floor(700 / (0.58 * nameText.length)));
  let size = 25;
  let lines = wrapWords(tagline, 42);
  if (lines.length > 2) { size = 20; lines = wrapWords(tagline, 54, 2); }
  const step = Math.round(size * 1.4);
  const height = nameSize + (lines.length ? 14 + lines.length * step : 0) + (small ? 38 : 0);
  let y = Math.round((260 - height) / 2 + nameSize * 0.82);
  const text = [line(48, y, 's', nameSize, c.strong, nameText, ' font-weight="700"')];
  y += 14 + Math.round(nameSize * 0.1);
  for (const l of lines) text.push(line(48, (y += step), 's', size, c.text, l));
  if (small) text.push(line(48, y + 42, 'm', 18, c.accent, cut(small, 60)));
  return svg(840, 260, [name, tagline, small].filter(Boolean).join('. '), `<defs>
<clipPath id="p"><rect width="840" height="260" rx="14"/></clipPath>
<filter id="f" x="-60%" y="-60%" width="220%" height="220%"><feGaussianBlur stdDeviation="26"/></filter>
</defs>
<g clip-path="url(#p)">
<rect width="840" height="260" fill="${c.bg}"/>
<g class="g" filter="url(#f)" opacity="${c.glow}">
<ellipse cx="726" cy="66" rx="66" ry="58" fill="${c.a}"/>
<ellipse class="b" cx="664" cy="214" rx="54" ry="48" fill="${c.b}"/>
<ellipse class="c" cx="796" cy="196" rx="42" ry="46" fill="${c.c}"/>
</g>
</g>
<rect x=".5" y=".5" width="839" height="259" rx="13.500" fill="none" stroke="${c.edge}"/>
${text.join('\n')}`, `
.g ellipse{animation:a 22s ease-in-out infinite alternate}
.g .b{animation-name:b;animation-duration:28s}
.g .c{animation-name:c;animation-duration:25s}
@keyframes a{to{transform:translate(-46px,54px) scale(1.12)}}
@keyframes b{to{transform:translate(38px,-60px)}}
@keyframes c{to{transform:translate(-52px,-30px)}}
@media (prefers-reduced-motion:reduce){.g ellipse{animation:none}}
`);
}

function headingSvg(theme, text) {
  const c = COLORS[theme];
  const label = cut(text, 28);
  const from = Math.round((label.length + 3) * 34 * 0.6) + 26; // monospace, so the width is known closely enough
  const rule = from < 640 ? `<rect x="${from}" y="29" width="${640 - from}" height="4" rx="2" fill="url(#l)"/>` : '';
  return svg(640, 56, text, `<defs><linearGradient id="l"><stop stop-color="${c.accent}"/><stop offset=".6" stop-color="${c.second}"/><stop offset="1" stop-color="${c.second}" stop-opacity="0"/></linearGradient></defs>
<text x="0" y="41" class="m" font-size="34" font-weight="700" fill="${c.strong}"><tspan fill="${c.accent}">//</tspan> ${escapeHtml(label)}</text>
${rule}`);
}

function groupSvg(theme, text) {
  const c = COLORS[theme];
  const label = cut(text, 30);
  return svg(Math.round(label.length * 20 * 0.62) + 30, 32, text, `<rect x="0" y="5" width="5" height="22" rx="2.500" fill="${c.second}"/>\n${line(16, 23, 'm', 20, c.accent, label, ' font-weight="700"')}`);
}

function linkSvg(theme, label, icon) {
  const c = COLORS[theme];
  const text = cut(label, 24);
  const width = Math.round(text.length * 20 * 0.6) + 78;
  return svg(width, 52, label, `${box(width, 52, 12, c)}\n${logoSvg(icon, label, 18, 14, 24, c.accent)}\n${line(54, 33, 's', 20, c.strong, text, ' font-weight="600"')}`);
}

function skillSvg(theme, label, icon) {
  const c = COLORS[theme];
  const text = cut(label, 16);
  const size = Math.min(15, Math.floor(980 / (0.56 * text.length)) / 10);
  return svg(108, 108, label, `${box(108, 108, 14, c)}\n${logoSvg(icon, label, 30, 16, 48, c.accent)}\n${line(54, 91, 's', size, c.strong, text, ' font-weight="600" text-anchor="middle"')}`);
}

function cardSvg(theme, { title, description, tech }) {
  const c = COLORS[theme];
  const name = cut(title, 26);
  const lines = wrapWords(description, 43, 5).map((l, i) => line(28, 86 + i * 23, 's', 16, c.text, l));
  const pills = [];
  let x = 28;
  for (const t of tech) {
    const w = Math.round(t.length * 13 * 0.6) + 22;
    if (x + w > 396) break;
    pills.push(`<rect x="${x}" y="206" width="${w}" height="28" rx="14" fill="${c.pill}" stroke="${c.edge}"/>`, line(x + w / 2, 224.5, 'm', 13, c.accent, t, ' text-anchor="middle"'));
    x += w + 8;
  }
  return svg(414, 252, `${title}: ${description}`, `<defs>
<clipPath id="p"><rect x="1" y="1" width="412" height="250" rx="14"/></clipPath>
<filter id="f" x="-80%" y="-80%" width="260%" height="260%"><feGaussianBlur stdDeviation="24"/></filter>
</defs>
<g clip-path="url(#p)">
<rect width="414" height="252" fill="${c.surface}"/>
<ellipse cx="386" cy="14" rx="52" ry="34" fill="${c.a}" opacity="${c.glow * 0.6}" filter="url(#f)"/>
<rect width="7" height="252" fill="${c.accent}"/>
</g>
<rect x="1" y="1" width="412" height="250" rx="14" fill="none" stroke="${c.edge}" stroke-width="1.500"/>
${[line(28, 48, 's', 27, c.strong, name, ' font-weight="700"'), ...lines, ...pills].join('\n')}`);
}

// A button under a card. `count` buttons share the card's width.
function cardLinkSvg(theme, label, count) {
  const c = COLORS[theme];
  const width = Math.round(414 / count);
  return svg(width, 50, label, `<rect x="3" y="3" width="${width - 6}" height="42" rx="11" fill="${c.surface}" stroke="${c.accent}" stroke-width="1.500"/>\n${line(width / 2, 30, 's', 17, c.accent, cut(label, Math.floor(width / 11)), ' font-weight="600" text-anchor="middle"')}`);
}

// The path data of a logo, or '' when no such logo exists or it can't be downloaded.
async function loadIcon(slug, token) {
  if (slug === 'sql') return DATABASE_ICON;
  if (slug === 'none') return '';
  for (const base of ICON_URLS) {
    try {
      const r = await get(`${base}${slug}.svg`, token);
      const m = r.status === 200 && /<path d="([MmZzLlHhVvCcSsQqTtAaEe0-9 ,.+-]+)"/.exec(r.body);
      if (m) return m[1];
    } catch { /* offline: use letters instead */ }
  }
  return '';
}

// Draws the images expandTokens asked for: { files: { 'assets/x-dark.svg': svg }, missing: [logo names not found] }.
async function renderAssets(assets, token) {
  const slugs = [...new Set(Object.values(assets).map((a) => a.logo).filter(Boolean))];
  const icons = Object.fromEntries(await Promise.all(slugs.map(async (s) => [s, await loadIcon(s, token)])));
  const files = {};
  for (const [name, a] of Object.entries(assets)) {
    for (const theme of THEMES) {
      files[`assets/${name}-${theme}.svg`] = a.kind === 'banner' ? bannerSvg(theme, a.parts)
        : a.kind === 'heading' ? headingSvg(theme, a.text)
          : a.kind === 'group' ? groupSvg(theme, a.text)
            : a.kind === 'blank' ? svg(414, 50, '', '')
              : a.kind === 'card' ? cardSvg(theme, a.card)
              : a.kind === 'cardlink' ? cardLinkSvg(theme, a.label, a.count)
                : (a.kind === 'link' ? linkSvg : skillSvg)(theme, a.label, icons[a.logo]);
    }
  }
  return { files, missing: slugs.filter((s) => s !== 'none' && !icons[s]) };
}

module.exports = {
  get, api, USER_RE, MAX_DETAILS, ASSET_FILE, fetchProfile, fetchDetails, profileFacts,
  expandTokens, collapseTokens, unknownLinks, renderAssets
};
