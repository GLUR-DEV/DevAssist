# DevAssist

DevAssist is a VS Code extension for developers that runs AI presets on your git diff or project files to write commit messages, changelogs, release notes and READMEs. It can also write your GitHub profile README from your public repositories. It can also tag pushed commits, publish GitHub releases, upload logs to Azure and keep a searchable library of saved text.

## Features

- **Presets**: click **Run** on `CommitMessage`, `Change&ReleaseLog`, `CreateReadme` or `UpdateReadme` to send its prompt, with a git diff or project files, to an AI provider.
- **Profile README**: click **Run** on `CreateProfileReadme` or `UpdateProfileReadme` to design or correct the README on your GitHub profile.
- **Portfolio highlights**: click **Run** on `PortfolioHighlights` to turn a project's changelogs into a draft of its best work for your portfolio website, with before and after pictures or diagrams.
- **Code map**: turn a repository's last commit into a 3D map of its files, classes and links for your portfolio website.
- **Choice of provider**: use Google Gemini, Claude Code, OpenRouter, Groq, Mistral, GitHub Models or a custom OpenAI-compatible endpoint.
- **Logs for all versions**: generate changelogs, release notes or both for every version in the repository's history.
- **Resend logs**: send saved release notes to GitHub releases, and saved changelogs to Azure, again.
- **Multiple repositories**: when the workspace holds more than one git repository, pick which one DevAssist works on.
- **Saved text**: paste text or upload `.txt` files, then list, open, search and delete them.
- **Git status**: the sidebar shows the branch and the files and lines changed since the last push.
- **Autotag**: when enabled, a commit you push is tagged `vX.Y.Z` and the tag is pushed.
- **Auto releaselog**: when enabled, a newly created tag gets a published GitHub release built from your release notes.
- **Auto code map**: when enabled, a push to the default branch opens a preview of the new code map, ready to publish.
- **Clean new files**: when enabled, a pre-commit hook removes hidden characters and image metadata from files that are new to the repository.
- **Comment files**: let Claude Sonnet comment your code files with the whole project as context. DevAssist tracks which files are done.
- **Azure upload**: when enabled, generated changelogs or release notes are sent to an Azure Blob Storage container.
- **Task Board link**: DevAssist starts with every VS Code window to link with Task Board.

## Requirements

- VS Code 1.80.0 or later.
- Git, for diffs, project files, autotag and releases.
- For AI presets, Claude Code signed in to your account, or an API key for another provider. All presets default to Claude Code.
- Node.js and npm, to package the extension.
- For the profile presets, a public GitHub profile with at least one public repository. No GitHub sign-in is needed.
- To clean new files and generated pictures, and to check new files for comments before a commit, Python 3.10 or later. No Python packages are needed.
- For commenting files with the default model, [Claude Code](https://claude.com/claude-code) signed in to your Claude account.
- For portfolio highlights, a website that offers `/api/projects`, `/api/technologies` and `/api/changelog`, as [Portfolio-Website](https://github.com/GLUR-DEV/Portfolio-Website) does, and the Azure upload requirements below. Pictures also need Chrome or Edge, and screenshots need a set-up file in the project.
- For releases, a GitHub `origin` remote and a GitHub account that can write to it.
- For Azure upload, a Microsoft account with access to a storage account and the Storage Blob Data Contributor role on it.

## Installation

1. Clone the repository and install the development dependencies:

```
git clone https://github.com/GLUR-DEV/DevAssist.git
cd DevAssist
npm install
```

2. Build the package:

```
npm run package
```

3. In VS Code, run **Extensions: Install from VSIX...** and select the generated `.vsix` file.

`package.json` names `placeholder.svg` as the icon. That file is not tracked in the repository, so a fresh clone needs it added.

## Usage

### Set up a provider

Open the **DevAssist** view in the activity bar. Click the gear icon or run **DevAssist: Settings**, then open **AI provider**.

- **Claude Code**: no API key is needed. Click **Sign in** to run Claude Code's sign-in in a terminal. Prompts count against your Claude plan's usage limits.
- **Other providers**: select the provider, enter its API key and click **Save**.

The shipped presets name Claude Code, so changing the provider in Settings does not change them. To use another provider, pick it in the **Model** row under each preset. You can enter a model there too.

### Run a preset

DevAssist finds the repository each workspace folder belongs to, plus repositories nested up to three levels inside it. Hidden, `node_modules` and `output` folders are not searched. When more than one is found, choose one under **Repository** in the sidebar. The choice is saved per workspace and applies to presets, git status, autotag and releases.

1. Under **Git diff from**, pick **Uncommitted changes** or a commit. Uncommitted changes cover tracked files only. A commit covers only that commit's changes.
2. Check the **Version**. It is filled in for you, and you can type another one. Each repository has its own.
3. Pick the **Attachments** if the preset offers a choice.
4. Click **Run**. **Open** shows the preset's prompt.

The prompt and attachments are sent to the selected provider's online service. Metadata such as the version, date and GitHub repository name can be included. DevAssist asks first if a request is larger than 500 KB.

**Project files** sends the list of git-tracked files and the contents of readable ones. Lockfiles, binaries, license files, `README.md`, the chosen README, `node_modules/`, `output/` and files over 512 KB are listed without contents. Contents stop being added at a total of 2 MB.

`CommitMessage`, `Change&ReleaseLog`, `CreateReadme` and `UpdateReadme` need a version. The **Version** field is filled in like this:

- **Uncommitted changes**: the newest version tag at or before the latest commit on the current branch, or the `package.json` version if there is no version tag. Only tags in your local copy count, so fetch tags made elsewhere.
- **A commit**: the version from its tag, then its message, then its `package.json`.
- **A version you type** is used instead, until you click **Reset** or it has been tagged. If you empty the field, it is filled in again when you leave it.

If the version already has a tag, `CommitMessage` and `Change&ReleaseLog` ask which version uncommitted changes are for, so the logs of a released version are not replaced. Your choice is put in the field as a typed version.

| Preset | Sends | Result |
|---|---|---|
| `CommitMessage` | Git diff | A commit message in a new tab. |
| `Change&ReleaseLog` | Git diff | A changelog and release notes, saved as files. |
| `CreateReadme` | Project files | A complete README. |
| `UpdateReadme` | Git diff (default), project files or both, plus the current README | Edits applied to the existing README. |
| `CreateProfileReadme` | Public GitHub profile and the repositories you tick | A profile README and banner in `output/profile/`. |
| `UpdateProfileReadme` | Public GitHub profile, repositories and live profile README | An edited copy of it in `output/profile/`. |
| `PortfolioHighlights` | The project's published changelogs and release notes, then the code of the chosen versions and what their pages show | A draft for your portfolio website's admin, with pictures. |

### Generate a changelog and release notes

Run `Change&ReleaseLog`. The files `CHANGELOG-vX-Y-Z.md` and `RELEASE_NOTES-vX-Y-Z.md` are saved to `output/vX.Y.Z/` and opened. They are then uploaded to Azure if you turned that on.

To cover the whole history, choose **Changelogs and release logs**, **Changelogs** or **Release logs** under **Logs for all versions** in the sidebar and click **Generate all**:

- It uses the `Change&ReleaseLog` prompt, provider and model, with one request per version.
- Versions come from each commit's message or `package.json`. Commits without a version are left out, and the **Version** field is not used.
- Lockfile changes are left out, and very large diffs are cut off at 2 MB per version.
- If some versions already have the files, you choose **Skip existing** or **Overwrite all**. You confirm before anything is sent.
- Files are saved to each version's `output/vX.Y.Z/` folder. Nothing is committed, tagged or released.
- You can cancel the run. It stops after three failures in a row.

### Create or update a README

`CreateReadme` writes to the README location and asks before replacing a file. If you decline, the result opens in a new tab.

`UpdateReadme` needs an existing README. It works as follows:

- Edits that do not match exactly one place are skipped.
- Edits that would largely rewrite the README are ignored.
- It can ask you to remove lines that document names the diff removes.
- If the model reports no changes but the diff suggests stale lines, a second request is sent automatically.
- The file is saved and opened for review. It is not committed.

### Create or update your GitHub profile README

Both presets read public GitHub data without signing in, so private repositories are never included. The profile is the owner of the active repository's GitHub remote, unless you enter a **GitHub username** in Settings. The **Git diff from** and **Version** fields are not used.

- `CreateProfileReadme` lists your public repositories with the six most recently pushed ticked. It writes a banner, contact links, an introduction, a card for each project and a tile for each skill. Clicking a card opens the project's code, and other links such as a live site are buttons under it. A site and its admin app can share one card.
- `UpdateProfileReadme` starts from the README that is live on your profile and makes small edits, such as outdated descriptions, missing skills and broken links. It reads up to 20 repositories in full.

The result is saved to `output/profile/` in the active repository. DevAssist asks before replacing a different draft and warns about links that are not in your GitHub data. Nothing on GitHub is changed. To publish, copy `README.md` and the `assets` folder into your `<username>/<username>` repository, then commit and push.

The prompts use short tokens such as `{{skill: Python | python}}` and `{{card: ...}}`, which DevAssist turns into images with light and dark versions. They are SVG files saved in `assets` beside the README, so your profile does not depend on an outside badge service. While saving, DevAssist downloads the logos from the Simple Icons package on cdn.jsdelivr.net. A logo that cannot be found is replaced by letters. Generated images left over from an earlier draft are removed from the draft's `assets` folder.

GitHub allows 60 requests an hour without signing in. A run uses two, plus one for each repository it reads in full.

### Draft portfolio highlights

Run `PortfolioHighlights`, or **DevAssist: Draft Portfolio Highlights** from the Command Palette. It works on the active repository. The **Git diff from** and **Version** fields are not used.

1. The first time, pick which project on your website the repository belongs to. The choice is remembered.
2. Choose **Fresh draft** to look at every version, or **Changes only** to look at versions after your last draft or the newest approved highlight. **Changes only** is offered once the project has approved highlights and newer versions.
3. The model picks up to 8 highlights and a timeline from the changelogs on your website and the GitHub release notes. It can also suggest project details, such as a summary.
4. A second request sends the code changes of the chosen versions, so each highlight is checked against what was really changed. When no commit message names a version, DevAssist looks for the changelog's names in the commits of that day.
5. Each highlight gets [pictures](#highlight-pictures): screenshots from before and after its change when it can be seen on screen, or a simple diagram when it can't.
6. The draft is uploaded to the private `highlight-drafts` container in the storage account chosen under **Azure upload**. The container is created if needed. Uploading logs can stay off.

Nothing is published. Import the draft on the project's **Highlights** tab in the website's admin, where you choose, edit and publish.

- Versions, dates and links are added by DevAssist, not by the model. A highlight links to its GitHub release, or to the commit when there is no release and DevAssist is sure which one it is. Otherwise it has no link.
- A reply with mistakes is sent back once for correction, so the text uses two to four requests. Pictures use one to six more for each highlight.
- A copy of each draft is saved to `output/highlights/`, which git ignores. If the upload fails you can try again without another model run.
- After **Auto releaselog** publishes a release, DevAssist offers to look for new highlights. **Don't ask for this repository** turns that off until you run the preset there again and pick another project.

### Highlight pictures

You review every picture in the admin before it is published. A highlight that gets none stays text only, with the reason beside it in the admin. The rest of the draft is not affected.

Pictures that were made but are not good enough are sent too, marked as **not used**, with the reason: a screenshot with placeholder text in it, or a screenshot or diagram the model is not happy with. The highlight stays text only unless you choose them in the admin, which needs admin v1.12.0 or later. Blank pictures, and pairs that look the same, are never sent.

**Screenshots** are for changes that can be seen. DevAssist runs the version before a change and the version that made it on your computer, and takes the same picture in both. The model says what to show, looks at the result, and can correct its plan twice.

- They need the set-up file described below. Without one, a change that can be seen stays text only.
- A screenshot that does not work out is not replaced by a diagram.
- Something brand new gets one picture without a "before".
- Pictures use a 1280 x 800 screen, or 390 x 844 when the change is about phones.
- The browser runs hidden with a new, empty profile. Pages can only reach the copy on your computer and the hosts you allow.
- The model chooses from fixed steps (open, click, hover, type, press a key, scroll). DevAssist never runs code written by the model.
- Your files, branch and staged changes are not touched. The copies are deleted afterwards. The pictures are kept in `output/highlights/`.
- Before they are saved or sent, all pictures and diagrams go through the [file cleaner](#clean-new-files), which removes metadata such as EXIF, XMP and C2PA certificates. This does not depend on the **Clean new files** setting, but it needs Python. Without Python the pictures are still sent, and the message says that they were not cleaned.
- Only Claude Code can look at the pictures. With another provider only the automatic checks are done: blank, no visible change, or placeholder text.

**Diagrams** are for changes with nothing to see. They work in every project, without a set-up file. The model describes two to four steps from the changelog and the code changes. DevAssist draws them, so all diagrams look the same, and the model checks the result up to three times.

- What changed is marked "Old" in the before diagram and "New" in the after diagram.
- Security work gets only an after diagram, which shows what is protected now.
- When the code of a version can't be found, the diagram is made from the changelog, and a note in the admin asks you to check it.
- The fonts are part of the extension, so nothing is downloaded.

To replace the pictures of one highlight, run **DevAssist: Retake Highlight Pictures**, choose **Automatic**, **Screenshot** or **Diagram**, and say what should be different. It lists the approved highlights and those of your last draft, if they were drafted with version 1.4.0 or later. Only the new pictures are sent, and the old ones stay until you import and publish. If the new pictures are not good enough, they are sent as not used, and the current ones stay unless you choose them.

**Set-up file.** Create `.devassist/screenshots.json` in the project. The file in your working folder is used for every old version. A website made of plain files:

```json
{
  "type": "static",
  "folders": ["public", "."],
  "pages": [{ "path": "/", "about": "Home page with the project cards" }],
  "api": { "/api/": "https://example.com" },
  "allowHosts": ["fonts.googleapis.com", "fonts.gstatic.com"]
}
```

An app that has to be started:

```json
{
  "type": "app",
  "build": [["dotnet", "build", "web/MyApp", "-c", "Release"]],
  "startIn": "web/MyApp",
  "start": ["dotnet", "bin/Release/net10.0/MyApp.dll"],
  "env": { "ASPNETCORE_URLS": "http://127.0.0.1:{port}", "ConnectionStrings__Main": "Data Source={data}/app.db" },
  "requests": [{ "path": "/api/items", "body": [{ "name": "Made-up item" }] }],
  "pages": [{ "path": "/", "about": "The list of items" }],
  "sampleData": true
}
```

| Setting | Used for |
|---|---|
| `pages` | The pages the model may start from, with what each one is. Required. |
| `allowHosts` | Web hosts that pages may load fonts and pictures from. Everything else is blocked. |
| `placeholder` | A regular expression for placeholder text that close-ups must not show. |
| `sampleData` | `true` adds a "Sample data" note to the pictures on your website. |
| `folders` | Static: where `index.html` is. The first folder that has one is used. |
| `rewrite` | Static: addresses that serve another file, such as `{ "/about": "/about.html" }`. |
| `api` | Static: addresses that are read from your live website. Nothing is ever sent to it. Old versions show today's content. |
| `replace` | Static: text to swap in the files, such as the address of an old storage account. |
| `build`, `start`, `startIn` | App: the commands, as lists of words, and the folder to start in. |
| `env` | App: environment variables. |
| `ready` | App: the address that answers once it has started. The default is `/`. |
| `requests` | App: made-up data to send after it has started. `method` is `POST` unless you set it. |

In `start` and `env`, `{port}` is a free port, `{data}` an empty folder that is deleted afterwards, and `{setup}` the `.devassist` folder.

DevAssist asks before it runs the commands of an app, and asks again when anything in `.devassist/` changes. The app runs without your saved settings: its home and settings folders are empty and web requests through the system proxy settings fail, so it cannot find secrets such as .NET user secrets. This is a safeguard, not a sandbox. Always point databases and storage at `{data}` or a test copy in `env`. Building uses your normal environment, because it needs your package folders.

### Tag and release on push

Turn on **Autotag** under **Publishing** in Settings. Automation stays idle in a window until you open the DevAssist sidebar or use one of its commands there. From then on, when you push the latest commit from this computer, on any branch, DevAssist creates the tag `vX.Y.Z` and pushes it without asking.

Opening or reloading a window, saving settings and switching repositories never tag by themselves. If the latest commit was pushed from this computer while DevAssist was not active and has no version tag, a notification offers to **Tag** it. Close it and it is not offered again for that commit. Commits that arrive by pulling or switching branches are ignored. If git's log of ref changes (`core.logAllRefUpdates`) is turned off, DevAssist cannot recognise a push, so it offers the tag instead.

The version comes from the one you typed under **Version** in the sidebar, then the commit message, then `package.json`. A version that was filled in for you is not used:

- If the version you typed and the commit message name different versions, you choose one. Cancelling leaves the commit untagged.
- If none is found, you are asked.
- The typed version is cleared once it has been tagged, and the field shows the new tag.

A commit that already has a version tag, such as `v1.2.3` or `1.2.3`, does not get a different one. No tag is pushed if the remote already has it or it exists locally on another commit. Each decision is listed in the **DevAssist** output.

With **Auto releaselog** also on, a new tag is followed by a published GitHub release. You sign in to GitHub through VS Code. The body comes from `output/vX.Y.Z/RELEASE_NOTES-vX-Y-Z.md`, so run `Change&ReleaseLog` before pushing. When a tag is offered instead, **Tag and release** is a separate button, shown only if that file exists.

### Clean new files

1. In Settings, open **Clean new files**, tick **Clean new files before commit** and choose **Hidden characters in text**, **Metadata in images** or both.
2. Click **Save**. This adds a pre-commit hook to the repository chosen in the sidebar. Other repositories are not affected.

Each commit then cleans the files that are not in the last commit, stages the cleaned versions and continues. Files already in the repository are never changed, even when you edit, move or replace them. The result is shown in a notification, the DevAssist output and the terminal.

- **Text**: removes zero-width, direction-control, tag and soft-hyphen characters and ChatGPT citation markers, and turns unusual spaces into normal ones. Characters that emoji, icon fonts and languages such as Arabic or Hindi need are kept. So is the byte order mark in PowerShell and CSV files. In Markdown front matter and HTML `<meta>` tags, only entries that exist to mark AI content, such as `ai_generated` or `c2pa`, are removed.
- **Images**: removes EXIF, GPS, XMP, IPTC, C2PA, comments and generation prompts from PNG, JPEG, WebP, GIF, SVG, BMP, TIFF, AVIF and HEIC files. Pixels, animation, rotation and colour profiles are kept. Extra images stored inside a JPEG, such as HDR gain maps, are removed.
- **Not checked**: other binary files, text that is not UTF-8 or UTF-16, text over 5 MB and images over 50 MB. They are listed and the commit continues. Lockfiles and `node_modules` are always skipped.
- **Exclusions**: list files in a `.devassistignore` file at the top of the repository, using `.gitignore` patterns.
- **Originals**: copies from the last 10 cleaning runs are kept in `.git/devassist-backup/`.
- **Problems**: if a file cannot be cleaned or Python is missing, the commit stops and nothing is changed. `git commit --no-verify` skips the hook.

Watermarks in the pixels of an image, such as SynthID, and patterns in the wording of a text are not removed or detected.

Click **Inspect new files** in the sidebar, or run **DevAssist: Inspect New Files**, to list what would be removed from new staged and untracked files. You can then clean them without committing. This works with the setting off too.

An existing shell hook is kept and runs after the cleaning. DevAssist asks before changing a hook outside `.git`, such as Husky's. Turning the setting off leaves the added lines in such a shared hook, where they do nothing.

### Comment files

1. In the sidebar, choose **Uncommented files** or **Redo all files** and click **Comment files…**, or run **DevAssist: Comment Files**.
2. Tick the files. Uncommented ones are ticked already, or all of them for a redo. The icons on a row open the file or mark it as done, for files you commented well yourself.
3. Check the number of requests and click **Comment**.
4. Use **Review changes**, **Undo**, **Stage comments** and **Retry failed** in the message at the end. Nothing is committed for you.

Every request holds the whole project and asks for comments on up to eight files, so a run on a large project uses a lot of your Claude usage. When the project is larger than **Largest request** in Settings, files linked to the ones being commented go first and the rest are only listed by name.

- **What is added**: a comment about the file, on functions and classes that need one, and on logic that is hard to follow. They name other files where there is a link. DevAssist can check that the code is unchanged, but not that a comment is true, so review them.
- **Your code**: the model only returns comments and the lines they belong to. DevAssist adds them and then checks that every other line is the same and means the same. Comments that would end up inside a string are dropped. JavaScript and TypeScript are checked with VS Code's TypeScript, Python files with Python.
- **Your comments** are never changed. A redo replaces only comments that DevAssist added and nobody edited.
- **Files**: JavaScript, TypeScript, JSX, C#, Java, Go, Rust, C, C++, Python, shell, PowerShell, CSS, SCSS, Less, HTML, XML and .NET project files, YAML, TOML, JSONC, INI, `.properties`, Dockerfiles and ignore files. JSON, Markdown and text files are left out, and so are generated and minified files, `vendor`, `dist`, `output` and similar folders, and files over 512 KB.
- **Secrets**: `.env` files, keys and files such as `secrets.json` are never sent. Other files are sent as they are.
- **Exclusions**: list files in `.devassistcommentignore` at the top of the repository, using `.gitignore` patterns.
- **Tracking**: `.devassist-comments.json` at the top of the repository lists the files that are done. Commit it with your code. A commented file that you change later stays done and is listed under **Changed since commented**.
- Comments in HTML, CSS and browser scripts can be read by visitors of a website, unless your build removes them.

With **Check new files before commit** on, a commit that has new files without comments stops, in VS Code and in a terminal. Click **Comment new files** or **Mark as done** in VS Code, then stage and commit again. It only covers files that can be commented and are not in the last commit. `git commit --no-verify` skips it. It shares its hook with **Clean new files**, which runs first, but either works without the other.

### Generate a code map

Run **DevAssist: Generate Code Map** from the Command Palette. It reads the active repository's last commit on your computer, without an AI model, and shows a preview. Nothing is sent until you click **Publish**.

1. Once, create a container named `codemaps` in your storage account with the anonymous access level **Blob**. Create it in the Azure portal, because containers created by DevAssist are private.
2. Choose the storage account under **Azure upload** in Settings. Uploading logs can stay off.
3. Commit and push your work, then run the command. The first time, pick which project on your website the repository belongs to.
4. Check the notes at the top of the preview and the files beside it. Drag to turn the map, scroll to zoom, and click a file to see its links.
5. Click **Publish**. The map is saved as `codemaps/<project>.json` and replaces the last one.

- The repository must be public on GitHub, because the map shows file, class and function names and links to the source.
- C#, JavaScript and Python are read by a real parser. Razor, HTML, CSS and SQL are read by simpler rules. TypeScript is not supported yet.
- When a name could mean more than one file, no link is made.
- Libraries, minified files, build output, EF Core migrations, designer files, folders named `vendor`, and files and folders starting with a dot are always left out. A map holds up to 400 files.
- After **Auto releaselog** publishes a release, DevAssist offers to make a new map. **Don't ask for this repository** turns that off. Repositories with **Auto code map** on don't get this offer.

To leave out more files or add links that can't be found in the code, create `.devassist/codemap.json` in the project. The file in your working folder is used, so it need not be committed.

```json
{
  "ignore": ["Reference/", "*.test.js"],
  "links": [
    { "from": "public/content.js", "to": "src/worker.js", "label": "fetches /api/projects" }
  ]
}
```

- `ignore`: files or folders. `*` stands for any part of a name and `**` for any folders. Without a slash inside it, a pattern counts in every folder.
- `links`: paths from the root of the repository, with an optional label of up to 80 characters.

#### Make one after each push

Tick **Auto code map** under **Publishing** in Settings and click **Save**. It is saved for the repository chosen in the sidebar and works with or without **Autotag**. If the repository is not linked to a project on your website yet, you choose it after saving. Ticking it also shows the storage account under **Azure upload** when sending logs is off.

From then on, when you push the latest commit from this computer to the default branch on GitHub, DevAssist makes a new map and opens its preview beside your editor. Nothing is sent until you click **Publish**.

- The map is made after tagging and the release are finished, so it shows the new version. It is also made when they fail.
- No preview opens when the published map already shows the same files, links and line numbers, for example after a change to only the README. The website then keeps showing the earlier commit and version.
- A new push replaces an automatic preview that is still open. A preview you opened yourself stays, and the new one follows when you close it.
- A preview you close without publishing is not opened again for that commit. Run **DevAssist: Generate Code Map** to make it anyway.
- As with Autotag, pushes are noticed once the DevAssist sidebar was opened or one of its commands was used in the window. For a push made before that, a notification offers the map once.
- Only the repository chosen in the sidebar is watched, and only pushes to `origin` count.
- If a map can't be made, a notification gives the reason and **Try again**. Skipped pushes are listed in the **DevAssist** output.

### Upload logs to Azure

1. In Settings, open **Azure upload** and set **Send generated logs to Azure**.
2. Click **Sign in with Microsoft**. DevAssist signs in with Microsoft Entra ID through VS Code.
3. Choose a **Storage account**. The list covers the tenants and subscriptions you can access.
4. Choose a **Container**, or enter a name under **New container** and click **Create**. A private container is created straight away. **↻** reloads the list.
5. Click **Save**. Saving with an account and container chosen deletes any stored Azure connection string.

Your account needs the Storage Blob Data Contributor role on the storage account. A new role can take a few minutes to apply.

Uploads happen automatically after a preset saves matching files. **Generate all** asks before the run whether to upload its files. A failed upload is retried once.

### Resend logs

Use this after correcting a saved log, or when a release or upload is missing. It works without **Auto releaselog** and with the Azure upload set to **Don't send**.

1. Click **Resend logs…** in the sidebar, or run **DevAssist: Resend Logs**.
2. Tick the logs to send. The list shows what is in the active repository's `output/vX.Y.Z/` folders, newest version first. The icon on a row opens the file.
3. For changelogs, choose the Azure container the first time. It is remembered for this repository, because changelog names don't include the project. The storage account is the one in Settings, and choosing another there makes DevAssist ask for the container again.
4. Check the summary and click **Resend**. **Change container** picks another container.

- **Release logs** go to GitHub. An existing release gets the new notes and keeps its title, link, date and files. A missing release is created, titled as set under **Release title**, and is marked **Latest** only if its version is higher than every published one.
- **Changelogs** go to Azure and replace a file with the same name, whatever **Overwrite existing files** says.
- **Skipped**: versions without a tag on GitHub, versions with only a draft release, and empty files. No tags are created.
- **Problems**: a failed file is tried once more, and the rest continues. If access is refused, nothing more is sent to that destination. The message at the end offers **Retry failed**.
- Cancelling stops before the next file. What was already sent stays.

### Save and find text

In the sidebar, open **New prompt**, enter a title and text, choose a provider, model and attachments, then click **Save**. An unsaved title and text are kept while you use other sidebar views, and the closed dropdown shows **Draft**. **Upload .txt** adds files using the same three choices. Saved items can be searched by title or content, opened and deleted. They have no **Run** button.

The same tasks are available from the Command Palette:

- **DevAssist: Add Text from .txt File**
- **DevAssist: Add Text from Clipboard**
- **DevAssist: List / Open Saved Text**
- **DevAssist: Search Saved Text**
- **DevAssist: Delete Saved Text**

Items are stored as files in the extension's VS Code global storage folder.

## Configuration

Change these in the DevAssist Settings form unless noted. API keys are kept in VS Code secrets.

The form has five dropdowns, with README location, GitHub username and Portfolio website below them. Each dropdown shows its current values, or a ⚠ warning when something needs attention, such as a missing API key. DevAssist remembers which dropdowns you leave open, for all projects.

| Where | Setting | What it does | Default |
|---|---|---|---|
| AI provider | Provider | Provider used when a preset or sidebar choice names none | Google Gemini |
| AI provider | API key | Key for each provider except Claude Code | Empty |
| AI provider | Model | Model for each provider | See below |
| AI provider | Base URL | HTTPS endpoint for the custom provider | Empty |
| AI provider | Claude Code path | Location of Claude Code | Found automatically |
| Publishing | Autotag | Tags the commits you push and pushes the tags | Off |
| Publishing | Auto releaselog | Publishes a GitHub release. Requires Autotag | Off |
| Publishing | Release title | Version number or commit message | Version number |
| Publishing | Auto code map | Opens a preview of a new code map after a push to the default branch, saved per repository | Off |
| Comments | Provider and model | Writes the comments | Claude Code, `sonnet` |
| Comments | Largest request | Most that is sent at once, in MB. Lower it for models that accept less | 2 |
| Comments | Check new files before commit | Stops commits with new files that have no comments, saved per repository | Off |
| Clean new files | Clean new files before commit | Cleans hidden characters, image metadata or both, saved per repository | Off |
| Azure upload | Send generated logs to Azure | Don't send, Changelogs, Release logs or Both | Don't send |
| Azure upload | Storage account | Azure storage account to upload to, chosen after Microsoft sign-in | Empty |
| Azure upload | Container | Destination container | Empty |
| Azure upload | Overwrite existing files | Replaces files already in the container | Off |
| Below the dropdowns | README location | README used by the README presets, saved per project | `README.md` |
| Below the dropdowns | GitHub username | Whose public profile the profile presets read | Owner of the repository's GitHub remote |
| Below the dropdowns | Portfolio website | Where `PortfolioHighlights` reads your projects and changelogs | `https://glursolutions.com` |
| Under each preset | Attachments | What the preset sends | Set by the preset |
| Under each preset | Model row | Provider and model override | Set by the preset |
| Resend logs | Azure container | Container for resent changelogs, saved per repository | Asked the first time |
| Sidebar | Version | Version for presets. A typed one is also used for tags and releases, saved per repository and cleared after tagging | Newest version tag on the branch |

Default models:

| Provider | Model |
|---|---|
| Google Gemini | `gemini-3.5-flash-lite` |
| Claude Code | `haiku` |
| OpenRouter | `qwen/qwen3-coder:free` |
| Groq | `llama-3.3-70b-versatile` |
| Mistral | `codestral-latest` |
| GitHub Models | `openai/gpt-4o-mini` |
| Custom | None |

`CommitMessage` and `Change&ReleaseLog` use `haiku`. The four README presets and `PortfolioHighlights` use `sonnet`.

## Development

- **Run**: `launch.json` holds a **Run Extension** configuration. Place it in `.vscode/` so VS Code picks it up, then press F5.
- **Debug**: open **View > Output** and select **DevAssist** to see why automation ran or was skipped.
- **Package**: run `npm run package`.

## Project structure

- `extension.js`: activation, commands, storage, presets and automation.
- `webview.js`: sidebar and settings interface.
- `providers.js`: provider list and OpenAI-compatible requests.
- `gemini.js`: Gemini API requests.
- `git.js`: git diffs, versions, tags and file collection.
- `github.js`: GitHub release creation and updates.
- `profile.js`: public GitHub profile data, and the images for profile READMEs.
- `portfolio.js`: the portfolio website's projects and changelogs, and the highlight drafts.
- `codemap/`: reads the source files (`languages.js`), finds the links (`links.js`), places the files in 3D (`layout.js`) and shows the preview (`preview.js`). `codemap/parsers/` holds unmodified files from [Tree-sitter](https://github.com/tree-sitter/tree-sitter), under the MIT license.
- `screenshots.js`: runs old versions of a project and plans, takes and checks the highlight pictures.
- `diagrams.js`: checks and draws the diagrams for changes with nothing to see.
- `fonts/`: the fonts of the diagrams, [Bricolage Grotesque](https://github.com/ateliertriay/bricolage) and [JetBrains Mono](https://github.com/JetBrains/JetBrainsMono), under the SIL Open Font License.
- `browser.js`: drives Chrome or Edge.
- `azure.js`: Azure storage account lookup, containers and Blob Storage uploads.
- `comments.js`: finds files to comment, places and checks the comments, and tracks which files are done.
- `comments/`: the prompt for commenting, and the Python check that runs before a commit.
- `cleaner.js`: pre-commit hook setup and the link to the Python cleaner.
- `cleaner/`: the Python cleaner and its hook. `cleaner/vendor/` holds unmodified files from [watermarks-remover](https://github.com/guillaumemeyer/watermarks-remover), under the MIT license.
- `taskboard.js`: link with Task Board.
- `presets/`: a prompt (`.txt`) and its defaults (`.json`) for each preset.
- `package.json`: extension manifest.
- `launch.json`: debug configuration.

## License

`UNLICENSED`, as stated in `package.json`.
