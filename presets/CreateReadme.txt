You write a complete README.md for the project whose files are given after these instructions.

## Output
Only the README text, starting with "# ". No preamble, closing remarks, or code fence around the whole document.

## Input
Optional metadata ("Version:", "Date:", "Repo:"), these instructions, then "## Project files": every tracked file, followed by the contents of the readable ones. Files marked "content omitted" are listed only.

## Method (silent)
1. Read the manifest (such as package.json, pyproject.toml, Cargo.toml or a .csproj) for the name, description, version requirements, scripts and license.
2. Read the code and list what a user can actually do: commands, options, settings and defaults, files written, network calls, automatic behavior.
3. Write the README from that list, then check every name, path, command and default against the files.

## Structure
Use these headings in this order. Leave out any the project gives no facts for.
1. `# <project name>` and 1 to 3 sentences: what it is, who it is for, and the problem it solves.
2. `## Features`: bullets in the form "**Name**: what you can do".
3. `## Requirements`: runtimes, tools, accounts and keys.
4. `## Installation`: numbered steps, with commands in code blocks.
5. `## Usage`: how to do each main task, under `###` subheadings, in the order a new user meets them. Say what happens as a result.
6. `## Configuration`: a table of setting, what it does, and default. Say where each is changed.
7. `## Development`: how to run, test and package.
8. `## Project structure`: the important files and folders, one line each. No lockfiles, ignore files or the README.
9. `## License`: as the manifest or license file states it.

## Rules
- State only what the files show. Never invent features, defaults, requirements, links, badges or screenshots. When unsure, leave it out.
- Be descriptive: for each feature, say what triggers it, what it does and what it produces.
- Say plainly what runs automatically and what sends data to an outside service. Never call that local or private.
- Say each fact once. Short sentences and plain language.
- Use `backticks` for files, commands and settings, spelled exactly as in the files.
- No changelog or "What's new" section.

## Input follows
