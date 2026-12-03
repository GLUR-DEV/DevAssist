# DevAssist

DevAssist saves pasted text and `.txt` uploads locally inside VS Code, then lets you list, open, search, and delete them. It also runs AI prompt presets against git diffs and project files, and can tag and release pushed commits automatically.

## Features

- Save text by pasting it in the **DevAssist** sidebar or uploading a `.txt` file; each item is stored locally with a title.
- List, open, search, and delete saved items from the sidebar or from the Command Palette commands.
- Run prompt presets with an attachment of none, the git diff, the project files, or both.
- Choose the diff source in the sidebar: uncommitted changes or any commit in history.
- Configure provider, API keys, models, base URL, README location, autotag, and auto release in the sidebar Settings form.
- When a commit is pushed, the automation watches git refs, tags it `vX.Y.Z`, pushes the tag, and optionally publishes a GitHub release from `output/vX.Y.Z/RELEASE_NOTES-vX-Y-Z.md`.

## Installation

Build the extension with `npm run package`, which runs `vsce package`. This produces a `.vsix` file. Install it in VS Code with **Extensions: Install from VSIX...** and select the file. The `.vscodeignore` file excludes `.vscode/`, `.gitignore`, `node_modules/`, `package-lock.json`, and `*.vsix` from the package. The repo is at https://github.com/GLUR-DEV/DevAssist.git.

## Usage

Open the **DevAssist** sidebar from the activity bar to begin.

**Save text**
Choose a provider, a model, and attachments, paste text into the content box, enter a title, and click **Save**. Or click **Upload .txt** to add a text file. The same actions run from the Command Palette as `devAssist.addFromClipboard` and `devAssist.addFromFile`.

**Work with saved items**
The sidebar list shows every saved item with its title, size, and source. Click **Open** to view an item, type in the search box to filter titles and contents, or click **Delete** to remove an item. The Command Palette also offers `devAssist.list`, `devAssist.search`, and `devAssist.delete`.

**Git panel and commit picker**
The sidebar shows the current branch and a summary of unpushed changes. Use the **Git diff from** dropdown to run a preset against uncommitted changes or a selected commit. Optionally enter a **Version override** to use instead of the version detected from the commit or `package.json`.

**Run a preset**
Pick a preset, choose what to attach (none, git diff, project files, or both), and click **Run**. Prompts, diffs, and project files are sent to the selected AI provider.

- `presets/Change&ReleaseLog.txt` attaches the git diff and writes `CHANGELOG-vX-Y-Z.md` and `RELEASE_NOTES-vX-Y-Z.md` to `output/v<version>/` (or `output/` when no version is found), then opens them.
- `presets/CheckReadme.txt` attaches the README and project files and opens an audit report in a new tab. The README is not changed.
- `presets/CommitMessage.txt` attaches the git diff and opens a generated commit message in a new tab.
- `presets/CreateReadme.txt` attaches the project files and creates or replaces `README.md`, asking before replacing an existing file.
- `presets/UpdateReadme.txt` attaches the diff and project files and applies edits to the README, opening it for review. Nothing is committed or pushed.

**Settings**
Click **Settings** (the gear icon) in the sidebar title to open the settings form (`devAssist.openSettings`).

## Settings

Settings are stored by the extension and changed in the sidebar Settings form.

- `devAssist.provider`: AI provider. Default `gemini`. Choices: Google Gemini, OpenRouter, Groq, Mistral, GitHub Models, Custom (OpenAI-compatible).
- API keys: stored per provider in VS Code secrets as `devAssist.apiKey.<providerId>`.
- `devAssist.models`: model per provider. Defaults: Google Gemini `gemini-3.5-flash-lite`, OpenRouter `qwen/qwen3-coder:free`, Groq `llama-3.3-70b-versatile`, Mistral `codestral-latest`, GitHub Models `openai/gpt-4o-mini`, Custom empty.
- `devAssist.customBaseUrl`: base URL for the Custom provider. Default empty.
- `devAssist.autoTag`: tag pushed commits `vX.Y.Z`. Default `false`.
- `devAssist.autoRelease`: publish a GitHub release after tagging. Requires autotag. Default `false`.
- `devAssist.releaseTitle`: release title source, `version` or `commit`. Default `version`.
- `devAssist.versionOverride`: version used by autotag and releases instead of the detected version. Default empty.
- `devAssist.attachments`: attachment choice per preset, `none`, `diff`, `project`, or `diff+project`.
- `devAssist.presetModels`: provider and model override per preset.
- `devAssist.readmePath`: README location per workspace. Default `README.md`.
- `devAssist.azure.send`: send generated changelog and release logs to Azure Blob Storage. `off`, `changelog`, `release`, or `both`. Default `off`.
- `devAssist.azure.auth`: `connectionString` or `entra` (Microsoft Entra ID sign in). Default `connectionString`.
- `devAssist.azure.container`: Azure container name. Default empty.
- `devAssist.azure.accountUrl`: storage account URL for Entra ID auth. Default empty.
- `devAssist.azure.overwrite`: overwrite existing blobs. Default `false`.
- Azure connection string: stored in VS Code secrets as `devAssist.azure.connectionString`.

## Presets

Each preset file in `presets/` is a prompt with an optional `.json` config that sets its attachments, default attachment, provider, and model.

- `presets/Change&ReleaseLog.txt`: sends the git diff. Writes `CHANGELOG-vX-Y-Z.md` and `RELEASE_NOTES-vX-Y-Z.md` under `output/v<version>/`. Provider Google Gemini, model `gemini-3.5-flash-lite`.
- `presets/CheckReadme.txt`: sends the README and project files. Returns an audit report in a new tab; does not touch the README.
- `presets/CommitMessage.txt`: sends the git diff. Returns a commit message in a new tab. Provider Google Gemini, model `gemini-3.5-flash-lite`.
- `presets/CreateReadme.txt`: sends the project files. Creates or replaces `README.md`. Provider OpenRouter, model `nvidia/nemotron-3.5-super-vl:free`.
- `presets/UpdateReadme.txt`: sends the diff, project files, and README. Applies edits to the README. Provider OpenRouter, model `nvidia/nemotron-3.5-super-vl:free`.

## Development

Open the folder in VS Code and press F5, or use the **Run Extension** configuration in `.vscode/launch.json`, to launch an Extension Development Host. Run `npm run package` (`vsce package`) to build a `.vsix`. Requires VS Code `^1.80.0`.

## Project structure

- `extension.js` — storage, presets, settings, commands, sidebar provider, and automation.
- `webview.js` — sidebar HTML and client logic.
- `providers.js` — AI provider clients (Gemini and OpenAI-compatible).
- `gemini.js` — Gemini REST API caller.
- `git.js` — git helpers: repo root, commits, diffs, tags, push state.
- `azure.js` — Azure Blob Storage upload for generated changelog and release logs.
- `github.js` — GitHub release creation.
- `package.json` — manifest, commands, views, and scripts.
- `.vscode/launch.json` — Run Extension debug configuration.
- `presets/` — prompt preset `.txt` files with `.json` configs.

## License

UNLICENSED
