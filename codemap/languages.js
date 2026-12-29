const path = require('path');

// Code map: reads one source file at a time and lists what it declares and what it mentions. C#, JavaScript and Python
// go through Tree-sitter; Razor, HTML, CSS and SQL through simple rules. links.js turns the mentions into links.
//
// Every reader returns some of these:
//   items       [{ kind, name, line, members }] shown when a file is expanded
//   types       C# types: [{ name, partial }], with `namespace` and `usings` to tell equal names apart. Not the ones inside
//               another type: other files reach those through the outer one
//   refs        names of types it uses; `bases` are the ones it inherits from or implements
//   statics     X in X.Something: a type, or a property that this file can't tell from one
//   extensions  extension methods it declares; `calls` are the methods and functions it calls
//   globals     names a classic script shares with the other scripts on its page; `declared` are all names of its own
//   imports     what it imports; `paths` are other texts that look like file names
//   components, pages, partials, routes, hrefs: Razor and HTML
//   tables, sql: tables it creates, and texts that may hold SQL

const DIR = path.join(__dirname, 'parsers');
const LANGUAGES = {
  '.cs': 'csharp', '.razor': 'razor', '.cshtml': 'razor', '.js': 'js', '.mjs': 'js', '.cjs': 'js', '.jsx': 'js',
  '.py': 'python', '.html': 'html', '.htm': 'html', '.css': 'css', '.sql': 'sql'
};
const languageOf = (file) => LANGUAGES[path.posix.extname(file).toLowerCase()] || '';
const GRAMMARS = { csharp: 'tree-sitter-c_sharp.wasm', js: 'tree-sitter-javascript.wasm', python: 'tree-sitter-python.wasm' };

let loading;
function loadParsers() {
  if (!loading) {
    loading = (async () => {
      const { Parser, Language } = require('./parsers/web-tree-sitter.cjs');
      await Parser.init({ locateFile: (name) => path.join(DIR, name) });
      const parsers = {};
      for (const [id, file] of Object.entries(GRAMMARS)) {
        parsers[id] = new Parser();
        parsers[id].setLanguage(await Language.load(path.join(DIR, file)));
      }
      return parsers;
    })();
    loading.catch(() => { loading = null; }); // so the next run can try again
  }
  return loading;
}

// Calls visit(node, field, parents) for every node; parents is [{ type, field }], nearest last. Return false to skip what is inside.
function walk(tree, visit) {
  const cursor = tree.walk();
  const parents = [];
  const step = () => {
    do {
      const node = cursor.currentNode;
      const field = cursor.currentFieldName;
      if (visit(node, field, parents) !== false && cursor.gotoFirstChild()) {
        parents.push({ type: node.type, field });
        step();
        parents.pop();
        cursor.gotoParent();
      }
    } while (cursor.gotoNextSibling());
  };
  step();
  cursor.delete();
}

const facts = () => ({
  items: [], types: [], namespace: '', usings: new Set(), refs: new Set(), statics: new Set(), bases: new Set(), extensions: new Set(), calls: new Set(),
  globals: new Set(), declared: new Set(), isModule: false, imports: [], paths: new Set(), components: new Set(), pages: new Set(),
  partials: new Set(), routes: new Set(), hrefs: new Set(), tables: new Set(), sql: [], broken: false
});
const lineOf = (node) => node.startPosition.row + 1;
const nameOf = (node) => { const n = node.childForFieldName('name'); return n ? n.text : ''; };

const FILE_NAME = /^(?:~?\/|(?:\.{1,2}\/)+)?[\w-][\w\-.]*(?:\/[\w\-.]+)*\.(?:m?js|cjs|jsx|html?|css|py)(?=$|[?#])/i;
const SQL_TEXT = /\b(?:FROM|INTO|UPDATE|JOIN|TABLE)\s+\w/;
function addText(f, text) {
  const file = FILE_NAME.exec(text.trim());
  if (file) f.paths.add(file[0]);
  else if (SQL_TEXT.test(text)) f.sql.push(text);
}

/* --------------------------------- C# ---------------------------------- */
function addUsing(f, text) {
  const m = /^using\s+(static\s+)?([\w.]+)$/.exec(text.trim());
  if (m && m[1]) f.refs.add(m[2].split('.').pop());
  else if (m) f.usings.add(m[2]);
}

const CS_TYPES = {
  class_declaration: 'class', record_declaration: 'record', struct_declaration: 'struct', interface_declaration: 'interface', enum_declaration: 'enum'
};
const CS_TYPE_FIELDS = new Set(['type', 'returns']);
const CS_TYPE_PARENTS = new Set(['type_argument_list', 'array_type', 'nullable_type', 'pointer_type', 'ref_type', 'constant_pattern', 'type_parameter_constraint', 'type_pattern']);

function readCSharp(parser, text, f = facts(), firstLine = 1, inRazor = false) {
  const tree = parser.parse(inRazor ? `class __Razor {${text}}` : text);
  const types = [];
  const methods = [];
  const statics = new Set(); // Name.Something: a type, unless this file has something else by that name
  if (tree.rootNode.hasError) f.broken = true;
  walk(tree, (node, field, parents) => {
    const { type } = node;
    const parent = parents[parents.length - 1] || {};
    if (type === 'using_directive') {
      addUsing(f, node.text.replace(/^global\s+/, '').replace(/\s*;$/, ''));
      return false;
    }
    if (type === 'namespace_declaration' || type === 'file_scoped_namespace_declaration') f.namespace = f.namespace || nameOf(node);
    if (field === 'name' && /namespace_declaration$/.test(parent.type)) return false;
    if (CS_TYPES[type]) {
      const partial = node.children.some((c) => c.type === 'modifier' && c.text === 'partial');
      types.push({ kind: CS_TYPES[type], name: nameOf(node), line: lineOf(node), partial, nested: parents.some((p) => CS_TYPES[p.type]), start: node.startIndex, end: node.endIndex });
    } else if (type === 'method_declaration' || type === 'local_function_statement') {
      const inside = parents.some((p) => p.type === 'block');
      if (!inside) methods.push({ name: nameOf(node), line: lineOf(node), start: node.startIndex });
      const params = node.childForFieldName('parameters');
      const first = params && params.namedChildren.find((c) => c.type === 'parameter');
      if (first && first.children.some((c) => c.type === 'modifier' && c.text === 'this')) f.extensions.add(nameOf(node));
    } else if (type === 'string_literal_content' || type === 'raw_string_content') addText(f, node.text);
    else if (type === 'verbatim_string_literal') addText(f, node.text.slice(2, -1));
    if (type !== 'identifier') return true;

    const name = node.text;
    // Foo<Bar>: Foo stands where the whole of it stands
    const at = parent.type === 'generic_name' ? { field: parent.field, parent: parents[parents.length - 2] || {} } : { field, parent };
    if (at.parent.type === 'attribute') { f.refs.add(name); f.refs.add(`${name}Attribute`); }
    else if (at.parent.type === 'base_list' || at.parent.type === 'primary_constructor_base_type') { f.refs.add(name); f.bases.add(name); }
    else if (at.parent.type === 'member_access_expression' || at.parent.type === 'member_binding_expression') {
      if (at.field === 'name') f.calls.add(name);
      else statics.add(name);
    } else if (at.parent.type === 'qualified_name' || CS_TYPE_PARENTS.has(at.parent.type) || CS_TYPE_FIELDS.has(at.field)) f.refs.add(name);
    else if (at.parent.type === 'as_expression' || at.parent.type === 'is_expression') { if (at.field === 'right') f.refs.add(name); }
    else if (at.field === 'name') f.declared.add(name);
    return true;
  });
  tree.delete();
  for (const name of statics) if (!f.declared.has(name) || types.some((t) => t.name === name)) f.statics.add(name);

  const shift = firstLine - 1;
  const owner = (m) => types.filter((t) => t.start <= m.start && m.start < t.end).sort((a, b) => (a.end - a.start) - (b.end - b.start))[0];
  for (const t of types) t.members = [];
  for (const m of methods) {
    const item = { name: m.name, line: m.line + shift };
    const t = owner(m);
    if (t && t.name !== '__Razor') t.members.push(item);
    else f.items.push({ kind: 'function', ...item, members: [] });
  }
  for (const t of types) {
    if (t.name === '__Razor' || !t.name) continue;
    f.items.push({ kind: t.kind, name: t.name, line: t.line + shift, members: t.members });
    if (!t.nested) f.types.push({ name: t.name, partial: t.partial });
  }
  return f;
}

/* ------------------------------ JavaScript ------------------------------ */
const JS_FUNCTIONS = new Set(['arrow_function', 'function_expression', 'function_declaration', 'generator_function', 'generator_function_declaration']);

function readJs(parser, text) {
  const f = facts();
  const tree = parser.parse(text);
  f.broken = tree.rootNode.hasError;
  const add = (kind, node, name, members = []) => { if (name) f.items.push({ kind, name, line: lineOf(node), members }); };
  const methodsOf = (body) => (body ? body.namedChildren : []).filter((c) => c.type === 'method_definition')
    .map((c) => ({ name: nameOf(c), line: lineOf(c) }));

  // The outermost code. A file wrapped in one (() => { … })() or a DOMContentLoaded listener is looked at from the inside.
  const top = (nodes, shared) => {
    for (let node of nodes) {
      if (node.type === 'export_statement') {
        const value = node.childForFieldName('value');
        if (value && value.type === 'object') for (const m of methodsOf(value)) f.items.push({ kind: 'function', ...m, members: [] });
        node = node.childForFieldName('declaration') || node;
      }
      if (node.type === 'function_declaration' || node.type === 'generator_function_declaration') {
        add('function', node, nameOf(node));
        if (shared) f.globals.add(nameOf(node));
      } else if (node.type === 'class_declaration') {
        add('class', node, nameOf(node), methodsOf(node.childForFieldName('body')));
        if (shared) f.globals.add(nameOf(node));
      } else if (node.type === 'lexical_declaration' || node.type === 'variable_declaration') {
        for (const d of node.namedChildren.filter((c) => c.type === 'variable_declarator')) {
          const id = d.childForFieldName('name');
          const value = d.childForFieldName('value');
          if (!id || id.type !== 'identifier') continue;
          if (shared) f.globals.add(id.text);
          if (value && value.type === 'class') add('class', d, id.text, methodsOf(value.childForFieldName('body')));
          else if (value && JS_FUNCTIONS.has(value.type)) add('function', d, id.text);
        }
      } else if (node.type === 'expression_statement') {
        const call = node.namedChildren[0];
        if (!call || call.type !== 'call_expression') continue;
        let fn = call.childForFieldName('function');
        while (fn && fn.type === 'parenthesized_expression') fn = fn.namedChildren[0];
        if (fn && fn.type === 'member_expression') {
          const args = call.childForFieldName('arguments').namedChildren;
          fn = args[0] && /DOMContentLoaded/.test(args[0].text) ? args[1] : null;
        }
        const body = fn && JS_FUNCTIONS.has(fn.type) ? fn.childForFieldName('body') : null;
        if (body && body.type === 'statement_block') top(body.namedChildren, false);
      }
    }
  };
  top(tree.rootNode.namedChildren, true);

  walk(tree, (node, field, parents) => {
    const parent = parents[parents.length - 1] || {};
    if (node.type === 'import_statement' || node.type === 'export_statement') {
      f.isModule = true;
      const source = node.childForFieldName('source');
      if (source) f.imports.push(source.text.slice(1, -1));
    } else if (node.type === 'call_expression') {
      const fn = node.childForFieldName('function');
      const arg = node.childForFieldName('arguments');
      const first = arg && arg.namedChildren && arg.namedChildren[0];
      if (fn && fn.type === 'identifier') f.calls.add(fn.text);
      if (fn && (fn.text === 'require' || fn.type === 'import') && first && first.type === 'string') {
        f.imports.push(first.text.slice(1, -1));
        if (fn.text === 'require') f.isModule = true;
      }
    } else if (node.type === 'identifier') {
      if (field === 'name' || field === 'parameter' || /^(formal_parameters|array_pattern|rest_pattern|import_specifier|import_clause|namespace_import|assignment_pattern)$/.test(parent.type)) f.declared.add(node.text);
    } else if (node.type === 'shorthand_property_identifier_pattern') f.declared.add(node.text);
    else if (node.type === 'string_fragment') addText(f, node.text);
    return true;
  });
  tree.delete();
  if (f.isModule) f.globals.clear();
  return f;
}

/* -------------------------------- Python ------------------------------- */
function readPython(parser, text) {
  const f = facts();
  const tree = parser.parse(text);
  f.broken = tree.rootNode.hasError;
  const inner = (node) => (node.type === 'decorated_definition' ? node.childForFieldName('definition') : node);
  for (const node of tree.rootNode.namedChildren.map(inner)) {
    if (node.type === 'function_definition') f.items.push({ kind: 'function', name: nameOf(node), line: lineOf(node), members: [] });
    if (node.type === 'class_definition') {
      const members = node.childForFieldName('body').namedChildren.map(inner).filter((c) => c.type === 'function_definition').map((c) => ({ name: nameOf(c), line: lineOf(c) }));
      f.items.push({ kind: 'class', name: nameOf(node), line: lineOf(node), members });
    }
  }
  const plain = (node) => (node.type === 'aliased_import' ? node.childForFieldName('name') : node).text;
  walk(tree, (node) => {
    if (node.type === 'import_statement') {
      for (const c of node.namedChildren) f.imports.push({ module: plain(c), level: 0, names: [] });
      return false;
    }
    if (node.type === 'import_from_statement') {
      const from = node.childForFieldName('module_name');
      const [, dots, module] = /^(\.*)(.*)$/.exec(from.text);
      const names = node.namedChildren.filter((c) => c.id !== from.id && (c.type === 'dotted_name' || c.type === 'aliased_import')).map(plain);
      f.imports.push({ module, level: dots.length, names });
      return false;
    }
    if (node.type === 'string_content') {
      const app = /^([A-Za-z_][\w.]*):[A-Za-z_]\w*$/.exec(node.text); // "api.main:app", as uvicorn takes it
      if (app) f.imports.push({ module: app[1], level: 0, names: [], isApp: true });
      else addText(f, node.text);
    }
    return true;
  });
  tree.delete();
  return f;
}

/* ------------------------ HTML, Razor, CSS, SQL ------------------------- */
const blank = (text, re) => text.replace(re, (m) => m.replace(/[^\n]/g, ' ')); // keeps the line numbers

function readHtml(text, f = facts()) {
  for (const [, name, , value] of blank(text, /<!--[\s\S]*?-->|<base\s[^>]*>/g).matchAll(/\s(src|href|srcset|data-[\w-]+)\s*=\s*(["'])(.*?)\2/gi)) {
    for (const word of value.split(/[\s,]+/)) addText(f, word.replace(/^@Assets\["|"\]$/g, ''));
    if (name.toLowerCase() === 'href' && /^[\w/.~-]*$/.test(value)) f.hrefs.add(value);
  }
  return f;
}

// The text between the brace at `open` and its partner, passing over strings and comments. '' when there is none.
function block(text, open) {
  let depth = 0;
  const token = /"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])'|\/\/[^\n]*|\/\*[\s\S]*?\*\/|[{}]/g;
  token.lastIndex = open;
  for (let m; (m = token.exec(text));) {
    if (m[0] === '{') depth++;
    else if (m[0] === '}' && --depth === 0) return text.slice(open + 1, m.index);
  }
  return '';
}

function readRazor(parser, source) {
  const f = facts();
  let text = blank(blank(source, /@\*[\s\S]*?\*@/g), /<!--[\s\S]*?-->/g);
  for (const m of text.matchAll(/^\s*@(using\s+.+)$/gm)) addUsing(f, m[1]);
  for (const m of text.matchAll(/^\s*@page\s+"([^"]*)"/gm)) f.routes.add(m[1].replace(/^\/|\/$/g, '').toLowerCase());
  for (const m of text.matchAll(/^\s*@(model|inherits|implements|inject|layout)\s+(.+)$/gm)) {
    // A word after a type is only a name: "@inject ApiClient Api", "@model (int Index, Row Row)"
    for (const w of (m[2].match(/(?<![\w>\]?)]\s+)(?<![\w.])[\w.]+/g) || []).map((x) => x.split('.').pop())) { f.refs.add(w); if (m[1] === 'inherits' || m[1] === 'implements') f.bases.add(w); }
  }
  const code = [];
  for (const m of text.matchAll(/@(?:(code|functions)\s*)?\{/g)) {
    const open = m.index + m[0].length - 1;
    const body = block(text, open);
    if (body) code.push({ body, open, isMembers: !!m[1] });
  }
  for (const { body, open, isMembers } of code) {
    const line = text.slice(0, open).split('\n').length;
    readCSharp(parser, isMembers ? body : `void __Body() {${body}}`, f, line, true);
    text = text.slice(0, open) + blank(text.slice(open, open + body.length + 2), /[\s\S]+/g) + text.slice(open + body.length + 2);
  }
  f.items = f.items.filter((i) => i.name !== '__Body');
  f.broken = false; // markup inside a code block is normal here
  for (const m of text.matchAll(/(?<![\w.])([A-Z]\w*)(?=\.[A-Z])|\bnew\s+([A-Z]\w*)|\btypeof\(\s*(?:\w+\.)*([A-Z]\w*)/g)) {
    if (!m[1]) f.refs.add(m[2] || m[3]);
    else if (!f.declared.has(m[1])) f.statics.add(m[1]);
  }
  for (const m of source.matchAll(/(?<!\w)<([A-Z]\w*)/g)) f.components.add(m[1]);
  for (const m of source.matchAll(/\basp-page="([\w./]+)"/g)) f.pages.add(m[1]);
  for (const m of source.matchAll(/<partial\s[^>]*?name="(\w+)"|\bPartial(?:Async)?\(\s*"(\w+)"|\bLayout\s*=\s*"(\w+)"/g)) f.partials.add(m[1] || m[2] || m[3]);
  return readHtml(text, f);
}

function readCss(text) {
  const f = facts();
  for (const m of blank(text, /\/\*[\s\S]*?\*\//g).matchAll(/@import\s+(?:url\(\s*)?["']?([^"')\s;]+)/g)) f.imports.push(m[1]);
  return f;
}

function readSql(text) {
  const f = facts();
  const code = blank(blank(text, /--[^\n]*/g), /\/\*[\s\S]*?\*\//g);
  for (const m of code.matchAll(/\bCREATE\s+(TABLE|VIEW)\s+(?:IF\s+NOT\s+EXISTS\s+)?(?:\w+\.)?["'`[]?(\w+)/gi)) {
    f.items.push({ kind: m[1].toLowerCase(), name: m[2], line: code.slice(0, m.index).split('\n').length, members: [] });
    f.tables.add(m[2]);
  }
  f.sql.push(code);
  return f;
}

function readFile(parsers, lang, text) {
  switch (lang) {
    case 'csharp': return readCSharp(parsers.csharp, text);
    case 'js': return readJs(parsers.js, text);
    case 'python': return readPython(parsers.python, text);
    case 'razor': return readRazor(parsers.csharp, text);
    case 'html': return readHtml(text);
    case 'css': return readCss(text);
    case 'sql': return readSql(text);
    default: return facts();
  }
}

module.exports = { languageOf, loadParsers, readFile };
