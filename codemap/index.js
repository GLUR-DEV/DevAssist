const { execFile } = require('child_process');
const fs = require('fs');
const path = require('path');
const { git, trackedFiles } = require('../git');
const { languageOf, loadParsers, readFile } = require('./languages');
const { findLinks } = require('./links');
const { layout } = require('./layout');

// Code map: reads the committed files of a repository and builds the file that the portfolio website draws in 3D.
// Nothing leaves the computer here, and no AI model is used.

const SCHEMA = 1;
const CONTAINER = 'codemaps'; // public: the website's Worker reads it without signing in
const CONFIG_FILE = '.devassist/codemap.json';
const MAX_FILES = 400;
const MAX_FILE = 512 * 1024;
const MAX_ITEMS = 200; // per file
const MAX_LABEL = 80;

// Never on the map: libraries, build output, and code that a tool wrote
const SKIP = [
  /(^|\/)\./, /(^|\/)(node_modules|bin|obj|dist|build|vendor|output|__pycache__)\//i, /(^|\/)wwwroot\/lib\//i, /\.min\.(js|css)$/i,
  /\.(designer|g|g\.i|generated)\.cs$/i, /(^|\/)Migrations\/[^/]+\.cs$/i, /ModelSnapshot\.cs$/i, /(^|\/)AssemblyInfo\.cs$/i,
  /(^|\/)(_Imports\.razor|_ViewImports\.cshtml|GlobalUsings\.cs)$/
];

// 'Reference/' is a folder, '*' anything within a name, '**' anything. A pattern without a slash matches in every folder.
function ignorePattern(pattern) {
  const p = pattern.trim().replace(/\\/g, '/').replace(/^\.?\//, '');
  const body = p.split(/(\*\*\/?|\*|\?)/).map((part) => (part === '**/' ? '(?:.*/)?' : part === '**' ? '.*' : part === '*' ? '[^/]*' : part === '?' ? '[^/]'
    : part.replace(/[.+^${}()|[\]\\]/g, '\\$&'))).join('');
  return new RegExp(`${p.replace(/\/$/, '').includes('/') || pattern.trim().startsWith('/') ? '^' : '(?:^|/)'}${body}${p.endsWith('/') ? '' : '(?:/|$)'}`, 'i');
}

// { ignore, links } from the text of the set-up file. Throws a plain message about the first mistake.
function parseConfig(text) {
  let json;
  try { json = JSON.parse(text.replace(/^\uFEFF/, '')); } catch (err) { throw new Error(`${CONFIG_FILE} is not valid JSON: ${err.message}`); }
  const { ignore = [], links = [] } = json || {};
  if (!Array.isArray(ignore) || ignore.some((p) => typeof p !== 'string' || !p.trim())) throw new Error(`"ignore" in ${CONFIG_FILE} must be a list of paths.`);
  const isLink = (l) => l && typeof l.from === 'string' && typeof l.to === 'string' && (l.label === undefined || (typeof l.label === 'string' && l.label.length <= MAX_LABEL));
  if (!Array.isArray(links) || !links.every(isLink)) throw new Error(`"links" in ${CONFIG_FILE} must be a list of { "from", "to" }, with an optional "label" of up to ${MAX_LABEL} characters.`);
  return { ignore, links };
}

function readConfig(root) {
  let text;
  try { text = fs.readFileSync(path.join(root, CONFIG_FILE), 'utf8'); } catch { return { ignore: [], links: [] }; }
  return parseConfig(text);
}

// `sources` is [{ path, text }]. Returns { folders, files, links, warnings }.
async function buildGraph(sources, config, rootName = '/') {
  const warnings = [];
  const parsers = await loadParsers();
  const read = sources.map(({ path: file, text }) => {
    const lang = languageOf(file);
    const clean = text.replace(/^\uFEFF/, '');
    return { path: file, lang, lines: clean ? clean.replace(/\r?\n$/, '').split('\n').length : 0, facts: readFile(parsers, lang, clean) };
  }).sort((a, b) => (a.path < b.path ? -1 : 1));

  const broken = read.filter((f) => f.facts.broken).map((f) => f.path);
  if (broken.length) warnings.push(`Only partly understood, so something may be missing: ${broken.join(', ')}.`);
  const { links, unclear } = findLinks(read);
  if (unclear.length) warnings.push(`Several types share these names, so links to them were left out: ${unclear.join(', ')}.`);

  const index = new Map(read.map((f, i) => [f.path, i]));
  for (const { from, to, label } of config.links) {
    const [a, b] = [from, to].map((p) => index.get(p.replace(/\\/g, '/').replace(/^\.?\//, '')));
    if (a === undefined || b === undefined || a === b) {
      warnings.push(`The link from ${from} to ${to} in ${CONFIG_FILE} was left out: ${a === b && a !== undefined ? 'it is the same file' : `${a === undefined ? from : to} is not on the map`}.`);
      continue;
    }
    const existing = links.findIndex((l) => l.from === a && l.to === b);
    if (existing >= 0) links.splice(existing, 1);
    links.push({ from: a, to: b, kind: 'manual', ...(label && label.trim() ? { label: label.trim() } : {}) });
  }
  links.sort((a, b) => a.from - b.from || a.to - b.to);

  const dirs = [...new Set(read.map((f) => path.posix.dirname(f.path)))].sort();
  const placed = read.map((f) => ({ folder: dirs.indexOf(path.posix.dirname(f.path)) }));
  const places = layout(dirs.length, placed, links);
  const files = read.map((f, i) => ({
    id: i, folder: placed[i].folder, path: f.path, lang: f.lang, lines: f.lines, pos: places.files[i],
    items: f.facts.items.sort((a, b) => a.line - b.line).slice(0, MAX_ITEMS).map(({ kind, name, line, members }) => ({ kind, name, line, ...(members.length ? { members } : {}) }))
  }));
  const linked = new Set(links.flatMap((l) => [l.from, l.to]));
  const alone = files.filter((f) => !linked.has(f.id)).map((f) => f.path);
  if (alone.length) warnings.push(`No links were found for: ${alone.join(', ')}. You can add links by hand, or ignore files, in ${CONFIG_FILE}.`);
  return { folders: dirs.map((d, i) => ({ id: i, name: d === '.' ? rootName : path.posix.basename(d), path: d === '.' ? '' : d, ...places.folders[i] })), files, links, warnings };
}

// The text of `files` (paths) at `ref`, read by one git process: starting one for every file takes seconds on Windows.
function readAll(root, ref, files) {
  return new Promise((resolve, reject) => {
    const child = execFile('git', ['cat-file', '--batch'], { cwd: root, encoding: 'buffer', maxBuffer: 256 * 1024 * 1024 }, (err, out) => {
      if (err) return reject(new Error(err.message));
      const texts = [];
      let at = 0;
      for (const file of files) {
        const end = out.indexOf(10, at); // "<hash> blob <size>", the file, and a line break
        const size = Number((/ blob (\d+)$/.exec(out.toString('utf8', at, end)) || [])[1]);
        if (end < 0 || !Number.isFinite(size)) return reject(new Error(`git could not read ${file}.`));
        texts.push(out.toString('utf8', end + 1, end + 1 + size));
        at = end + 1 + size + 1;
      }
      resolve(texts);
    });
    child.stdin.on('error', () => { /* the callback above reports it */ });
    child.stdin.end(files.map((f) => `${ref}:${f}\n`).join(''));
  });
}

// The committed source files at `ref`: { sources, skipped }. Files over the size limit are named in `skipped`.
async function readSources(root, ref, config) {
  const ignore = [...SKIP, ...config.ignore.map(ignorePattern)];
  const wanted = (await trackedFiles(root, ref)).filter((f) => languageOf(f.path) && f.size && !f.path.includes('\n') && !ignore.some((re) => re.test(f.path)));
  const files = wanted.filter((f) => f.size <= MAX_FILE);
  if (!files.length) throw new Error('no source files were found in the last commit. The code map reads C#, Razor, JavaScript, Python, HTML, CSS and SQL.');
  if (files.length > MAX_FILES) throw new Error(`there are ${files.length} source files, and a map can hold ${MAX_FILES}. Leave some out with "ignore" in ${CONFIG_FILE}.`);
  const texts = await readAll(root, ref, files.map((f) => f.path));
  return { sources: files.map((f, i) => ({ path: f.path, text: texts[i] })), skipped: wanted.filter((f) => f.size > MAX_FILE).map((f) => f.path) };
}

// Changes to tracked files that the map does not show, because it is made from the last commit
const hasUncommitted = async (root) => !!(await git(root, ['status', '--porcelain', '--untracked-files=no'])).trim();

// Whether two maps show the same. The commit, version and date alone don't count as a difference.
function sameMap(a, b) {
  const shown = (map) => JSON.stringify({ ...map, commit: '', version: '', generated: '' });
  return shown(a) === shown(b);
}

module.exports = { SCHEMA, CONTAINER, CONFIG_FILE, sameMap, parseConfig, readConfig, ignorePattern, buildGraph, readSources, hasUncommitted };
