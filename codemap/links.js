const path = require('path').posix;

// Code map: turns what languages.js read into links between files. A name that could mean more than one file is left out,
// never guessed.

// Strongest first: a pair of files gets one link per direction, of the first kind that applies
const KINDS = ['manual', 'import', 'inherit', 'use', 'page', 'reference'];
const WEB_ROOT = /(^|\/)(public|wwwroot|static)$/;

function findLinks(files) {
  const byPath = new Map(files.map((f, i) => [f.path, i]));
  const found = new Map(); // 'from>to' -> kind
  const unclear = new Set();
  const add = (from, to, kind) => {
    if (to === undefined || to === from) return;
    const key = `${from}>${to}`;
    if (!found.has(key) || KINDS.indexOf(kind) < KINDS.indexOf(found.get(key))) found.set(key, kind);
  };

  const collect = (pick) => {
    const map = new Map();
    files.forEach((f, i) => { for (const name of pick(f)) map.set(name, [...(map.get(name) || []), i]); });
    return map;
  };
  const only = (list) => (list && list.length === 1 ? list[0] : undefined);
  const base = (f) => path.basename(f.path, path.extname(f.path));
  const isComponent = (f) => f.path.endsWith('.razor');
  const types = collect((f) => new Set(f.facts.types.map((t) => t.name)));
  const components = collect((f) => (isComponent(f) ? [base(f)] : []));
  const views = collect((f) => (f.path.endsWith('.cshtml') ? [base(f)] : []));
  const extensions = collect((f) => f.facts.extensions);
  const globals = collect((f) => f.facts.globals);
  const routes = collect((f) => f.facts.routes);
  const modules = collect((f) => (f.lang === 'python' ? [base(f)] : [])); // for "main:app", which may start in another folder
  const tables = collect((f) => f.facts.tables);

  // The folders web addresses start from
  const roots = new Set(['']);
  for (const f of files) {
    for (let dir = path.dirname(f.path); dir !== '.'; dir = path.dirname(dir)) if (WEB_ROOT.test(dir)) roots.add(dir);
  }

  const resolvePath = (from, value, endings = ['']) => {
    const name = value.replace(/^~/, '').replace(/[?#].*$/, '');
    const dirs = name.startsWith('/') ? [...roots] : [path.dirname(from.path), ...roots];
    const hits = dirs.map((dir) => endings.map((end) => byPath.get(path.join(dir, name + end))).find((i) => i !== undefined));
    if (!name.startsWith('/') && hits[0] !== undefined) return hits[0];
    return only([...new Set(hits.filter((i) => i !== undefined))]);
  };

  // C#: several types can share a name. The namespace of the file and its usings decide.
  const resolveType = (from, name) => {
    const list = types.get(name);
    if (!list || list.length < 2) return list || [];
    const { namespace, usings } = from.facts;
    const near = list.filter((i) => {
      const ns = files[i].facts.namespace;
      return ns && (ns === namespace || namespace.startsWith(`${ns}.`) || usings.has(ns));
    });
    const left = near.length ? near : list;
    if (left.length === 1) return left;
    if (left.every((i) => files[i].facts.types.some((t) => t.name === name && t.partial))) return left; // one type over several files
    unclear.add(name);
    return [];
  };

  const resolveModule = (from, module, level) => {
    const name = module.replace(/\./g, '/');
    const start = path.dirname(from.path);
    const dirs = [];
    if (level) dirs.push(path.join(start, ...Array(level - 1).fill('..')));
    else for (let dir = start; ; dir = path.dirname(dir)) { dirs.push(dir); if (dir === '.') break; }
    for (const dir of dirs) {
      const hit = byPath.get(path.join(dir, `${name}.py`)) ?? byPath.get(path.join(dir, name, '__init__.py'));
      if (hit !== undefined) return hit;
    }
    return undefined;
  };

  // Partials and layouts: the page's folder, the folders above it, or a Shared folder
  const resolveView = (from, name) => {
    for (let dir = path.dirname(from.path); ; dir = path.dirname(dir)) {
      const hit = byPath.get(path.join(dir, `${name}.cshtml`)) ?? byPath.get(path.join(dir, 'Shared', `${name}.cshtml`));
      if (hit !== undefined) return hit;
      if (dir === '.') return only(views.get(name));
    }
  };

  files.forEach((file, i) => {
    const { facts, lang } = file;
    const code = byPath.get(`${file.path}.cs`); // Page.cshtml and Page.cshtml.cs
    if (code !== undefined) add(i, code, 'use');

    if (lang === 'python') {
      for (const { module, level, names, isApp } of facts.imports) {
        const inside = names.map((n) => resolveModule(file, module ? `${module}.${n}` : n, level));
        inside.forEach((to) => add(i, to, 'import'));
        if (module && (!names.length || inside.some((to) => to === undefined))) add(i, resolveModule(file, module, level) ?? (isApp ? only(modules.get(module)) : undefined), 'import');
      }
    } else {
      for (const name of facts.imports) if (lang === 'css' || /^[./]/.test(name)) add(i, resolvePath(file, name, ['', '.js', '.mjs', '.cjs', '.jsx', '/index.js']), 'import');
    }
    for (const name of facts.paths) add(i, resolvePath(file, name), lang === 'html' || lang === 'razor' ? (/\.html?$/i.test(name) ? 'page' : 'import') : 'reference');

    if (lang === 'csharp' || lang === 'razor') {
      for (const name of new Set([...facts.refs, ...facts.statics])) for (const to of resolveType(file, name)) add(i, to, facts.bases.has(name) ? 'inherit' : 'use');
      for (const name of facts.refs) if (!types.has(name)) add(i, only(components.get(name)), 'use'); // MapRazorComponents<App>()
      for (const name of facts.calls) add(i, only(extensions.get(name)), 'use');
      for (const name of facts.components) add(i, only(components.get(name)), 'use');
      for (const name of facts.partials) add(i, resolveView(file, name), 'use');
      for (const name of facts.pages) {
        const root = file.path.split('/').lastIndexOf('Pages');
        const dir = name.startsWith('/') ? file.path.split('/').slice(0, root + 1).join('/') : path.dirname(file.path);
        add(i, byPath.get(path.join(dir, `${name}.cshtml`)), 'page');
      }
    }
    if (lang === 'razor') for (const href of facts.hrefs) add(i, only(routes.get(href.replace(/^\/|\/$/g, '').toLowerCase())), 'page');
    if (lang === 'html') for (const href of facts.hrefs) if (/\w$/.test(href) && !/\.\w+$/.test(href)) add(i, resolvePath(file, href, ['.html']), 'page');

    // Classic scripts share their names with the other scripts on the page
    if (lang === 'js' && !facts.isModule) {
      for (const name of facts.calls) {
        const to = facts.declared.has(name) ? undefined : only((globals.get(name) || []).filter((o) => path.dirname(files[o].path) === path.dirname(file.path)));
        add(i, to, 'use');
      }
    }
    for (const text of facts.sql) for (const m of text.matchAll(/\b(?:FROM|INTO|UPDATE|JOIN|TABLE|ON)\s+["'`[]?(\w+)/gi)) add(i, only(tables.get(m[1])), 'use');
  });

  const links = [...found].map(([key, kind]) => {
    const [from, to] = key.split('>').map(Number);
    return { from, to, kind };
  });
  return { links, unclear: [...unclear].sort() };
}

module.exports = { findLinks };
