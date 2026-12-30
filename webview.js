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
  input.invalid, select.invalid { border-color: var(--vscode-inputValidation-errorBorder, var(--vscode-errorForeground)); }
  input[type="checkbox"].invalid { outline: 1px solid var(--vscode-inputValidation-errorBorder, var(--vscode-errorForeground)); outline-offset: 1px; }
  .gitstatus {
    margin-top: 10px; padding: 6px 8px; border-radius: 4px; font-size: 0.85em; word-break: break-word;
    color: var(--vscode-descriptionForeground);
    background: var(--vscode-textCodeBlock-background);
  }
  .gitstatus .dot { display: inline-block; width: 8px; height: 8px; margin-right: 6px; border-radius: 50%;
    background: var(--vscode-disabledForeground, #888); }
  .gitstatus.repo .dot { background: var(--vscode-testing-iconPassed, #3fb950); }
  .commitpick { display: flex; flex-direction: column; gap: 4px; margin-top: 8px; font-size: 0.9em; }
  .commitpick .row { gap: 4px; }
  .commitpick select { flex: 1; min-width: 0; }
  .commitpick .hint { margin-top: 2px; }
  .actions.model-row { flex-wrap: wrap; align-items: center; }
  .actions .model-in { flex: 1; min-width: 90px; width: auto; padding: 2px 4px; font-size: 0.85em; }
  .actions select.attach { width: auto; margin-left: auto; padding: 2px 4px; font-size: 0.85em; }
  .actions .attach-label { margin-left: auto; align-self: center; font-size: 0.8em; color: var(--vscode-descriptionForeground); }
  .actions .attach-label + select.attach { margin-left: 4px; }
  .settings label.check { display: block; }
  .settings label.check input { width: auto; margin: 0 6px 0 0; vertical-align: middle; }
  .settings label.check .hint { display: block; margin: 2px 0 0 22px; }
  .settings label.check.disabled { opacity: 0.55; }
  .hint { font-size: 0.8em; color: var(--vscode-descriptionForeground); }
  button:disabled { opacity: 0.5; cursor: not-allowed; }
  button:disabled:hover { background: var(--vscode-button-background); }
  button.secondary:disabled:hover { background: var(--vscode-button-secondaryBackground); }
  .promptcfg { display: flex; flex-direction: column; gap: 4px; }
  .promptcfg .row { gap: 4px; }
  .promptcfg select { flex: 1; min-width: 0; }
  .promptcfg input { flex: 1; min-width: 0; }
  .settings label.sub { margin-left: 22px; }
  .settings label.sub2 { margin-left: 44px; }
  .grow { flex: 1; min-width: 0; }
  button.fit { flex: none; }
  /* Settings groups: full-width headers, so they cancel the 12px padding of the body. */
  #settings { min-height: calc(100vh - 24px); }
  .groups { margin: 0 -12px; }
  .group > summary {
    display: flex; align-items: center; gap: 6px;
    padding: 5px 12px 5px 8px;
    list-style: none; cursor: pointer; user-select: none;
    color: var(--vscode-sideBarSectionHeader-foreground, var(--vscode-foreground));
    background: var(--vscode-sideBarSectionHeader-background, transparent);
    border-top: 1px solid var(--vscode-sideBarSectionHeader-border, var(--vscode-contrastBorder, transparent));
  }
  .group > summary::-webkit-details-marker { display: none; }
  .group > summary::before {
    content: ''; flex: none; width: 6px; height: 6px; margin: 0 4px;
    border: solid currentColor; border-width: 0 1px 1px 0;
    transform: rotate(-45deg); transition: transform 0.1s;
  }
  .group[open] > summary::before { transform: translateY(-2px) rotate(45deg); }
  .group > summary:focus-visible { outline: 1px solid var(--vscode-focusBorder); outline-offset: -1px; }
  .group-name { flex: none; font-weight: 600; }
  .group-value {
    flex: 1; min-width: 0; text-align: right; font-size: 0.9em;
    overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
    color: var(--vscode-descriptionForeground);
  }
  .group-value.warn { color: var(--vscode-errorForeground); }
  .group-body { padding: 8px 12px 14px 20px; }
  #main > .groups { margin-bottom: 12px; }
  .notice { margin-bottom: 8px; }
  .notice:empty { display: none; }
  .version-note.err { color: var(--vscode-errorForeground); }
  .version-note button { padding: 0 4px; font-size: 1em; }
  .general { margin-top: 4px; padding-top: 12px; border-top: 1px solid var(--vscode-widget-border, var(--vscode-panel-border, var(--vscode-contrastBorder, rgba(128, 128, 128, 0.35)))); }
  .savebar {
    position: sticky; bottom: 0; z-index: 1;
    margin: auto -12px -12px; padding: 8px 12px 12px;
    background: var(--vscode-sideBar-background, var(--vscode-editor-background));
    border-top: 1px solid var(--vscode-widget-border, var(--vscode-panel-border, var(--vscode-contrastBorder, rgba(128, 128, 128, 0.35))));
  }
  .savebar .status { min-height: 0; }
  .savebar .status:not(:empty) { margin-bottom: 6px; }
  /* Keeps a focused field clear of the pinned buttons. */
  #settings summary, #settings input, #settings select, #settings button { scroll-margin-bottom: 90px; }
  .savebar button { scroll-margin-bottom: 0 !important; }
  @media (prefers-reduced-motion: reduce) { .group > summary::before { transition: none; } }
  .empty { padding: 16px 0; text-align: center; color: var(--vscode-descriptionForeground); }
</style>
</head>
<body>
  <div id="settings" class="settings" hidden>
    <h2>Settings</h2>
    <div class="groups">
      <details id="aiGroup" class="group">
        <summary><span class="group-name">AI provider</span><span id="aiSummary" class="group-value"></span></summary>
        <div class="settings group-body">
          <label>Provider
            <select id="provider"></select>
          </label>
          <label id="baseUrlRow" hidden>Base URL
            <input id="baseUrl" type="text" spellcheck="false" placeholder="https://example.com/v1" />
            <span class="hint">OpenAI-compatible endpoint; /chat/completions is added automatically.</span>
          </label>
          <label id="apiKeyRow">API key
            <input id="apiKey" type="password" autocomplete="off" spellcheck="false" placeholder="Enter your API key" />
          </label>
          <div id="claudeRow" class="settings" hidden>
            <div id="claudeStatus" class="status"></div>
            <div class="row">
              <button id="claudeSignIn" class="secondary" type="button">Sign in</button>
              <button id="claudeCheck" class="secondary" type="button">Check again</button>
            </div>
            <label>Claude Code path <span class="hint">(optional)</span>
              <input id="claudePath" type="text" spellcheck="false" placeholder="Found automatically" />
              <span class="hint">No API key: prompts run through Claude Code and count against your Claude plan's usage limits. Models: haiku, sonnet, opus.</span>
            </label>
          </div>
          <label>Model
            <input id="model" type="text" spellcheck="false" />
          </label>
        </div>
      </details>
      <details id="publishingGroup" class="group">
        <summary><span class="group-name">Publishing</span><span id="publishingSummary" class="group-value"></span></summary>
        <div class="settings group-body">
          <label class="check"><input id="autoTag" type="checkbox" /> Autotag
            <span class="hint">When the latest commit is pushed, tag it vX.Y.Z (from the commit message or package.json) and push the tag.</span>
          </label>
          <label class="check sub"><input id="autoRelease" type="checkbox" /> Auto releaselog
            <span class="hint">After autotag, publish a GitHub release from output/vX.Y.Z/RELEASE_NOTES-vX-Y-Z.md. Requires Autotag.</span>
          </label>
          <label id="releaseTitleRow" class="sub2">Release title
            <select id="releaseTitle">
              <option value="version">Version number (e.g. v0.6.0)</option>
              <option value="commit">Commit message</option>
            </select>
            <span class="hint">Used for the title of the GitHub release. Applies when Auto releaselog is on.</span>
          </label>
          <label class="check"><input id="autoCodeMap" type="checkbox" /> Auto code map
            <span class="hint">After a push to the default branch, make a new code map and open its preview. Nothing is sent until you click Publish. Works without Autotag.</span>
          </label>
          <span id="codeMapRepo" class="hint"></span>
          <div id="codeMapStatus" class="status"></div>
        </div>
      </details>
      <details id="commentsGroup" class="group">
        <summary><span class="group-name">Comments</span><span id="commentsSummary" class="group-value"></span></summary>
        <div class="settings group-body">
          <label>Provider
            <select id="commentsProvider"></select>
          </label>
          <label>Model
            <input id="commentsModel" type="text" spellcheck="false" autocomplete="off" />
          </label>
          <label>Largest request (MB)
            <input id="commentsLimit" type="number" min="0.1" max="20" step="0.1" />
            <span class="hint">Comment files sends the whole project with every request. Files that don't fit are only listed by name. 2 MB is right for sonnet through Claude Code. Many other models accept much less.</span>
          </label>
          <label class="check"><input id="commentsCheck" type="checkbox" /> Check new files before commit
            <span class="hint">Stops a commit when a new file has no comments from DevAssist and is not marked as done. Adds a pre-commit hook to this repository. Needs Python 3.10 or later.</span>
          </label>
          <span id="commentsRepo" class="hint"></span>
        </div>
      </details>
      <details id="cleanGroup" class="group">
        <summary><span class="group-name">Clean new files</span><span id="cleanSummary" class="group-value"></span></summary>
        <div class="settings group-body">
          <label class="check"><input id="cleanOn" type="checkbox" /> Clean new files before commit
            <span class="hint">Adds a pre-commit hook to this repository. Files already in the last commit are never changed. Needs Python 3.10 or later.</span>
          </label>
          <label class="check sub"><input id="cleanText" type="checkbox" /> Hidden characters in text</label>
          <label class="check sub"><input id="cleanImages" type="checkbox" /> Metadata in images</label>
          <span id="cleanRepo" class="hint"></span>
          <div id="cleanStatus" class="status"></div>
        </div>
      </details>
      <details id="azureGroup" class="group">
        <summary><span class="group-name">Azure upload</span><span id="azureSummary" class="group-value"></span></summary>
        <div class="settings group-body">
          <label>Send generated logs to Azure
            <select id="azureSend">
              <option value="off">Don't send</option>
              <option value="changelog">Changelogs</option>
              <option value="release">Release logs</option>
              <option value="both">Both</option>
            </select>
            <span class="hint">After Change&amp;ReleaseLog saves its files to output/, upload them to an Azure Blob Storage container. Blobs keep the file names (CHANGELOG-vX-Y-Z.md, RELEASE_NOTES-vX-Y-Z.md).</span>
          </label>
          <div id="azureFields" class="settings">
            <div id="azureStatus" class="status"></div>
            <button id="azureSignIn" class="secondary" type="button">Sign in with Microsoft</button>
            <label>Storage account
              <select id="azureAccount"></select>
            </label>
            <label>Container
              <div class="row">
                <select id="azureContainer" class="grow"></select>
                <button id="azureRefresh" class="ghost" type="button" title="Reload containers">↻</button>
              </div>
            </label>
            <label>New container <span class="hint">(optional)</span>
              <div class="row">
                <input id="azureNew" type="text" spellcheck="false" autocomplete="off" placeholder="releases" class="grow" />
                <button id="azureCreate" class="secondary fit" type="button">Create</button>
              </div>
              <span class="hint">Created in Azure straight away, as a private container.</span>
            </label>
            <label class="check"><input id="azureOverwrite" type="checkbox" /> Overwrite existing files
              <span class="hint">When off, a file that already exists in the container is skipped.</span>
            </label>
          </div>
        </div>
      </details>
    </div>
    <div class="settings general">
      <label id="readmePathRow">README location
        <div class="row">
          <input id="readmePath" type="text" spellcheck="false" placeholder="README.md" class="grow" />
          <button id="browseReadme" class="secondary fit" type="button">Browse…</button>
        </div>
        <span class="hint">The README that UpdateReadMe and CreateReadMe use. Relative to the repository root; saved for this project. Default README.md.</span>
      </label>
      <label>GitHub username
        <input id="githubUser" type="text" spellcheck="false" placeholder="Owner of the repository's GitHub remote" />
        <span class="hint">Whose public profile CreateProfileReadme and UpdateProfileReadme read. Empty uses the owner of the active repository.</span>
      </label>
      <label>Portfolio website
        <input id="portfolioSite" type="text" spellcheck="false" placeholder="https://glursolutions.com" />
        <span class="hint">Where PortfolioHighlights reads your projects and changelogs. Drafts go to the storage account chosen under Azure upload.</span>
      </label>
    </div>
    <div class="savebar">
      <div id="settingsError" class="status err" role="alert"></div>
      <div class="row">
        <button id="saveSettings" class="primary">Save</button>
        <button id="cancelSettings" class="secondary">Cancel</button>
      </div>
    </div>
  </div>

  <div id="main">
  <div id="notice" class="status notice" role="status"></div>
  <div class="groups">
    <details id="promptGroup" class="group">
      <summary><span class="group-name">New prompt</span><span id="promptSummary" class="group-value"></span></summary>
      <div class="composer group-body">
        <input id="title" type="text" placeholder="Title (required)" />
        <textarea id="content" placeholder="Paste raw text here…"></textarea>
        <div class="promptcfg">
          <div class="row">
            <select id="pProvider" title="AI provider for this prompt (required)"><option value="">Provider…</option></select>
            <input id="pModel" type="text" spellcheck="false" autocomplete="off" placeholder="Model (required)" title="Model for this prompt (required)" />
          </div>
          <select id="pAttach" title="What to send with this prompt (required)">
            <option value="">Attachments…</option>
            <option value="none">None</option>
            <option value="diff">Git diff</option>
            <option value="project">Project files</option>
            <option value="diff+project">Git diff + project files</option>
          </select>
          <span class="hint">Provider, model and attachments are required. They are saved with the prompt as a JSON file, for pasted text and .txt uploads alike.</span>
        </div>
        <div class="row">
          <button id="save" class="primary" disabled>Save</button>
          <button id="upload" class="secondary" disabled>Upload .txt</button>
        </div>
        <div id="status" class="status"></div>
      </div>
    </details>
  </div>

  <div id="repoRow" class="commitpick" hidden>
    <label for="repo">Repository</label>
    <select id="repo"></select>
  </div>
  <div id="gitstatus" class="gitstatus"><span class="dot"></span><span id="gittext">Checking for a git repository…</span></div>
  <div class="commitpick">
    <label for="commit">Git diff from</label>
    <div class="row">
      <select id="commit"><option value="uncommitted">Uncommitted changes</option></select>
      <button id="refreshGit" class="ghost" title="Reload commits">↻</button>
    </div>
    <label for="version">Version<span id="versionRepo"></span> <span class="hint">(required)</span></label>
    <input id="version" type="text" spellcheck="false" autocomplete="off" placeholder="e.g. 1.2.3" aria-describedby="versionNote" disabled />
    <span id="versionNote" class="hint version-note"><span id="versionText" role="status"></span> <button id="versionReset" class="ghost" type="button" title="Go back to the filled-in version" hidden>Reset</button></span>
    <label for="allKind">Logs for all versions</label>
    <div class="row">
      <select id="allKind">
        <option value="both">Changelogs and release logs</option>
        <option value="changelog">Changelogs</option>
        <option value="release">Release logs</option>
      </select>
      <button id="generateAll" class="secondary fit" type="button">Generate all</button>
    </div>
    <span class="hint">Regenerates output/vX.Y.Z/ for every version in this repository's history. You confirm before anything is sent.</span>
    <button id="resendLogs" class="secondary" type="button">Resend logs…</button>
    <span class="hint">Sends saved release logs to GitHub releases and changelogs to Azure again. You choose which ones and confirm first.</span>
    <label for="commentKind">Comment files</label>
    <div class="row">
      <select id="commentKind">
        <option value="new">Uncommented files</option>
        <option value="all">Redo all files</option>
      </select>
      <button id="commentFiles" class="secondary fit" type="button">Comment files…</button>
    </div>
    <span class="hint">Adds comments that explain each file and how it works with the rest of the project. You choose the files and confirm first. <span id="commentCount"></span></span>
    <button id="inspectNew" class="secondary" type="button">Inspect new files</button>
    <span class="hint">Lists hidden characters and image metadata in files that are not in the last commit. You confirm before anything is cleaned.</span>
  </div>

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

  // For messages that are not about a prompt: shown above the New prompt dropdown.
  var noticeTimer;
  function setNotice(text, cls) {
    $('notice').textContent = text;
    $('notice').className = 'status notice ' + (cls || '');
    clearTimeout(noticeTimer);
    if (text) noticeTimer = setTimeout(function () { setNotice(''); }, 2500);
  }
  titleEl.addEventListener('input', function () { titleEl.classList.remove('invalid'); });
  $('refreshGit').addEventListener('click', function () { vscode.postMessage({ type: 'refreshGit' }); });

  var providerList = [];
  var versionEl = $('version'); // X.Y.Z, leading v allowed
  var VERSION_OK = /^v?\\d+\\.\\d+\\.\\d+(?:-[0-9A-Za-z.]+)?$/i;
  var pProviderEl = $('pProvider'), pModelEl = $('pModel'), pAttachEl = $('pAttach');
  var saved = vscode.getState() || {};
  var pProviderWanted = saved.pProvider || '';
  pModelEl.value = saved.pModel || '';
  pAttachEl.value = saved.pAttach || '';
  titleEl.value = saved.title || '';
  contentEl.value = saved.content || '';
  // Kept while the sidebar is hidden, when VS Code discards the page.
  function saveState() {
    vscode.setState({
      pProvider: pProviderEl.value || pProviderWanted, pModel: pModelEl.value, pAttach: pAttachEl.value,
      title: titleEl.value, content: contentEl.value
    });
  }
  function syncDraft() { $('promptSummary').textContent = titleEl.value.trim() || contentEl.value.trim() ? 'Draft' : ''; }
  [titleEl, contentEl].forEach(function (el) {
    el.addEventListener('input', function () { saveState(); syncDraft(); });
  });
  syncDraft();

  // Version: what the person typed, else what the extension found for the selected commit. Only a typed version is
  // stored (one per repository), and only that one is used by autotag.
  var version = {
    root: null, // the repository the field belongs to
    loaded: false,
    typed: '',
    filled: null, // { version, source }, or null while it is being looked up
    filledFor: '', // the commit that filled belongs to
    stamp: 0,
    problem: ''
  };
  var plainVersion = function (v) { return v.trim().replace(/^v/i, ''); };
  function showVersion() {
    var v = version;
    var wanted = v.typed || (v.filled && v.filled.version) || '';
    var emptied = document.activeElement === versionEl && !versionEl.value.trim(); // about to type
    if (!emptied && versionEl.value.trim() !== wanted) versionEl.value = wanted;
    versionEl.disabled = !v.root;
    if (VERSION_OK.test(versionEl.value.trim())) v.problem = '';
    versionEl.classList.toggle('invalid', !!v.problem);
    $('versionNote').classList.toggle('err', !!v.problem);
    $('versionReset').hidden = !v.typed;
    $('versionText').textContent = v.problem
      || (!v.loaded ? 'Looking up the version…'
        : !v.root ? 'No git repository was found, so no version can be set.'
        : v.typed ? (VERSION_OK.test(v.typed) ? 'Typed by you, used by autotag.' : 'Use a version like 1.2.3 or 1.2.3-beta.1.')
        : !v.filled ? 'Looking up the version…'
        : v.filled.source || 'No version was found. Enter one such as 1.2.3.');
  }
  showVersion();
  function typeVersion(text) {
    version.typed = version.filled && plainVersion(text) === version.filled.version ? '' : text.trim();
    version.problem = '';
    vscode.postMessage({ type: 'versionOverride', root: version.root, value: version.typed });
    showVersion();
  }
  versionEl.addEventListener('input', function () { typeVersion(versionEl.value); });
  versionEl.addEventListener('blur', function () { setTimeout(showVersion, 0); }); // refills an emptied field
  $('versionReset').addEventListener('click', function () { typeVersion(''); versionEl.focus(); });
  // Finds the version of the commit chosen under "Git diff from".
  function lookUpVersion(git) {
    var commit = $('commit').value;
    if (version.filledFor !== commit) version.filled = null;
    version.filledFor = commit;
    if (commit === 'uncommitted') version.filled = git.filled || { version: '', source: '' };
    else vscode.postMessage({ type: 'commitVersion', root: version.root, commit: commit });
  }
  var lastGit = {};
  $('commit').addEventListener('change', function () {
    version.problem = '';
    lookUpVersion(lastGit);
    showVersion();
  });
  // A refresh never replaces what is being typed.
  function renderVersion(git) {
    var root = git.root || '';
    var switched = root !== version.root;
    lastGit = git;
    version.root = root;
    version.loaded = !!git.loaded;
    $('versionRepo').textContent = root ? ' for ' + root.split(/[\\\\/]/).pop() : '';
    if (switched) { version.filledFor = ''; version.problem = ''; }
    if (switched || document.activeElement !== versionEl) version.typed = git.typedVersion || '';
    if (root && (switched || git.stamp !== version.stamp || version.filledFor !== $('commit').value)) lookUpVersion(git);
    version.stamp = git.stamp;
    showVersion();
  }
  // The version to run a preset with, or null after pointing at the field.
  function versionToRun(needed) {
    var text = versionEl.value.trim();
    if (VERSION_OK.test(text)) return text;
    if (!needed || !version.root) return '';
    version.problem = !version.typed && !version.filled ? 'The version is still being looked up. Try again in a moment.'
      : text ? 'Use a version like 1.2.3 or 1.2.3-beta.1 to run this preset.'
      : 'Enter a version such as 1.2.3 to run this preset.';
    showVersion();
    versionEl.focus({ preventScroll: true });
    versionEl.scrollIntoView({ block: 'center' });
    return null;
  }

  // Save and Upload .txt stay disabled until provider, model and attachments are all filled in.
  function promptCfg() {
    return { provider: pProviderEl.value, model: pModelEl.value.trim(), attachment: pAttachEl.value };
  }
  function syncPromptButtons() {
    var c = promptCfg();
    var ok = !!(c.provider && c.model && c.attachment);
    $('save').disabled = !ok;
    $('upload').disabled = !ok;
  }
  function renderProviderPick() {
    var keep = pProviderEl.value || pProviderWanted;
    pProviderEl.textContent = '';
    var first = document.createElement('option');
    first.value = '';
    first.textContent = 'Provider…';
    pProviderEl.appendChild(first);
    providerList.forEach(function (pr) {
      var o = document.createElement('option');
      o.value = pr.id;
      o.textContent = pr.label;
      pProviderEl.appendChild(o);
    });
    var exists = providerList.some(function (pr) { return pr.id === keep; });
    pProviderEl.value = exists ? keep : '';
    modelPlaceholder();
    syncPromptButtons();
  }
  function modelPlaceholder() {
    var pr = providerList.filter(function (x) { return x.id === pProviderEl.value; })[0];
    pModelEl.placeholder = pr && pr.defaultModel ? 'Model, e.g. ' + pr.defaultModel : 'Model (required)';
  }
  [pProviderEl, pAttachEl].forEach(function (el) {
    el.addEventListener('change', function () { pProviderWanted = pProviderEl.value; modelPlaceholder(); saveState(); syncPromptButtons(); });
  });
  pModelEl.addEventListener('input', function () { saveState(); syncPromptButtons(); });

  var attachments = {};
  var presetModels = {};
  var presetDefaults = {};

  function renderRepos(git) {
    var sel = $('repo');
    sel.textContent = '';
    (git.repos || []).forEach(function (r) {
      var o = document.createElement('option');
      o.value = r.root;
      o.textContent = r.name;
      o.title = r.root;
      sel.appendChild(o);
    });
    sel.value = git.root || '';
    $('repoRow').hidden = (git.repos || []).length < 2;
    $('generateAll').disabled = !git.inRepo;
    $('resendLogs').disabled = !git.inRepo;
    $('commentFiles').disabled = !git.inRepo;
  }
  $('repo').addEventListener('change', function () {
    $('commit').value = 'uncommitted';
    version.root = null; // nothing runs with the other repository's version while this one loads
    version.loaded = false;
    version.typed = '';
    version.filled = null;
    showVersion();
    vscode.postMessage({ type: 'setRepo', root: $('repo').value });
  });
  $('resendLogs').addEventListener('click', function () { vscode.postMessage({ type: 'resendLogs' }); });
  $('generateAll').addEventListener('click', function () { vscode.postMessage({ type: 'generateAll', kind: $('allKind').value }); });

  function renderCommits(git) {
    var sel = $('commit');
    var keep = sel.value || 'uncommitted';
    sel.textContent = '';
    var first = document.createElement('option');
    first.value = 'uncommitted';
    first.textContent = 'Uncommitted changes';
    sel.appendChild(first);
    (git.commits || []).forEach(function (c) {
      var o = document.createElement('option');
      o.value = c.hash;
      o.textContent = c.label;
      o.title = c.label;
      sel.appendChild(o);
    });
    sel.disabled = !git.inRepo;
    var exists = Array.prototype.some.call(sel.options, function (o) { return o.value === keep; });
    sel.value = exists ? keep : 'uncommitted';
  }

  $('save').addEventListener('click', function () {
    if (!titleEl.value.trim()) {
      titleEl.classList.add('invalid');
      titleEl.focus();
      setStatus('A title is required.', 'err');
      return;
    }
    if (!contentEl.value.trim()) { setStatus('Enter some text first.', 'err'); return; }
    var c = promptCfg();
    if (!c.provider || !c.model || !c.attachment) { setStatus('Choose a provider, a model and attachments first.', 'err'); return; }
    vscode.postMessage({ type: 'save', title: titleEl.value, content: contentEl.value, provider: c.provider, model: c.model, attachment: c.attachment });
  });
  $('upload').addEventListener('click', function () {
    var c = promptCfg();
    if (!c.provider || !c.model || !c.attachment) { setStatus('Choose a provider, a model and attachments first.', 'err'); return; }
    vscode.postMessage({ type: 'upload', provider: c.provider, model: c.model, attachment: c.attachment });
  });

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
        var ver = versionToRun(p.usesVersion);
        if (ver === null) return;
        vscode.postMessage({ type: 'runPreset', id: p.id, commit: $('commit').value, version: ver });
      }));
      actions.appendChild(ghost('Open', '', function () { vscode.postMessage({ type: 'openPreset', id: p.id }); }));
      var lbl = document.createElement('span');
      lbl.className = 'attach-label';
      lbl.textContent = 'Attachments';
      actions.appendChild(lbl);
      var cfg = p.config || { attachments: ['none', 'diff', 'project', 'diff+project'], defaultAttachment: 'none' };
      var attLabels = { none: 'None', diff: 'Git diff', project: 'Project files', 'diff+project': 'Git diff + project files', profile: 'GitHub profile', changelogs: 'Published changelogs' };
      var att = document.createElement('select');
      att.className = 'attach';
      att.title = 'What to send with this prompt';
      cfg.attachments.forEach(function (a) {
        var opt = document.createElement('option');
        opt.value = a;
        opt.textContent = attLabels[a] || a;
        att.appendChild(opt);
      });
      att.value = cfg.attachments.indexOf(attachments[p.id]) >= 0 ? attachments[p.id] : cfg.defaultAttachment;
      att.disabled = cfg.attachments.length < 2;
      att.addEventListener('change', function () {
        attachments[p.id] = att.value;
        vscode.postMessage({ type: 'setAttachment', id: p.id, value: att.value });
      });
      actions.appendChild(att);
      li.appendChild(actions);

      var mrow = document.createElement('div');
      mrow.className = 'actions model-row';
      var mlbl = document.createElement('span');
      mlbl.className = 'attach-label';
      mlbl.style.marginLeft = '0';
      mlbl.textContent = 'Model';
      var ov = presetModels[p.id] || {};
      var def = presetDefaults[p.id] || { provider: '', providerLabel: '', model: '' };
      var psel = document.createElement('select');
      psel.className = 'attach';
      psel.style.marginLeft = '4px';
      psel.title = 'AI provider for this preset';
      var o0 = document.createElement('option');
      o0.value = '';
      o0.textContent = 'Default (' + (def.providerLabel || def.provider) + ')';
      psel.appendChild(o0);
      providerList.forEach(function (pr) {
        var o = document.createElement('option');
        o.value = pr.id;
        o.textContent = pr.label;
        psel.appendChild(o);
      });
      psel.value = ov.provider || '';
      var min = document.createElement('input');
      min.type = 'text';
      min.className = 'model-in';
      min.spellcheck = false;
      min.title = 'Model for this preset (empty = default)';
      min.value = ov.model || '';
      function modelHint() {
        if (!psel.value) return def.model || '';
        var pr = providerList.filter(function (x) { return x.id === psel.value; })[0];
        return pr ? pr.defaultModel : '';
      }
      min.placeholder = modelHint();
      function saveModel() {
        presetModels[p.id] = { provider: psel.value, model: min.value.trim() };
        min.placeholder = modelHint();
        vscode.postMessage({ type: 'setPresetModel', id: p.id, provider: psel.value, model: min.value.trim() });
      }
      psel.addEventListener('change', saveModel);
      min.addEventListener('change', saveModel);
      mrow.appendChild(mlbl);
      mrow.appendChild(psel);
      mrow.appendChild(min);
      li.appendChild(mrow);
      ul.appendChild(li);
    });
  }

  function showSettings(show) {
    $('settings').hidden = !show;
    $('main').hidden = show;
  }
  // Settings groups. The person's own clicks are remembered; a group opened by an error or a notification is not.
  var GROUPS = ['ai', 'publishing', 'comments', 'clean', 'azure'];
  GROUPS.concat('prompt').forEach(function (id) {
    $(id + 'Group').querySelector('summary').addEventListener('click', function () {
      vscode.postMessage({ type: 'settingsGroup', id: id, open: !$(id + 'Group').open });
    });
  });
  // Moves to a field or header, opening the group it is in when keepClosed is not set.
  function reveal(el, keepClosed) {
    var group = el.closest('details');
    if (group && !keepClosed) group.open = true;
    el.focus({ preventScroll: true });
    el.scrollIntoView({ block: el.tagName === 'SUMMARY' ? 'start' : 'center' });
  }
  // A group's name means its header; anything else is the id of a field.
  function target(name) {
    return GROUPS.indexOf(name) < 0 ? $(name) : $(name + 'Group').querySelector('summary');
  }
  function setSummary(id, text, warning) {
    var el = $(id + 'Summary');
    el.textContent = warning ? '⚠ ' + warning : text;
    el.title = el.textContent;
    el.className = 'group-value' + (warning ? ' warn' : '');
  }
  function aiWarning(model) {
    if (st.current === 'claude-code') return claudeWarning;
    if (st.current === 'custom' && !$('baseUrl').value.trim()) return 'No URL';
    if (!$('apiKey').value) return 'No API key';
    return model ? '' : 'No model';
  }
  function cleanWarning() {
    if (clean.failed) return 'Check failed';
    return cleanRoot && $('cleanOn').checked ? hookWarning() : '';
  }
  // Cleaning and the check for comments share one hook.
  function hookWarning() {
    if (!clean.checked) return '';
    if (!clean.python) return 'Python missing';
    return (clean.on || comments.check) && !clean.installed ? 'Hook missing' : '';
  }
  // What an automatic code map still needs. It can be saved without, so this only warns.
  function codeMapMissing() {
    var site = $('portfolioSite').value.trim();
    if (!$('autoCodeMap').checked) return { short: '', text: '' };
    if (!az.url) return { short: 'No storage account', text: 'Choose a storage account under Azure upload. Sending logs can stay off.' };
    if (site && (site.toLowerCase().indexOf('https://') !== 0 || site.length < 9)) return { short: 'No website', text: 'Enter your portfolio website as a full https:// address.' };
    return { short: '', text: '' };
  }
  function syncSummaries() {
    var info = providerInfo(st.current);
    var model = $('model').value.trim() || info.defaultModel;
    setSummary('ai', String(info.label || info.id).replace(/ [(].*[)]$/, '') + (model ? ' · ' + model : ''), aiWarning(model));
    var publishing = [$('autoTag').checked && 'Autotag', $('autoRelease').checked && 'release', $('autoCodeMap').checked && 'code map'].filter(Boolean).join(' + ');
    var missing = codeMapMissing();
    setSummary('publishing', publishing ? publishing.charAt(0).toUpperCase() + publishing.slice(1) : 'Off', missing.short);
    $('codeMapStatus').textContent = missing.text;
    $('codeMapStatus').className = 'status' + (missing.text ? ' err' : '');
    var commentModel = $('commentsModel').value.trim() || $('commentsModel').placeholder;
    setSummary('comments', commentModel + ($('commentsCheck').checked ? ', check on' : ''), $('commentsCheck').checked ? hookWarning() : '');
    var what = [$('cleanText').checked && 'Text', $('cleanImages').checked && 'images'].filter(Boolean).join(' + ');
    what = what ? what.charAt(0).toUpperCase() + what.slice(1) : 'Nothing chosen';
    setSummary('clean', !cleanRoot ? 'No repository' : $('cleanOn').checked ? what : 'Off', cleanWarning());
    var send = $('azureSend');
    var on = send.value !== 'off';
    setSummary('azure', on ? send.options[send.selectedIndex].text + (az.container ? ' → ' + az.container : '') : 'Off', on ? azureWarning : '');
  }
  // Marks the field that stopped the save. The mark goes when something in the same group changes.
  var problemField = null;
  function showProblem(problem) {
    if (problemField) problemField.classList.remove('invalid');
    problemField = problem ? problem.field : null;
    $('settingsError').textContent = problem ? problem.text : '';
    if (!problem) return;
    problemField.classList.add('invalid');
    reveal(problemField);
  }
  $('settings').addEventListener('input', syncSummaries);
  $('settings').addEventListener('change', function (e) {
    if (problemField && problemField.closest('details') === e.target.closest('details')) showProblem(null);
    syncSummaries();
  });
  // Settings state: every provider keeps its own key and model while the form is open.
  var st = { providers: [], keys: {}, models: {}, current: 'gemini' };

  function providerInfo(id) {
    return st.providers.filter(function (p) { return p.id === id; })[0] || { id: id, defaultModel: '' };
  }
  function stashFields() {
    st.keys[st.current] = $('apiKey').value;
    st.models[st.current] = $('model').value;
  }
  function loadFields() {
    var info = providerInfo(st.current);
    $('apiKey').value = st.keys[st.current] || '';
    $('model').value = st.models[st.current] || info.defaultModel || '';
    $('model').placeholder = info.defaultModel || 'Model name';
    $('baseUrlRow').hidden = st.current !== 'custom';
    var claude = st.current === 'claude-code';
    $('apiKeyRow').hidden = claude;
    $('claudeRow').hidden = !claude;
    if (claude) checkClaude();
  }
  var claudeWarning = ''; // for the header, '' while checking
  function checkClaude() {
    claudeWarning = '';
    $('claudeStatus').textContent = 'Checking Claude Code…';
    $('claudeStatus').className = 'status';
    vscode.postMessage({ type: 'claudeStatus', path: $('claudePath').value });
  }
  $('claudeCheck').addEventListener('click', checkClaude);
  $('claudePath').addEventListener('change', checkClaude);
  $('claudeSignIn').addEventListener('click', function () { vscode.postMessage({ type: 'claudeSignIn', path: $('claudePath').value }); });
  function syncAutoRelease() {
    var on = $('autoTag').checked;
    $('autoRelease').disabled = !on;
    if (!on) $('autoRelease').checked = false;
    $('autoRelease').parentNode.classList.toggle('disabled', !on);
    syncReleaseTitle();
  }
  function syncReleaseTitle() {
    var on = $('autoRelease').checked;
    $('releaseTitle').disabled = !on;
    $('releaseTitleRow').style.opacity = on ? '' : '0.55';
  }
  $('provider').addEventListener('change', function () {
    stashFields();
    st.current = $('provider').value;
    loadFields();
  });
  var azureWarning = ''; // for the header
  var azureChecked = false; // Azure is contacted once per visit, when its group is first open
  // Azure: the chosen account and container are kept here so they survive while the lists load.
  var az = { accounts: [], url: '', tenant: '', container: '' };
  function fillSelect(sel, options, value, empty) {
    sel.textContent = '';
    [{ value: '', label: empty }].concat(options).forEach(function (x) {
      var o = document.createElement('option');
      o.value = x.value;
      o.textContent = x.label;
      sel.appendChild(o);
    });
    sel.value = value;
  }
  function shortAccount(url) { return url.replace('https://', '').split('.')[0]; }
  function renderAccounts() {
    var opts = az.accounts.map(function (a) { return { value: a.url, label: a.name + ' (' + a.subscription + ')' }; });
    if (az.url && !opts.some(function (o) { return o.value === az.url; })) opts.push({ value: az.url, label: shortAccount(az.url) });
    fillSelect($('azureAccount'), opts, az.url, 'Choose a storage account…');
  }
  function renderContainers(names) {
    var list = names.slice();
    if (az.container && list.indexOf(az.container) < 0 && !names.length) list.push(az.container);
    if (list.indexOf(az.container) < 0) az.container = '';
    fillSelect($('azureContainer'), list.map(function (n) { return { value: n, label: n }; }), az.container, 'Choose a container…');
  }
  function azureStatus(text, ok) {
    $('azureStatus').textContent = text;
    $('azureStatus').className = 'status ' + (ok === undefined ? '' : ok ? 'ok' : 'err');
  }
  function loadAccounts(interactive) {
    azureStatus(interactive ? 'Waiting for Microsoft sign-in…' : 'Checking Azure sign-in…');
    vscode.postMessage({ type: 'azureAccounts', interactive: interactive });
  }
  function loadContainers() {
    if (!az.url) return;
    azureStatus('Loading containers…');
    vscode.postMessage({ type: 'azureContainers', accountUrl: az.url, tenantId: az.tenant });
  }
  function pickAccount(url) {
    var hit = az.accounts.filter(function (a) { return a.url === url; })[0];
    if (url !== az.url) az.container = '';
    az.url = url;
    if (hit) az.tenant = hit.tenantId;
    renderContainers([]);
    loadContainers();
  }
  function syncAzure() {
    var on = $('azureSend').value !== 'off' || $('autoCodeMap').checked; // the code map goes to the same storage account
    $('azureFields').hidden = !on;
    if (!on || azureChecked || !$('azureGroup').open) return;
    azureChecked = true;
    loadAccounts(false);
  }
  $('azureGroup').addEventListener('toggle', syncAzure);
  $('azureSend').addEventListener('change', syncAzure);
  $('azureSignIn').addEventListener('click', function () { loadAccounts(true); });
  $('azureAccount').addEventListener('change', function () { pickAccount($('azureAccount').value); });
  $('azureContainer').addEventListener('change', function () { az.container = $('azureContainer').value; });
  $('azureRefresh').addEventListener('click', function (ev) { ev.preventDefault(); loadContainers(); });
  $('azureCreate').addEventListener('click', function (ev) {
    ev.preventDefault();
    if (!az.url) { azureStatus('Sign in and choose a storage account first.', false); return; }
    azureStatus('Creating container…');
    vscode.postMessage({ type: 'azureCreate', accountUrl: az.url, tenantId: az.tenant, name: $('azureNew').value.trim() });
  });
  // Returns { text, field }, or null when the Azure part of the form is fine.
  function azureProblem() {
    if ($('azureSend').value === 'off') return null;
    if (!az.url) return { text: 'Sign in and choose a storage account.', field: $('azureAccount') };
    if (!az.container) return { text: 'Choose an Azure container.', field: $('azureContainer') };
    return null;
  }
  $('autoTag').addEventListener('change', syncAutoRelease);
  $('autoCodeMap').addEventListener('change', syncAzure);

  var codeMap = {}; // as saved

  var clean = {}; // what is known about cleaning in this repository; checked, python and installed arrive later
  var cleanRoot = '';
  var comments = {}; // as saved
  function syncComments() {
    var claude = $('commentsProvider').value === 'claude-code';
    $('commentsModel').placeholder = claude ? 'sonnet' : providerInfo($('commentsProvider').value).defaultModel || 'Model name';
  }
  function commentsProblem() {
    var limit = Number($('commentsLimit').value);
    return limit >= 0.1 && limit <= 20 ? null : { text: 'Enter a largest request between 0.1 and 20 MB.', field: $('commentsLimit') };
  }
  $('commentsProvider').addEventListener('change', function () { $('commentsModel').value = ''; syncComments(); });
  $('commentFiles').addEventListener('click', function () {
    vscode.postMessage({ type: 'commentFiles', redo: $('commentKind').value === 'all' });
    $('commentKind').value = 'new'; // a redo is never repeated by accident
  });
  function syncClean() {
    $('cleanOn').disabled = !cleanRoot;
    $('cleanOn').parentNode.classList.toggle('disabled', !cleanRoot);
    ['cleanText', 'cleanImages'].forEach(function (id) {
      $(id).disabled = !$('cleanOn').checked;
      $(id).parentNode.classList.toggle('disabled', !$('cleanOn').checked);
    });
  }
  function cleanProblem() {
    return cleanRoot && $('cleanOn').checked && !$('cleanText').checked && !$('cleanImages').checked
      ? { text: 'Choose what to clean in new files: text, images or both.', field: $('cleanText') } : null;
  }
  $('cleanOn').addEventListener('change', syncClean);
  $('inspectNew').addEventListener('click', function () { vscode.postMessage({ type: 'inspectNewFiles' }); });
  $('autoRelease').addEventListener('change', syncReleaseTitle);

  $('saveSettings').addEventListener('click', function () {
    var problem = commentsProblem() || cleanProblem() || azureProblem();
    showProblem(problem);
    if (problem) return;
    stashFields();
    vscode.postMessage({
      type: 'saveSettings',
      provider: st.current,
      keys: st.keys,
      models: st.models,
      baseUrl: $('baseUrl').value,
      claudePath: $('claudePath').value,
      autoTag: $('autoTag').checked,
      autoRelease: $('autoRelease').checked,
      releaseTitle: $('releaseTitle').value,
      codeMap: { root: codeMap.root || '', on: $('autoCodeMap').checked },
      readmePath: $('readmePath').value,
      githubUser: $('githubUser').value,
      portfolioSite: $('portfolioSite').value,
      azure: {
        send: $('azureSend').value,
        accountUrl: az.url,
        tenantId: az.tenant,
        container: az.container,
        overwrite: $('azureOverwrite').checked
      },
      comments: {
        provider: $('commentsProvider').value,
        model: $('commentsModel').value,
        limitMb: $('commentsLimit').value,
        check: $('commentsCheck').checked
      },
      clean: { root: cleanRoot, on: $('cleanOn').checked, text: $('cleanText').checked, images: $('cleanImages').checked }
    });
  });
  $('browseReadme').addEventListener('click', function (ev) { ev.preventDefault(); vscode.postMessage({ type: 'browseReadme' }); });
  $('cancelSettings').addEventListener('click', function () { showSettings(false); });

  var promptRestored = false; // later refreshes leave the dropdown as it is
  window.addEventListener('message', function (e) {
    var msg = e.data;
    if (msg.type === 'items') {
      if (!promptRestored) $('promptGroup').open = !!msg.promptOpen;
      promptRestored = true;
      attachments = msg.attachments || {};
      presetModels = msg.presetModels || {};
      presetDefaults = msg.presetDefaults || {};
      providerList = msg.providers || [];
      renderProviderPick();
      render(msg.items);
      renderPresets(msg.presets || []);
      if (msg.git) {
        $('gittext').textContent = msg.git.text;
        $('gitstatus').className = 'gitstatus' + (msg.git.inRepo ? ' repo' : '');
        renderRepos(msg.git);
        renderCommits(msg.git);
        renderVersion(msg.git); // after the commits: it depends on the chosen one
      }
    }
    if (msg.type === 'versionTyped' && msg.root === version.root) {
      version.typed = msg.value;
      showVersion();
    }
    if (msg.type === 'commitVersion' && msg.root === version.root && msg.commit === $('commit').value) {
      version.filled = msg.filled;
      showVersion();
    }
    if (msg.type === 'showSettings') {
      st.providers = msg.providers || [];
      st.keys = msg.keys || {};
      st.models = msg.models || {};
      st.current = msg.provider || 'gemini';
      var sel = $('provider');
      sel.textContent = '';
      st.providers.forEach(function (p) {
        var o = document.createElement('option');
        o.value = p.id;
        o.textContent = p.label;
        sel.appendChild(o);
      });
      sel.value = st.current;
      $('baseUrl').value = msg.baseUrl || '';
      $('claudePath').value = msg.claudePath || '';
      $('readmePath').value = msg.readmePath || 'README.md';
      $('githubUser').value = msg.githubUser || '';
      $('portfolioSite').value = msg.portfolioSite || '';
      $('autoTag').checked = !!msg.autoTag;
      $('autoRelease').checked = !!msg.autoRelease;
      $('releaseTitle').value = msg.releaseTitle === 'commit' ? 'commit' : 'version';
      codeMap = msg.codeMap || {};
      $('autoCodeMap').checked = !!codeMap.root && !!codeMap.on;
      $('autoCodeMap').disabled = !codeMap.root;
      $('autoCodeMap').parentNode.classList.toggle('disabled', !codeMap.root);
      $('codeMapRepo').textContent = !codeMap.root ? 'Auto code map needs a repository with a GitHub origin remote.'
        : 'Repository for Auto code map: ' + codeMap.name + '. ' + (codeMap.project ? 'Website project: ' + codeMap.project + '.' : 'You choose its website project after saving.');
      comments = msg.comments || {};
      $('commentsProvider').textContent = '';
      st.providers.forEach(function (p) {
        var o = document.createElement('option');
        o.value = p.id;
        o.textContent = p.label;
        $('commentsProvider').appendChild(o);
      });
      $('commentsProvider').value = comments.provider || 'claude-code';
      $('commentsModel').value = comments.model || '';
      $('commentsLimit').value = comments.limitMb || 2;
      $('commentsCheck').checked = !!comments.check;
      $('commentsCheck').disabled = !comments.root;
      $('commentsCheck').parentNode.classList.toggle('disabled', !comments.root);
      $('commentsRepo').textContent = comments.root ? 'Repository: ' + comments.name + '. The other settings here apply to every project.' : 'The check needs a git repository.';
      syncComments();
      clean = msg.clean || {};
      cleanRoot = clean.root || '';
      $('cleanOn').checked = !!clean.on;
      $('cleanText').checked = clean.text !== false;
      $('cleanImages').checked = clean.images !== false;
      $('cleanRepo').textContent = cleanRoot ? 'Repository: ' + clean.name
        : clean.failed ? 'The cleaning setup of this repository could not be read: ' + clean.failed
        : 'No git repository was found. Open a folder with a git repository to use this.';
      $('cleanStatus').textContent = cleanRoot ? 'Checking for Python…' : '';
      $('cleanStatus').className = 'status';
      syncClean();
      var saved = msg.azure || {};
      az = { accounts: [], url: saved.accountUrl || '', tenant: saved.tenantId || '', container: saved.container || '' };
      $('azureSend').value = saved.send || 'off';
      renderAccounts();
      renderContainers([]);
      azureStatus('');
      $('azureNew').value = '';
      azureWarning = '';
      azureChecked = false;
      $('azureOverwrite').checked = !!saved.overwrite;
      showProblem(null);
      var open = msg.open || {};
      GROUPS.forEach(function (id) { $(id + 'Group').open = !!open[id]; });
      syncAzure();
      syncAutoRelease();
      loadFields();
      syncSummaries();
      showSettings(true);
      window.scrollTo(0, 0);
      reveal((msg.target && target(msg.target)) || $('aiGroup').querySelector('summary'), !msg.target);
    }
    if (msg.type === 'claudeStatus') {
      $('claudeStatus').textContent = msg.text;
      $('claudeStatus').className = 'status ' + (msg.ok ? 'ok' : 'err');
      claudeWarning = msg.ok ? '' : msg.problem;
      syncSummaries();
    }
    if (msg.type === 'cleanStatus') {
      $('cleanStatus').textContent = msg.text;
      $('cleanStatus').className = 'status ' + (msg.ok ? 'ok' : 'err');
      clean.checked = true;
      clean.python = msg.python;
      clean.installed = msg.installed;
      syncSummaries();
    }
    if (msg.type === 'azureAccounts') {
      az.signedIn = msg.ok ? msg.text : '';
      azureWarning = msg.accounts ? '' : 'Sign in';
      azureStatus(msg.text, msg.ok);
      if (msg.accounts) {
        az.accounts = msg.accounts;
        var known = az.accounts.some(function (a) { return a.url === az.url; });
        renderAccounts();
        if (known) pickAccount(az.url);
        else if (az.accounts.length === 1) { pickAccount(az.accounts[0].url); renderAccounts(); }
      }
      syncSummaries();
    }
    if (msg.type === 'azureContainers' && msg.accountUrl === az.url) {
      azureStatus(msg.text || az.signedIn || '', msg.text || az.signedIn ? msg.ok : undefined);
      if (msg.containers) {
        if (msg.selected) {
          az.container = msg.selected;
          $('azureNew').value = '';
          if (problemField === $('azureContainer')) showProblem(null);
        }
        renderContainers(msg.containers);
        syncSummaries();
      }
    }
    if (msg.type === 'commentCount') $('commentCount').textContent = msg.text;
    if (msg.type === 'readmePicked') { $('readmePath').value = msg.value || ''; }
    if (msg.type === 'settingsSaved') {
      showSettings(false);
      setNotice('Settings saved ✓', 'ok');
    }
    if (msg.type === 'saved') {
      titleEl.value = '';
      contentEl.value = '';
      saveState();
      syncDraft();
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
