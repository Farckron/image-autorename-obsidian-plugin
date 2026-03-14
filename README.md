# Foldername Image Auto-Name

Auto-name pasted and dropped images in Obsidian using deterministic templates and safe collision handling.

## Why this plugin exists

Obsidian’s default pasted image naming is functional but can become inconsistent across notes and folders. This plugin keeps attachment names predictable, readable, and sortable, while still staying lightweight and easy to configure.

## Features

- Template-based naming with placeholders:
  - `{index}`: numeric index (`0`, `1`, `2`, ...)
  - `{folderName}`: active note parent folder name
  - `{fileName}`: active note basename
- Two save locations:
  - same folder as current note
  - custom folder path from vault root
- Smart indexing behavior:
  - per note when `{folderName}` and `{fileName}` are both used
  - per folder otherwise
- Collision-safe creation:
  - indexed mode auto-increments on collisions
  - non-indexed mode uses Obsidian-style suffixes (`name`, `name 1`, `name 2`)
- Safe filename sanitization for common filesystem constraints.

## Commands

- `Foldername Image Auto-Name: Open plugin settings`

Note: image handling itself is event-driven (paste/drop in editor), not command-driven.

## Settings

- `Save location`
  - `Same folder as note`
  - `Custom folder (vault root path)`
- `Custom folder path`
  - Example: `Attachments` or `Assets/Images`
- `Filename template`
  - Default: `{folderName}-{fileName}-{index}`
- `Insert as wiki embed`
  - On: `![[path/to/image.png]]`
  - Off: `![](relative/path.png)`

## Filename template behavior

Examples:

- `{folderName}-{fileName}-{index}` -> `Projects-My Note-0.png`
- `{fileName}-{index}` -> `My Note-0.png`
- `{folderName}-{fileName}` -> `Projects-My Note.png` (index disabled)

Indexing rules:

- If `{index}` is missing, indexing is disabled.
- If template includes both `{folderName}` and `{fileName}`, indexing is scoped per note.
- In all other indexed templates, indexing is scoped per target folder.

## Installation

 `git clone https://github.com/Farckron/image-autorename-obsidian-plugin` 
 inside of **.obsidian/plugins**

OR 

1. Download zip archive
2. Unzip into **.obsidian/plugins**

## Usage examples

- Paste screenshot into note in `Projects/`.
- With template `{folderName}-{fileName}-{index}`, resulting names can be:
  - `Projects-Meeting Notes-0.png`
  - `Projects-Meeting Notes-1.png`
- If template is `{folderName}-{fileName}` and file exists:
  - `Projects-Meeting Notes.png`
  - `Projects-Meeting Notes 1.png`

## Limitations

- Handles image paste/drop into editor; does not bulk-rename existing attachments.
- Uses MIME type mapping for extension selection; uncommon image MIME types fall back to `.png`.
- Cross-client behavior can vary slightly depending on how the source application provides clipboard/drop data.

## Troubleshooting

- Plugin does not appear:
  - check `manifest.json` and folder name under `.obsidian/plugins/`
  - reload community plugins
- Paste does nothing:
  - ensure active editor is a Markdown note
  - ensure clipboard content is an image
- Files are saved to wrong folder:
  - verify `Save location` and `Custom folder path` in settings
- Unexpected filenames:
  - check your template and whether `{index}` is included

## License

MIT. See `LICENSE`.
