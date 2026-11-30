const crypto = require('crypto');

// Builds the sidebar HTML. CSS and JS are inlined so nothing external has to load.
function getHtml(cspSource) {
  const nonce = crypto.randomBytes(16).toString('hex');
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}';" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<style nonce="${nonce}">
  * { box-sizing: border-box; }
  [hidden] { display: none !important; }
  body {
    padding: 12px;
    color: var(--vscode-foreground);
    font-family: var(--vscode-font-family);
    font-size: var(--vscode-font-size);
  }
  .composer { display: flex; flex-direction: column; gap: 8px; }
  input, textarea, select {
    width: 100%;
    padding: 6px 8px;
    color: var(--vscode-input-foreground);
    background: var(--vscode-input-background);
    border: 1px solid var(--vscode-input-border, var(--vscode-widget-border, transparent));
    border-radius: 4px;
    font-family: inherit;
    font-size: inherit;
    outline: none;
  }
  textarea {
    min-height: 110px;
    resize: vertical;
    font-family: var(--vscode-editor-font-family);
    font-size: var(--vscode-editor-font-size);
    line-height: 1.4;
  }
  input::placeholder, textarea::placeholder { color: var(--vscode-input-placeholderForeground); }
  input:focus, textarea:focus { border-color: var(--vscode-focusBorder); }
  .row { display: flex; gap: 8px; }
  button {
    font-family: inherit;
    font-size: inherit;
    border: 1px solid transparent;
    border-radius: 4px;
    padding: 6px 12px;
    cursor: pointer;
    color: var(--vscode-button-foreground);
    background: var(--vscode-button-background);
  }
  button:hover { background: var(--vscode-button-hoverBackground); }
  button:focus-visible { outline: 1px solid var(--vscode-focusBorder); outline-offset: 2px; }
  button.primary { flex: 1; }
  button.secondary {
    flex: 1;
    color: var(--vscode-button-secondaryForeground);
    background: var(--vscode-button-secondaryBackground);
  }
  button.secondary:hover { background: var(--vscode-button-secondaryHoverBackground); }
  button.ghost {
    padding: 2px 8px;
    font-size: 0.9em;
    color: var(--vscode-textLink-foreground);
    background: transparent;
  }
  button.ghost:hover { background: var(--vscode-toolbar-hoverBackground); }
  button.ghost.danger { color: var(--vscode-errorForeground); }
  .status { min-height: 16px; font-size: 0.85em; color: var(--vscode-descriptionForeground); }
  .status.ok { color: var(--vscode-testing-iconPassed, #3fb950); }
  .status.err { color: var(--vscode-errorForeground); }
  .section-head {
    display: flex; align-items: center; justify-content: space-between;
    margin: 18px 0 8px;
    font-size: 0.8em; font-weight: 600; letter-spacing: 0.06em; text-transform: uppercase;
    color: var(--vscode-descriptionForeground);
  }
  .count {
    padding: 0 6px; border-radius: 10px;
    color: var(--vscode-badge-foreground); background: var(--vscode-badge-background);
  }
  ul { list-style: none; margin: 8px 0 0; padding: 0; display: flex; flex-direction: column; gap: 6px; }
  li {
    padding: 8px 10px;
    border: 1px solid var(--vscode-widget-border, var(--vscode-panel-border, transparent));
    border-radius: 6px;
    background: var(--vscode-editorWidget-background, transparent);
  }
  li:hover { background: var(--vscode-list-hoverBackground); }
  .title { font-weight: 600; word-break: break-word; }
  .meta { margin-top: 2px; font-size: 0.8em; color: var(--vscode-descriptionForeground); }
  .snippet {
    margin-top: 6px; padding: 4px 6px; font-size: 0.85em; word-break: break-word;
    font-family: var(--vscode-editor-font-family);
    background: var(--vscode-textCodeBlock-background); border-radius: 4px;
  }
  .actions { display: flex; gap: 4px; margin-top: 6px; margin-left: -8px; }
  .settings { display: flex; flex-direction: column; gap: 8px; }
  .settings h2 { margin: 0 0 4px; font-size: 1.1em; }
  .settings label { display: flex; flex-direction: column; gap: 4px; font-size: 0.9em; }
  input.invalid { border-color: var(--vscode-inputValidation-errorBorder, var(--vscode-errorForeground)); }
  .gitstatus {
    margin-top: 10px; padding: 6px 8px; border-radius: 4px; font-size: 0.85em; word-break: break-word;
    color: var(--vscode-descriptionForeground);
    background: var(--vscode-textCodeBlock-background);
  }
  .gitstatus .dot { display: inline-block; width: 8px; height: 8px; margin-right: 6px; border-radius: 50%;
    background: var(--vscode-disabledForeground, #888); }
  .gitstatus.repo .dot { background: var(--vscode-testing-iconPassed, #3fb950); }
  .version { display: flex; flex-direction: column; gap: 4px; margin-top: 8px; font-size: 0.9em; }
  .hint { font-size: 0.8em; color: var(--vscode-descriptionForeground); }
  .empty { padding: 16px 0; text-align: center; color: var(--vscode-descriptionForeground); }
</style>
</head>
<body>
  <div id="settings" class="settings" hidden>
    <h2>Settings</h2>
    <label>API key
      <input id="apiKey" type="password" autocomplete="off" spellcheck="false" placeholder="Enter your API key" />
    </label>
    <label>Model
      <input id="model" type="text" spellcheck="false" placeholder="gemini-3.5-flash-lite" />
    </label>
    <label>Changes to send with a preset
      <select id="diffScope">
        <option value="uncommittedNoUntracked">Uncommitted changes (tracked files only)</option>
        <option value="uncommitted">Uncommitted changes + new untracked files</option>
        <option value="branch">Everything vs base branch (commits + uncommitted + untracked)</option>
      </select>
    </label>
    <label>Base branch
      <input id="baseBranch" type="text" spellcheck="false" placeholder="main" />
      <span class="hint">Used by "Everything vs base branch".</span>
    </label>
    <label>Capture changes
      <select id="captureMode">
        <option value="onRun">When a preset is run</option>
        <option value="live">Live (watch files for changes)</option>
      </select>
    </label>
    <div class="row">
      <button id="saveSettings" class="primary">Save</button>
      <button id="cancelSettings" class="secondary">Cancel</button>
    </div>
  </div>

  <div id="main">
  <div class="composer">
    <input id="title" type="text" placeholder="Title (required)" />
    <textarea id="content" placeholder="Paste raw text here…"></textarea>
    <div class="row">
      <button id="save" class="primary">Save</button>
      <button id="upload" class="secondary">Upload .txt</button>
    </div>
    <div id="status" class="status"></div>
  </div>

  <div id="gitstatus" class="gitstatus"><span class="dot"></span><span id="gittext">Checking for a git repository…</span></div>
  <label class="version">Version
    <input id="version" type="text" spellcheck="false" placeholder="e.g. 0.4.0 (required for GenerateChangelog)" />
  </label>

  <div class="section-head"><span>Saved</span><span id="count" class="count">0</span></div>
  <input id="search" type="search" placeholder="Search saved text…" />
  <ul id="list"></ul>
  <div id="empty" class="empty" hidden>Nothing saved yet.</div>

  <div class="section-head"><span>Preset</span><span id="presetCount" class="count">0</span></div>
  <ul id="presetList"></ul>
  <div id="presetEmpty" class="empty" hidden>No presets found.</div>
  </div>

<script nonce="${nonce}">
(function () {
  var vscode = acquireVsCodeApi();
  var $ = function (id) { return document.getElementById(id); };
  var titleEl = $('title'), contentEl = $('content'), listEl = $('list'),
      emptyEl = $('empty'), searchEl = $('search'), statusEl = $('status'), countEl = $('count');
  var statusTimer;

  function setStatus(text, cls) {
    statusEl.textContent = text;
    statusEl.className = 'status ' + (cls || '');
    clearTimeout(statusTimer);
    if (text) statusTimer = setTimeout(function () { setStatus(''); }, 2500);
  }

  titleEl.addEventListener('input', function () { titleEl.classList.remove('invalid'); });
  $('version').addEventListener('input', function () { $('version').classList.remove('invalid'); });

  $('save').addEventListener('click', function () {
    if (!titleEl.value.trim()) {
      titleEl.classList.add('invalid');
      titleEl.focus();
      setStatus('A title is required.', 'err');
      return;
    }
    if (!contentEl.value.trim()) { setStatus('Enter some text first.', 'err'); return; }
    vscode.postMessage({ type: 'save', title: titleEl.value, content: contentEl.value });
  });
  $('upload').addEventListener('click', function () { vscode.postMessage({ type: 'upload' }); });

  var searchTimer;
  searchEl.addEventListener('input', function () {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(function () {
      vscode.postMessage({ type: 'search', query: searchEl.value });
    }, 200);
  });

  function ghost(label, cls, onClick) {
    var b = document.createElement('button');
    b.textContent = label;
    b.className = 'ghost ' + cls;
    b.addEventListener('click', onClick);
    return b;
  }

  function div(cls, text) {
    var d = document.createElement('div');
    d.className = cls;
    d.textContent = text;
    return d;
  }

  function formatSize(n) { return n < 1024 ? n + ' B' : (n / 1024).toFixed(1) + ' KB'; }

  function render(items) {
    listEl.textContent = '';
    countEl.textContent = String(items.length);
    emptyEl.hidden = items.length > 0;
    emptyEl.textContent = searchEl.value ? 'No matches.' : 'Nothing saved yet.';
    items.forEach(function (item) {
      var li = document.createElement('li');
      li.appendChild(div('title', item.title));
      li.appendChild(div('meta',
        new Date(item.createdAt).toLocaleString() + ' · ' + formatSize(item.size) + ' · ' + item.source));
      if (item.snippet) li.appendChild(div('snippet', item.snippet));
      var actions = document.createElement('div');
      actions.className = 'actions';
      actions.appendChild(ghost('Open', '', function () { vscode.postMessage({ type: 'open', id: item.id }); }));
      actions.appendChild(ghost('Delete', 'danger', function () { vscode.postMessage({ type: 'delete', id: item.id }); }));
      li.appendChild(actions);
      listEl.appendChild(li);
    });
  }

  function renderPresets(presets) {
    var ul = $('presetList');
    ul.textContent = '';
    $('presetCount').textContent = String(presets.length);
    $('presetEmpty').hidden = presets.length > 0;
    presets.forEach(function (p) {
      var li = document.createElement('li');
      li.appendChild(div('title', p.title));
      li.appendChild(div('meta', formatSize(p.size) + ' · preset'));
      var actions = document.createElement('div');
      actions.className = 'actions';
      actions.appendChild(ghost('Run', '', function () {
        var versionEl = $('version');
        if (p.id === 'GenerateChangelog.txt' && !versionEl.value.trim()) {
          versionEl.classList.add('invalid');
          versionEl.focus();
          setStatus('A version number is required.', 'err');
          return;
        }
        vscode.postMessage({ type: 'runPreset', id: p.id, version: versionEl.value });
      }));
      actions.appendChild(ghost('Open', '', function () { vscode.postMessage({ type: 'openPreset', id: p.id }); }));
      li.appendChild(actions);
      ul.appendChild(li);
    });
  }

  function showSettings(show) {
    $('settings').hidden = !show;
    $('main').hidden = show;
  }
  $('saveSettings').addEventListener('click', function () {
    vscode.postMessage({
      type: 'saveSettings',
      apiKey: $('apiKey').value,
      model: $('model').value,
      baseBranch: $('baseBranch').value,
      diffScope: $('diffScope').value,
      captureMode: $('captureMode').value
    });
  });
  $('cancelSettings').addEventListener('click', function () { showSettings(false); });

  window.addEventListener('message', function (e) {
    var msg = e.data;
    if (msg.type === 'items') {
      render(msg.items);
      renderPresets(msg.presets || []);
      if (msg.git) {
        $('gittext').textContent = msg.git.text;
        $('gitstatus').className = 'gitstatus' + (msg.git.inRepo ? ' repo' : '');
      }
    }
    if (msg.type === 'version') {
      $('version').value = msg.version || '';
      $('version').classList.remove('invalid');
    }
    if (msg.type === 'showSettings') {
      $('apiKey').value = msg.apiKey || '';
      $('model').value = msg.model || 'gemini-3.5-flash-lite';
      $('baseBranch').value = msg.baseBranch || 'main';
      $('diffScope').value = msg.diffScope || 'uncommittedNoUntracked';
      $('captureMode').value = msg.captureMode || 'onRun';
      showSettings(true);
      $('apiKey').focus();
    }
    if (msg.type === 'settingsSaved') {
      showSettings(false);
      setStatus('Settings saved ✓', 'ok');
    }
    if (msg.type === 'saved') {
      titleEl.value = '';
      contentEl.value = '';
      setStatus('Saved ✓', 'ok');
    }
  });

  vscode.postMessage({ type: 'ready' });
})();
</script>
</body>
</html>`;
}

module.exports = { getHtml };
