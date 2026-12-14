# Academic Writing (Obsidian plugin)

Zotero citations, a References sidebar and Word/PDF export that work on both Mac and iPad.
Built with AI assistance (vibecoded) for personal use; looking for a maintainer.

## What it does
- `@` autocomplete for citekeys from a CSL-JSON export of a Zotero library (Better BibTeX)
- References sidebar for the open note, rendered with citeproc-js and any CSL style
- `[@key]` / `@key` shown as formatted citations in reading view and live preview
- Export to .docx and PDF: pandoc on desktop when installed, a built-in engine (docx, pdfmake) everywhere else
- iOS share sheet for exports on iPad; background library refresh from Better BibTeX on desktop

## Layout
- `src/core.js` – Obsidian markdown cleanup, pandoc-style citation parsing, citeproc rendering, markdown -> model
- `src/render-docx.js`, `src/render-pdf.js` – model -> .docx / PDF
- `src/refs.js` – autocomplete + References view
- `src/inline.js` – formatted citations (post-processor + CodeMirror 6 widget)
- `src/main.js` – plugin, settings, pandoc path, Zotero refresh
- `fonts/` – Liberation Serif/Mono (SIL OFL), used by the built-in PDF engine
- `reference.docx` – pandoc reference doc (made with `make-reference-docx.py`)

## Install
From the [latest release](https://github.com/critgeo/academic-writing/releases/latest), download `academic-writing-<version>.zip` and unzip it into your vault's `.obsidian/plugins/` folder, so that you get `.obsidian/plugins/academic-writing/`. Then enable **Academic Writing** under Settings → Community plugins.

Use the zip: the release's loose `main.js`, `manifest.json` and `styles.css` are there for plugin installers, but PDF and Word export also need the `fonts/` folder and `reference.docx`, which only the zip contains.

## Setup
The plugin assumes, as defaults:
- Zotero with the [Better BibTeX](https://retorque.re/zotero-better-bibtex/) add-on, serving on its standard port 23119, with the library named "My Library"
- the CSL-JSON library cache and CSL styles kept in a `.pandoc` folder in the vault
- pandoc, if installed, at the path set in the plugin settings (default `/opt/homebrew/bin/pandoc`)

On the iPad there is no Zotero connection: the plugin reads the library cache last written by the desktop.

## Build
Needs Node.js 18 or later.

    npm install
    npm run build         # -> dist/main.js (minified)
    npm run dev           # -> dist/main.js (readable, for debugging)
    npm run notices       # -> THIRD-PARTY-NOTICES.md (licences of bundled packages)

Copy `dist/main.js`, `manifest.json`, `styles.css`, `reference.docx` and `fonts/` into `.obsidian/plugins/academic-writing/`.

## Before publishing to the community directory
- Embed fonts and reference.docx in main.js (releases ship only main.js, manifest.json, styles.css)
- Remove setup assumptions: `.pandoc` folder, Zotero group "My Library", BBT port 23119
- Check the plugin name/id is free

## Licence
GNU Affero General Public License v3.0 or later. See [LICENSE](LICENSE).
The bundled build includes [citeproc-js](https://github.com/Juris-M/citeproc-js), which is available under CPAL 1.0 or AGPL 3.0.
The Liberation fonts in `fonts/` are under the SIL Open Font License 1.1 (see `fonts/LICENSE.txt`).
Licences of all bundled packages are in [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).
