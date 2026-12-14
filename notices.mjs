// Writes THIRD-PARTY-NOTICES.md: the licence of every npm package that
// esbuild bundles into main.js. Run after `npm install`: `npm run notices`.
import * as esbuild from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';

const result = await esbuild.build({
  entryPoints: ['src/main.js'], bundle: true, format: 'cjs', platform: 'browser',
  write: false, metafile: true, logLevel: 'silent',
  external: ['obsidian', '@codemirror/view', '@codemirror/state', '@codemirror/language', 'electron', 'fs', 'path', 'os', 'http', 'child_process'],
  define: { 'process.env.NODE_ENV': '"production"' },
});

// Package root for every bundled file under node_modules (handles nesting and scopes).
const roots = new Set();
for (const file of Object.keys(result.metafile.inputs)) {
  const m = file.match(/^(.*node_modules\/(?:@[^/]+\/)?[^/]+)\//);
  if (m) roots.add(m[1]);
}

// Some dependencies ship pre-built bundles with other libraries inside them.
// pdfmake's build has a source map listing them; docx's does not, so its
// inlined libraries are listed by hand (its runtime dependencies plus the
// browser stand-ins for Node built-ins found in its build).
const embedded = new Map(); // name -> host package
const pdfmakeMap = 'node_modules/pdfmake/build/pdfmake.js.map';
if (fs.existsSync(pdfmakeMap)) {
  for (const src of JSON.parse(fs.readFileSync(pdfmakeMap, 'utf8')).sources) {
    const m = src.match(/node_modules\/((?:@[^/]+\/)?[^/]+)/);
    if (m && m[1] !== 'pdfmake') embedded.set(m[1], 'pdfmake');
  }
}
for (const name of ['fflate', 'nanoid', 'xml-js', 'events', 'buffer']) embedded.set(name, 'docx');

// Where to look for an embedded package that npm did not install here:
// NOTICES_EXTRA may point at another node_modules folder holding it.
const searchDirs = ['node_modules', process.env.NOTICES_EXTRA].filter(Boolean);
for (const [name] of embedded) {
  const dir = searchDirs.map((d) => path.join(d, name)).find((d) => fs.existsSync(path.join(d, 'package.json')));
  if (dir) roots.add(dir);
}

const LICENCE_FILE = /^(licen[cs]e|copying|notice)(\.|-|$)/i;
// Where a package.json declares a different licence from its own LICENSE file.
const CORRECTIONS = {
  citeproc: 'CPAL-1.0 OR AGPL-3.0-or-later (per its LICENSE file; its package.json says AGPL-1.0)',
};
const packages = [...roots].map((root) => {
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  const files = fs.readdirSync(root).filter((f) => LICENCE_FILE.test(f)).sort();
  const texts = files.map((f) => fs.readFileSync(path.join(root, f), 'utf8').trim());
  const declared = typeof pkg.license === 'string' ? pkg.license : pkg.license?.type || 'see text';
  const host = embedded.get(pkg.name);
  return { name: pkg.name, version: pkg.version, licence: CORRECTIONS[pkg.name] || declared, texts,
           via: host && !root.startsWith(`node_modules/${host}`) ? host : '' };
}).sort((a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version));

const found = new Set(packages.map((p) => p.name));
const unresolved = [...embedded.keys()].filter((n) => !found.has(n));

const uniq = packages.filter((p, i) => i === 0 || p.name !== packages[i - 1].name || p.version !== packages[i - 1].version);

let out = '# Third-party notices\n\n';
out += 'The built `main.js` of Academic Writing includes the following packages.\n\n';
out += 'Packages marked "inside pdfmake" or "inside docx" are not bundled directly: they are already\n';
out += 'compiled into those libraries\' pre-built files. Their version is the one npm resolves today,\n';
out += 'which may differ slightly from the copy inside the pre-built file; the licence is the same.\n\n';
out += '| Package | Version | Licence | Included |\n|---|---|---|---|\n';
for (const p of uniq) out += `| ${p.name} | ${p.version} | ${p.licence} | ${p.via ? 'inside ' + p.via : 'directly'} |\n`;
if (unresolved.length) out += `\nAlso inside pre-built dependencies, licence text not collected: ${unresolved.join(', ')}.\n`;
out += '\nThe Liberation fonts in `fonts/` are covered by `fonts/LICENSE.txt` (SIL Open Font License 1.1).\n';
for (const p of uniq) {
  out += `\n---\n\n## ${p.name} ${p.version}\n\nLicence: ${p.licence}\n\n`;
  out += p.texts.length ? p.texts.map((t) => '```\n' + t + '\n```').join('\n\n') + '\n'
                        : '_No licence file in the package; licence as declared in its package.json._\n';
}
fs.writeFileSync('THIRD-PARTY-NOTICES.md', out);

const missing = uniq.filter((p) => !p.texts.length).map((p) => `${p.name}@${p.version}`);
console.log(`${uniq.length} bundled packages written to THIRD-PARTY-NOTICES.md`);
if (missing.length) console.log(`without a licence file: ${missing.join(', ')}`);
if (unresolved.length) console.log(`embedded but not found (set NOTICES_EXTRA): ${unresolved.join(' ')}`);
