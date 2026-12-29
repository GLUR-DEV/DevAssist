const crypto = require('crypto');
const { get, api } = require('./profile');

// Portfolio highlights: reads a project's published changelogs from the portfolio website and turns the model's picks
// into a draft file for the website's admin app. The file format and its limits are described in the admin's README
// ("Highlight drafts"). Dates, versions and links come from the changelogs, git and GitHub, never from the model.

const DEFAULT_SITE = 'https://glursolutions.com';
const DRAFT_CONTAINER = 'highlight-drafts'; // private; the admin app reads it
const STEPS = /^===STEP \d===[ \t]*$/m;
const NOTES_MAX = 2500; // characters of each version's GitHub release notes that are sent
const DIFF_MAX = 45 * 1024; // characters of code sent for each highlight
const DIFF_FILE_MAX = 12 * 1024; // so one big file can't push out the rest
const DIFF_SKIP = /(^|\/)(package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml)$|\.(lock|min\.js|min\.css|map|svg)$|(^|\/)(node_modules|bin|obj|dist|vendor)\/|\.Designer\.cs$|ModelSnapshot\.cs$/i;
const MATCH_DAYS = 1.5; // how far a commit may be from its changelog's date
const MATCH_MIN = 0.2;
const MATCH_LINK = 0.6; // sure enough to link to the commit, when the next best is this far behind:
const MATCH_LEAD = 0.25;
const MAX_HIGHLIGHTS = 8;
const MAX_MILESTONES = 8;
const LIMITS = { area: 40, title: 120, problem: 400, fix: 400, result: 300, why: 400, text: 200, shortDescription: 300, summary: 1000, tools: 200, timeframe: 80 };

/* ------------------------------- Website -------------------------------- */
// 'https://example.com' from what was typed in Settings, or '' when it is not a plain https address.
function siteOrigin(value) {
  try {
    const u = new URL(String(value || '').trim() || DEFAULT_SITE);
    return u.protocol === 'https:' && !u.username ? u.origin : '';
  } catch {
    return '';
  }
}

async function siteJson(site, path, token) {
  const r = await get(site + path, token);
  let json = null;
  try { json = JSON.parse(r.body); } catch { /* reported below */ }
  if (r.status !== 200 || !json) throw new Error(`${new URL(site).hostname} answered HTTP ${r.status} for ${path}.`);
  return json;
}

// Runs `task` for every item, at most `size` at a time. Results keep the order of `items`.
async function pool(items, size, task) {
  const out = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await task(items[i]);
    }
  }));
  return out;
}

const listProjects = async (site, token) => {
  const list = await siteJson(site, '/api/projects', token);
  if (!Array.isArray(list)) throw new Error('the website returned an unexpected project list.');
  return list.filter((p) => /^[a-z0-9-]{1,80}$/.test(p.slug));
};

const compareVersions = (a, b) => {
  const x = a.split('.').map(Number);
  const y = b.split('.').map(Number);
  return x[0] - y[0] || x[1] - y[1] || x[2] - y[2];
};
const newest = (versions) => versions.slice().sort(compareVersions).pop() || '';
const cleanVersion = (v) => String(v || '').trim().replace(/^v/i, '');

// One project as its page on the website gets it
const readProjectPage = (site, slug, token) => siteJson(site, `/api/projects/${slug}`, token);

// { project, skills, versions: ['1.0.0', …] oldest first } for one project on the website.
async function readProject(site, slug, token) {
  const [project, skills, log] = await Promise.all([
    readProjectPage(site, slug, token),
    siteJson(site, '/api/technologies', token),
    siteJson(site, `/api/changelog/${slug}`, token)
  ]);
  const versions = (log.versions || []).map((v) => String(v.version)).filter((v) => /^\d{1,4}\.\d{1,4}\.\d{1,4}$/.test(v));
  return { project, skills: skills.map((s) => s.label), versions: versions.sort(compareVersions) };
}

// [{ version, date, text }]. A version whose changelog can't be read is left out, unless all of them fail.
async function readChangelogs(site, slug, versions, token) {
  let problem;
  const logs = await pool(versions, 6, async (version) => {
    try {
      const { markdown } = await siteJson(site, `/api/changelog/${slug}/${version.replace(/\./g, '-')}`, token);
      const text = String(markdown || '').replace(/^# Changelog\s*/i, '').trim();
      if (!text) return null;
      return { version, text, date: (/^## .*?(\d{4}-\d{2}-\d{2})/m.exec(text) || [])[1] || '' };
    } catch (err) {
      problem = err;
      return null;
    }
  });
  const read = logs.filter(Boolean);
  if (!read.length && problem) throw problem;
  return read;
}

// Map of version -> release notes for the published GitHub releases. Read without signing in, so a private
// repository has none and its highlights get no links that visitors could not open.
async function readReleases(repo, token) {
  const [owner, name] = repo.split('/');
  try {
    const list = await api(`/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/releases?per_page=100`, token);
    return {
      isPublic: true,
      notes: new Map(list.filter((r) => !r.draft && /^v\d/.test(r.tag_name)).map((r) => [cleanVersion(r.tag_name), String(r.body || '')]))
    };
  } catch (err) {
    if (err.status === 404) return { isPublic: false, notes: new Map() };
    throw err;
  }
}

/* -------------------------------- Prompts ------------------------------- */
const splitPreset = (text) => {
  const [pick, write, plan, look, describe, check] = text.split(STEPS).map((s) => s.trim());
  if (!check) throw new Error('the PortfolioHighlights preset needs the lines "===STEP 2===" to "===STEP 6===".');
  return { pick, write, plan, look, describe, check };
};

const skillsSection = (skills) => `## Skills on the website\n${skills.join(', ') || '(none)'}\n`;

// `approved`: { highlights, milestones } when adding to an approved page, else null.
function pickPrompt(preset, { project, skills, logs, notes, approved, date }) {
  const line = (label, value) => `${label}: ${value || '(empty)'}\n`;
  let out = `Date: ${date}\n\n${preset}\n\n## Project\n` + line('Title', project.title) + line('Short description', project.shortDescription) +
    line('Summary', project.summary) + line('Role', project.role) + line('Tools', project.tools) + line('Timeframe', project.timeframe) +
    line('Skills', (project.technologies || []).map((t) => t.label).join(', ')) + `\n${skillsSection(skills)}`;
  if (approved) {
    out += '\n## Already approved\n' + approved.highlights.map((h) => `- Highlight, v${h.version}, ${h.area}: ${h.title}`)
      .concat(approved.milestones.map((m) => `- Milestone, v${m.version}: ${m.text}`)).join('\n') + '\n';
  }
  out += '\n## Version history\n';
  for (const l of logs) {
    out += `\n=====BEGIN v${l.version}=====\n${l.text}\n`;
    const note = String(notes.get(l.version) || '').replace(/^#+ Full Changelog[\s\S]*$/m, '').trim();
    if (note) out += `\n--- Release notes ---\n${note.slice(0, NOTES_MAX)}\n`;
    out += '=====END=====\n';
  }
  return out + '\n## Your task now\nReply with the JSON object only.';
}

// Keeps the parts of a diff worth reading: no lockfiles or generated files, and no single file taking all the room.
function trimDiff(diff) {
  let out = '';
  let left = 0;
  for (const section of String(diff || '').split(/^(?=diff --git )/m)) {
    const name = (/^diff --git a\/(.+?) b\//.exec(section) || [])[1];
    if (!name || DIFF_SKIP.test(name)) continue;
    const part = section.length > DIFF_FILE_MAX ? section.slice(0, DIFF_FILE_MAX) + '\n(The rest of this file\'s changes were left out.)\n' : section;
    if (out.length + part.length > DIFF_MAX) { left++; continue; }
    out += part;
  }
  return out.trim() + (left ? `\n(${left} more changed file(s) were left out.)` : '');
}

const isNear = (log, commit) => Math.abs(Date.parse(commit.date) - Date.parse(log.date)) <= MATCH_DAYS * 864e5;

// True when a commit message names one of `versions` other than `version`. "v1.0.4.0" does not name 1.0.4.
const namesOther = (subject, version, versions) =>
  [...subject.matchAll(/(?<![\d.])(\d+\.\d+\.\d+)(?!\.?\d)/g)].some((m) => m[1] !== version && versions.includes(m[1]));

// Finds the commits behind a changelog when no commit message names its version: those from around the same day whose
// changed lines contain the names the changelog puts in backticks. Rare names count for more than common ones.
// `commits`: [{ hash, date, diff }]. Returns { matches: [{ hash, score }], sure }: up to 3, best first, score 0 to 1.
function matchCommits(log, commits) {
  const near = commits.filter((c) => isNear(log, c))
    .map((c) => ({ hash: c.hash, lines: c.diff.split('\n').filter((l) => /^[+-](?![+-]{2} )/.test(l)).join('\n') }));
  const terms = [...new Set([...log.text.matchAll(/`([^`\n]{4,80})`/g)].map((m) => m[1].replace(/\(\)$/, '')))]
    .filter((t) => !/^[\w./-]+\.(html|css|js|md|json|toml|cs|cshtml|py|ts)$/i.test(t)); // a file name says little about which commit
  const weights = terms.map((t) => { const n = near.filter((c) => c.lines.includes(t)).length; return n ? 1 / n : 1; });
  const total = weights.reduce((a, b) => a + b, 0);
  if (terms.length < 3) return { matches: [], sure: false }; // too little to go on
  const matches = near.map((c) => ({ hash: c.hash, score: terms.reduce((sum, t, i) => sum + (c.lines.includes(t) ? weights[i] : 0), 0) / total }))
    .filter((c) => c.score >= MATCH_MIN).sort((a, b) => b.score - a.score).slice(0, 3);
  const lead = matches.length ? matches[0].score - (matches[1] ? matches[1].score : 0) : 0;
  return { matches, sure: lead >= MATCH_LEAD && matches[0].score >= MATCH_LINK };
}

// `diffs`: Map of version -> { text, guessed }. `guessed` = the commits were found by matchCommits.
function writePrompt(preset, picks, { skills, logs, diffs, date }) {
  let out = `Date: ${date}\n\n${preset}\n\n${skillsSection(skills)}\n## Highlights to write\n`;
  const shown = new Set();
  picks.forEach((h, i) => {
    out += `\n### id ${i + 1}, v${h.version}\nArea: ${h.area}\nTitle: ${h.title}\nWhy it was chosen: ${h.why || ''}\n`;
    if (shown.has(h.version)) { out += `(The changelog and diff of v${h.version} are given above.)\n`; return; }
    shown.add(h.version);
    out += `=====BEGIN CHANGELOG=====\n${logs.find((l) => l.version === h.version).text}\n=====END CHANGELOG=====\n`;
    const { text, guessed } = diffs.get(h.version) || {};
    const diff = trimDiff(text);
    if (diff && guessed) out += '(These commits were found by a text search. Use only what clearly belongs to the changelog, and ignore the rest. They may be incomplete, so do not leave the highlight out because of them.)\n';
    out += diff ? `=====BEGIN DIFF=====\n${diff}\n=====END DIFF=====\n` : '(No diff is available.)\n';
  });
  return out + '\n## Your task now\nReply with the JSON object only.';
}

const retryPrompt = (prompt, reply, problems) =>
  `${prompt}\n\n## Correction\nYour previous reply is below. It has these problems:\n${problems.map((p) => `- ${p}`).join('\n')}\n` +
  `Fix them, change nothing else, and reply with the complete JSON object only.\n\n=====BEGIN PREVIOUS REPLY=====\n${reply}\n=====END PREVIOUS REPLY=====`;

/* -------------------------------- Replies ------------------------------- */
// The JSON object in a reply, even with a code fence or a sentence around it. null when there is none.
function parseReply(text) {
  const from = text.indexOf('{');
  const to = text.lastIndexOf('}');
  if (from < 0 || to < from) return null;
  try {
    const json = JSON.parse(text.slice(from, to + 1));
    return json && typeof json === 'object' ? json : null;
  } catch {
    return null;
  }
}

const str = (v) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : '');
const names = (v) => [...new Set((Array.isArray(v) ? v : []).map((s) => str(s).replace(/,/g, ' ')).filter(Boolean))];
const objects = (v) => (Array.isArray(v) ? v : []).filter((x) => x && typeof x === 'object');

function tooLong(problems, name, item, keys) {
  for (const key of keys) {
    if (str(item[key]).length > LIMITS[key]) problems.push(`${name}: "${key}" is ${str(item[key]).length} characters; the most allowed is ${LIMITS[key]}.`);
  }
}

// Step 1. Returns { value, problems }. `value` holds only the usable parts; it is null when nothing could be read.
function readPicks(reply, versions, isAddition) {
  const json = parseReply(reply);
  if (!json) return { value: null, problems: ['It is not a valid JSON object.'] };
  const problems = [];
  const known = (name, v) => {
    if (versions.includes(v)) return true;
    problems.push(`${name}: version "${v}" is not in the version history.`);
    return false;
  };
  const highlights = [];
  objects(json.highlights).forEach((h, i) => {
    const name = `Highlight ${i + 1}`;
    const pick = { version: cleanVersion(h.version), area: str(h.area), title: str(h.title), why: str(h.why) };
    if (!known(name, pick.version)) return;
    if (!pick.area || !pick.title) { problems.push(`${name}: "area" and "title" are required.`); return; }
    highlights.push(pick);
  });
  const milestones = [];
  objects(json.milestones).forEach((m, i) => {
    const name = `Milestone ${i + 1}`;
    const item = { version: cleanVersion(m.version), text: str(m.text) };
    if (!known(name, item.version)) return;
    if (!item.text) { problems.push(`${name}: "text" is required.`); return; }
    tooLong(problems, name, item, ['text']);
    if (milestones.some((x) => x.version === item.version)) { problems.push(`${name}: v${item.version} is listed twice.`); return; }
    milestones.push(item);
  });
  if (!highlights.length && !isAddition) problems.push('There are no usable highlights.');
  const s = json.suggestions && typeof json.suggestions === 'object' ? json.suggestions : {};
  const suggestions = { skills: names(s.skills) };
  for (const key of ['shortDescription', 'summary', 'tools', 'timeframe']) suggestions[key] = str(s[key]) || null;
  tooLong(problems, 'Suggestions', suggestions, ['shortDescription', 'summary', 'tools', 'timeframe']);
  return {
    value: { highlights: highlights.slice(0, MAX_HIGHLIGHTS), milestones: milestones.slice(0, MAX_MILESTONES), suggestions },
    problems
  };
}

// Step 2. Returns { value: [highlights], problems }; `value` is null when nothing could be read.
function readTexts(reply, picks) {
  const json = parseReply(reply);
  if (!json || !Array.isArray(json.highlights)) return { value: null, problems: ['It is not a JSON object with a "highlights" list.'] };
  const problems = [];
  const value = [];
  const used = new Set();
  for (const h of objects(json.highlights)) {
    const pick = picks[Number(h.id) - 1];
    if (!pick || used.has(pick)) { problems.push(`"id" ${JSON.stringify(h.id)} is not in the list, or is used twice.`); continue; }
    const name = `Highlight with id ${h.id}`;
    const item = {
      version: pick.version, area: str(h.area) || pick.area, title: str(h.title) || pick.title,
      problem: str(h.problem), fix: str(h.fix), result: str(h.result) || null, skills: names(h.skills).slice(0, 6), why: str(h.why) || pick.why
    };
    if (!item.problem || !item.fix) { problems.push(`${name}: "problem" and "fix" are required.`); continue; }
    tooLong(problems, name, item, ['area', 'title', 'problem', 'fix', 'result', 'why']);
    used.add(pick);
    value.push(item);
  }
  return { value, problems };
}

/* --------------------------------- Draft -------------------------------- */
// The file the admin app imports. `commits`: Map of version -> pushed commit hash, for versions without a release.
// `key` stays with a highlight after it is published, so its pictures can be taken again.
function buildDraft({ repo, mode, logs, highlights, milestones, suggestions, releases, commits }) {
  const dateOf = (v) => logs.find((l) => l.version === v).date;
  return {
    schema: 1,
    repository: repo,
    mode,
    fromVersion: logs[0].version,
    toVersion: logs[logs.length - 1].version,
    highlights: highlights.map((h) => {
      const hasRelease = releases.notes.has(h.version);
      return {
        area: h.area, version: h.version, title: h.title, problem: h.problem, fix: h.fix, result: h.result, skills: h.skills,
        hasRelease, commit: !hasRelease && releases.isPublic ? commits.get(h.version) || null : null, why: h.why,
        key: crypto.randomBytes(6).toString('hex')
      };
    }),
    milestones: milestones.filter((m) => dateOf(m.version)).map((m) => ({ date: dateOf(m.version), version: m.version, text: m.text }))
      .sort((a, b) => compareVersions(a.version, b.version)),
    suggestions
  };
}

// Where the admin app looks: a folder per repository, in lower case.
const draftBlobName = (repo, now, prefix = '') => `${repo.toLowerCase()}/${prefix}${now.toISOString().slice(0, 19).replace(/:/g, '-')}Z.json`;

// New pictures for highlights the admin already has. `entries`: [{ key, pictures }].
const buildPicturesDraft = (repo, entries) => ({ schema: 1, repository: repo, mode: 'pictures', highlights: entries });

module.exports = {
  DEFAULT_SITE, DRAFT_CONTAINER, pool, siteOrigin, listProjects, readProjectPage, readProject, readChangelogs, readReleases, compareVersions, newest,
  splitPreset, pickPrompt, writePrompt, retryPrompt, trimDiff, isNear, namesOther, matchCommits, parseReply, readPicks, readTexts, buildDraft, buildPicturesDraft, draftBlobName
};
