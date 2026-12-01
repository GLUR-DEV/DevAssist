# DevAssist

DevAssist is a VS Code extension that saves text and prompts locally.

## Features

- Save raw text and titles from the clipboard or upload `.txt` files directly into local storage.
- List, open, search, and delete saved items.
- Run built-in prompt presets using AI providers with optional attachments (`none`, `git diff`, or `project` files).
- Automatically tag commits, generate release logs, publish GitHub releases, and update `README.md` when pushing code.

## Installation

1. Package the extension using the `package` script:
   ```bash
   npm run package
   ```
2. In VS Code, open the Command Palette and run **Extensions: Install from VSIX...**, then select the generated `.vsix` file.

## Usage

1. **Add Text from Clipboard**: Open the Command Palette or sidebar to save the current clipboard contents with a title.
2. **Add Text from .txt File**: Upload one or more `.txt` files from disk into your local storage.
3. **List / Open Saved Text**: View all saved items in a quick pick list or the sidebar and open any item in an editor tab.
4. **Search Saved Text**: Search titles and contents case-insensitively across all saved items.
5. **Delete Saved Text**: Remove saved items from storage.
6. **Sidebar & Presets**: Use the `DevAssist` view container in the Activity Bar to manage saved text, configure settings, and run prompt presets against uncommitted changes or specific git commits.

## Settings

- `devAssist.provider`: AI provider to use (`gemini`, `openrouter`, `groq`, `mistral`, `github`, or `custom`). Default is `gemini`.
- `devAssist.apiKey.<providerId>`: API key for the selected provider (stored securely).
- `devAssist.models`: Custom model overrides per provider.
- `devAssist.customBaseUrl`: Custom base URL for the OpenAI-compatible provider. Default is `""`.
- `devAssist.autoTag`: Automatically tag pushed commits as `vX.Y.Z`. Default is `false`.
- `devAssist.autoRelease`: Publish a GitHub release from `output/vX.Y.Z/RELEASE_NOTES.md` after autotagging. Default is `false`.
- `devAssist.releaseTitle`: Title format for GitHub releases (`version` or `commit`). Default is `version`.
- `devAssist.autoReadme`: Automatically regenerate and handle `README.md` after autotagging. Default is `false`.
- `devAssist.readmeMode`: What to do with the generated README (`view`, `commit`, or `push`). Default is `push`.

## Presets

- `Change&ReleaseLog.txt`: Produces a `CHANGELOG.md` entry and `RELEASE_NOTES.md` from a git diff.
- `CommitMessage.txt`: Generates a single concise commit message from a git diff.
- `CreateReadMe.txt`: Generates a complete `README.md` for the entire project workspace.
- `UpdateReadMe.txt`: Updates an existing `README.md` using the latest git diff.

## Development

- Run the extension locally by opening the project folder in VS Code and pressing `F5` to launch the Extension Development Host.
- Package the extension into a `.vsix` file:
  ```bash
  npm run package
  ```

## Project structure

- `extension.js`: Extension activation, command registrations, storage layer, automation workflows, and sidebar message handling.
- `webview.js`: Sidebar HTML view template, styles, and client-side UI logic.
- `git.js`: Git repository utilities, diff generation, commit listings, tag management, and push state tracking.
- `providers.js`: AI provider routing and OpenAI-compatible chat completion handling.
- `gemini.js`: Google Gemini REST API integration.
- `github.js`: GitHub REST API integration for publishing releases.
- `presets/`: Read-only prompt template files (`Change&ReleaseLog.txt`, `CommitMessage.txt`, `CreateReadMe.txt`, `UpdateReadMe.txt`).
- `package.json`: Extension manifest defining commands, views, scripts, and configuration.

## License

UNLICENSED