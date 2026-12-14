const { Plugin, Notice, Platform, PluginSettingTab, Setting, TFile, Menu, Modal, normalizePath } = require("obsidian");
const core = require("./core");
const { toDocx } = require("./render-docx");
const { toPdf } = require("./render-pdf");
const pdfMake = require("pdfmake/build/pdfmake.js");
const { CiteSuggest, ReferencesView, VIEW_TYPE, buildIndex } = require("./refs");
const { CiteRenderer, postProcessor, livePreview } = require("./inline");

const DEFAULTS = {
  csl: "chicago-author-date",
  lang: "en-GB",
  pandocDir: ".pandoc",
  libraryFile: "zotero-library-1.json",
  exportFolder: "Exports",
  mobileShare: true,
  macUsePandoc: true,
  pandocPath: "/opt/homebrew/bin/pandoc",
  macOutputDir: "~/Downloads",
  refreshFromZotero: true,
  zoteroPort: "23119",
  openAfterExport: true,
  refsOnMac: true,
  renderInline: true,
};

module.exports = class AcademicWriting extends Plugin {
  async onload() {
    this.settings = Object.assign({}, DEFAULTS, await this.loadData());
    this.libCache = null;

    this.addCommand({ id: "export-docx", name: "Export current note to Word (.docx)", checkCallback: (c) => this.cmd(c, "docx") });
    this.addCommand({ id: "export-pdf", name: "Export current note to PDF", checkCallback: (c) => this.cmd(c, "pdf") });
    if (Platform.isDesktopApp) {
      this.addCommand({ id: "refresh-zotero", name: "Refresh Zotero library now", callback: () => this.refreshLibrary(true) });
    }

    this.addRibbonIcon("file-output", "Export manuscript", (evt) => {
      const file = this.app.workspace.getActiveFile();
      if (!file || file.extension !== "md") { new Notice("Open a note first."); return; }
      const menu = new Menu();
      menu.addItem((i) => i.setTitle("Export to Word (.docx)").setIcon("file-text").onClick(() => this.exportFile(file, "docx")));
      menu.addItem((i) => i.setTitle("Export to PDF").setIcon("file-type").onClick(() => this.exportFile(file, "pdf")));
      menu.showAtMouseEvent(evt);
    });

    this.registerEvent(this.app.workspace.on("file-menu", (menu, file) => {
      if (!(file instanceof TFile) || file.extension !== "md") return;
      menu.addItem((i) => i.setTitle("Export to Word (.docx)").setIcon("file-text").onClick(() => this.exportFile(file, "docx")));
      menu.addItem((i) => i.setTitle("Export to PDF").setIcon("file-type").onClick(() => this.exportFile(file, "pdf")));
    }));

    // citekey autocomplete + References sidebar (iPad; optional on Mac)
    this.registerView(VIEW_TYPE, (leaf) => new ReferencesView(leaf, this));
    this.registerEditorSuggest(new CiteSuggest(this));
    this.addCommand({ id: "show-references", name: "Show references sidebar", callback: () => this.showReferences() });
    if (this.refsActive()) this.addRibbonIcon("library", "Show references", () => this.showReferences());

    // formatted citations in reading view and live preview
    this.renderer = new CiteRenderer(this);
    if (this.settings.renderInline && this.refsActive()) {
      this.registerMarkdownPostProcessor(postProcessor(this.renderer));
      this.registerEditorExtension(livePreview(this.renderer));
    }

    // keep the shared library copy fresh (Mac), and reload it when it changes (both)
    this.app.workspace.onLayoutReady(async () => {
      await this.renderer.load();
      if (Platform.isDesktopApp && this.settings.refreshFromZotero) window.setTimeout(() => this.refreshLibrary(false), 5000);
    });
    if (Platform.isDesktopApp) {
      this.lastRefresh = 0;
      this.registerDomEvent(window, "focus", () => {
        if (this.settings.refreshFromZotero && Date.now() - this.lastRefresh > 20000) this.refreshLibrary(false);
      });
      this.registerInterval(window.setInterval(() => { if (this.settings.refreshFromZotero) this.refreshLibrary(false); }, 5 * 60 * 1000));
    }
    this.registerEvent(this.app.vault.on("modify", (f) => {
      if (f.path === this.p(this.settings.libraryFile)) this.libraryChanged();
    }));

    this.addSettingTab(new SettingsTab(this.app, this));
  }

  libraryChanged() {
    this.libCache = null; this.index = null; this.refsCache = null;
    if (this.renderer) this.renderer.load();
    for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE)) leaf.view.refresh && leaf.view.refresh();
  }

  refsActive() { return !Platform.isDesktopApp || this.settings.refsOnMac; }

  async showReferences() {
    let leaf = this.app.workspace.getLeavesOfType(VIEW_TYPE)[0];
    if (!leaf) {
      leaf = this.app.workspace.getRightLeaf(false);
      await leaf.setViewState({ type: VIEW_TYPE, active: true });
    }
    this.app.workspace.revealLeaf(leaf);
  }

  async getIndex() {
    const lib = await this.getLibrary();
    if (!this.index || this.index.mtime !== lib.mtime) this.index = { mtime: lib.mtime, list: buildIndex(lib.map) };
    return this.index.list;
  }

  async referencesFor(markdown) {
    const { meta, body } = core.splitFrontmatter(markdown);
    const style = await this.styleFor(meta);
    const locale = await this.localeFor(meta.lang || this.settings.lang);
    const lib = await this.getLibrary();
    const { clusters } = core.extractCitations(core.cleanObsidian(body, null), (k) => lib.map.has(k));
    const sig = [style.name, locale.lang, lib.mtime, ...clusters.flatMap((c) => c.items.map((i) => i.key)).sort()].join("|");
    if (this.refsCache && this.refsCache.sig === sig) return this.refsCache.data;
    const res = core.renderCitations(clusters, lib.map, style.xml, locale.xml, locale.lang, null);
    const bib = res.bibliography;
    const entries = bib ? bib.entries.map((html, i) => {
      const key = bib.ids[i];
      const item = key && lib.map.get(key);
      const url = item ? (item.DOI ? "https://doi.org/" + item.DOI.replace(/^https?:\/\/(dx\.)?doi\.org\//, "") : item.URL) : null;
      return { runs: core.htmlToRuns(html), key, url };
    }) : [];
    const data = { entries, missing: res.missing, count: entries.length, style: style.name };
    this.refsCache = { sig, data };
    return data;
  }

  cmd(checking, fmt) {
    const file = this.app.workspace.getActiveFile();
    if (!file || file.extension !== "md") return false;
    if (!checking) this.exportFile(file, fmt);
    return true;
  }

  // ------------------------------------------------------------ resources

  p(name) { return normalizePath(`${this.settings.pandocDir}/${name}`); }

  async readText(path) {
    const a = this.app.vault.adapter;
    if (!(await a.exists(path))) return null;
    return a.read(path);
  }

  async getLibrary() {
    const path = this.p(this.settings.libraryFile);
    const a = this.app.vault.adapter;
    const st = await a.stat(path);
    if (!st) return { map: new Map(), mtime: 0 };
    if (this.libCache && this.libCache.mtime === st.mtime) return this.libCache;
    const map = core.makeLibrary(await a.read(path));
    this.libCache = { map, mtime: st.mtime };
    return this.libCache;
  }

  async refreshLibrary(manual) {
    if (!Platform.isDesktopApp || !this.settings.refreshFromZotero && !manual) return false;
    const http = require("http");
    const url = `http://127.0.0.1:${this.settings.zoteroPort}/better-bibtex/export/library?/1/${encodeURIComponent("My Library")}.json`;
    try {
      const text = await new Promise((resolve, reject) => {
        const req = http.get(url, (res) => {
          let t = ""; res.setEncoding("utf8");
          res.on("data", (c) => (t += c));
          res.on("end", () => (res.statusCode === 200 ? resolve(t) : reject(new Error("HTTP " + res.statusCode))));
        });
        req.on("error", reject);
        req.setTimeout(20000, () => req.destroy(new Error("timeout")));
      });
      this.lastRefresh = Date.now();
      const list = JSON.parse(text);
      if (!Array.isArray(list) || !list.length) throw new Error("empty export");
      const path = this.p(this.settings.libraryFile);
      const current = (await this.app.vault.adapter.exists(path)) ? await this.app.vault.adapter.read(path) : null;
      if (current !== text) {
        await this.app.vault.adapter.write(path, text);
        this.libraryChanged();
      }
      if (manual) new Notice(`Zotero library refreshed (${list.length} items).`);
      return true;
    } catch (e) {
      if (manual) new Notice(`Couldn't reach Zotero/Better BibTeX: ${e.message}`);
      return false;
    }
  }

  async styleFor(meta) {
    let name = (meta.csl || this.settings.csl).replace(/\.csl$/, "");
    name = name.split("/").pop();
    const xml = await this.readText(this.p(name + ".csl"));
    if (!xml) throw new Error(`No citation style "${name}.csl" in ${this.settings.pandocDir}/`);
    return { name, xml, path: this.p(name + ".csl") };
  }

  async localeFor(lang) {
    for (const l of [lang, "en-GB", "en-US"]) {
      const xml = await this.readText(this.p(`locales-${l}.xml`));
      if (xml) return { lang: l, xml };
    }
    throw new Error(`No locale file (locales-${lang}.xml) in ${this.settings.pandocDir}/`);
  }

  // Load embedded notes up front so the cleanup step can stay synchronous.
  async embedResolver(file, forPandoc) {
    const cache = new Map();
    const mc = this.app.metadataCache;
    const walk = async (text, sourcePath, depth) => {
      const re = /!\[\[([^\]|#^]+)(#[^\]|]*)?(\|[^\]]*)?\]\]/g;
      let m;
      while ((m = re.exec(text))) {
        const link = m[1].trim();
        const key = sourcePath + "::" + link;
        if (cache.has(key)) continue;
        const dest = mc.getFirstLinkpathDest(link, sourcePath);
        if (!dest) { cache.set(key, null); continue; }
        if (dest.extension === "md") {
          const t = depth < 3 ? await this.app.vault.cachedRead(dest) : "";
          cache.set(key, { kind: "note", text: t, path: dest.path });
          await walk(t, dest.path, depth + 1);
        } else if (/^(png|jpe?g|gif|webp|svg)$/i.test(dest.extension)) {
          const path = forPandoc ? this.app.vault.adapter.getFullPath(dest.path) : dest.path;
          cache.set(key, { kind: "image", path });
        } else cache.set(key, null);
      }
    };
    await walk(await this.app.vault.cachedRead(file), file.path, 0);
    // the cleanup does not pass the source path; embeds are unique enough by link text
    const byLink = new Map();
    for (const [k, v] of cache) { const link = k.split("::").pop(); if (!byLink.has(link)) byLink.set(link, v); }
    return (link) => byLink.get(link) || null;
  }

  imageLoader(file) {
    return async (src) => {
      try {
        const clean = decodeURI(src.replace(/^<|>$/g, ""));
        if (/^https?:/.test(clean)) return null;
        let dest = this.app.vault.getAbstractFileByPath(clean);
        if (!(dest instanceof TFile)) dest = this.app.metadataCache.getFirstLinkpathDest(clean, file.path);
        if (!(dest instanceof TFile)) return null;
        return new Uint8Array(await this.app.vault.readBinary(dest));
      } catch (e) { return null; }
    };
  }

  // -------------------------------------------------------------- export

  async exportFile(file, fmt) {
    const notice = new Notice(`Exporting ${file.basename}…`, 0);
    try {
      if (Platform.isDesktopApp && this.settings.refreshFromZotero) await this.refreshLibrary(false);
      const markdown = await this.app.vault.cachedRead(file);
      const { meta } = core.splitFrontmatter(markdown);
      const style = await this.styleFor(meta);
      const locale = await this.localeFor(meta.lang || this.settings.lang);
      const lib = await this.getLibrary();

      let out, missing;
      if (Platform.isDesktopApp && this.settings.macUsePandoc && (await this.pandocAvailable())) {
        ({ out, missing } = await this.exportWithPandoc(file, fmt, markdown, style, locale, lib));
      } else {
        ({ out, missing } = await this.exportBuiltin(file, fmt, markdown, style, locale, lib));
      }

      notice.hide();
      if (missing.length) {
        new Notice(`Exported, but ${missing.length} citekey${missing.length > 1 ? "s are" : " is"} not in your Zotero library:\n${missing.join("\n")}`, 0);
      } else {
        if (!out.share) new Notice(`Exported to ${out.label}`, 6000);
      }
      if (out.share || this.settings.openAfterExport) await this.openResult(out, fmt);
    } catch (e) {
      notice.hide();
      console.error("Academic Writing", e);
      new Notice(`Export failed: ${e.message}`, 0);
    }
  }

  async exportBuiltin(file, fmt, markdown, style, locale, lib) {
    const resolve = await this.embedResolver(file, false);
    const model = core.prepare({ markdown, resolve, library: lib.map, styleXml: style.xml, localeXml: locale.xml, lang: locale.lang });
    const getImage = this.imageLoader(file);
    let bytes;
    if (fmt === "docx") bytes = await toDocx(model, getImage);
    else bytes = await toPdf(model, getImage, pdfMake, await this.loadFonts());
    const out = await this.writeOutput(file, fmt, bytes);
    return { out, missing: model.missing };
  }

  async loadFonts() {
    const a = this.app.vault.adapter;
    const dir = this.manifest.dir;
    const read = async (n) => new Uint8Array(await a.readBinary(normalizePath(`${dir}/fonts/${n}`)));
    return {
      regular: await read("LiberationSerif-Regular.ttf"), bold: await read("LiberationSerif-Bold.ttf"),
      italic: await read("LiberationSerif-Italic.ttf"), bolditalic: await read("LiberationSerif-BoldItalic.ttf"),
      mono: await read("LiberationMono-Regular.ttf"),
    };
  }

  async writeOutput(file, fmt, bytes) {
    const name = `${file.basename}.${fmt}`;
    if (Platform.isDesktopApp && this.settings.macOutputDir) {
      const fs = require("fs"), path = require("path"), os = require("os");
      const dir = this.settings.macOutputDir.replace(/^~(?=\/|$)/, os.homedir());
      fs.mkdirSync(dir, { recursive: true });
      const full = path.join(dir, name);
      fs.writeFileSync(full, Buffer.from(bytes));
      return { abs: full, label: full.replace(os.homedir(), "~") };
    }
    if (this.settings.mobileShare && canShareFiles()) {
      return { share: new File([bytes], name, { type: MIME[fmt] }), label: name };
    }
    const folder = normalizePath(this.settings.exportFolder || "Exports");
    if (!(await this.app.vault.adapter.exists(folder))) await this.app.vault.createFolder(folder);
    const vpath = normalizePath(`${folder}/${name}`);
    const ab = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
    const existing = this.app.vault.getAbstractFileByPath(vpath);
    if (existing instanceof TFile) await this.app.vault.modifyBinary(existing, ab);
    else await this.app.vault.createBinary(vpath, ab);
    return { vault: vpath, label: vpath };
  }

  async openResult(out, fmt) {
    if (out.share) { new ShareModal(this.app, out.share).open(); return; }
    if (out.abs) {
      try { require("electron").shell.openPath(out.abs); } catch (e) { /* ignore */ }
      return;
    }
    if (fmt === "pdf") {
      const f = this.app.vault.getAbstractFileByPath(out.vault);
      if (f instanceof TFile) await this.app.workspace.getLeaf("tab").openFile(f);
    } else {
      new Notice(`Open it from Files › iCloud Drive › Obsidian › ${this.app.vault.getName()} › ${out.vault}`, 10000);
    }
  }

  // ---------------------------------------------------------- Mac: pandoc

  async pandocAvailable() {
    try { return require("fs").existsSync(this.settings.pandocPath); } catch (e) { return false; }
  }

  findPdfEngine() {
    const fs = require("fs");
    const cands = [
      ["/Library/TeX/texbin/xelatex", "latex"], ["/opt/homebrew/bin/xelatex", "latex"], ["/usr/local/bin/xelatex", "latex"],
      ["/Library/TeX/texbin/lualatex", "latex"],
      ["/opt/homebrew/bin/typst", "typst"], ["/usr/local/bin/typst", "typst"],
    ];
    for (const [p, kind] of cands) if (fs.existsSync(p)) return { path: p, kind };
    return null;
  }

  async exportWithPandoc(file, fmt, markdown, style, locale, lib) {
    let engine = null;
    if (fmt === "pdf") {
      engine = this.findPdfEngine();
      if (!engine) {
        new Notice("No LaTeX or Typst found for pandoc, using the built-in PDF export instead.", 6000);
        return this.exportBuiltin(file, fmt, markdown, style, locale, lib);
      }
    }
    const fs = require("fs"), path = require("path"), os = require("os");
    const { execFile } = require("child_process");
    const adapter = this.app.vault.adapter;

    const resolve = await this.embedResolver(file, true);
    const text = core.prepareForPandoc(markdown, resolve);

    // which citekeys are used, and which are missing
    const { clusters } = core.extractCitations(core.splitFrontmatter(text).body, (k) => lib.map.has(k));
    const keys = [...new Set(clusters.flatMap((c) => c.items.map((i) => i.key)))];
    const missing = keys.filter((k) => !lib.map.has(k));
    const entries = keys.filter((k) => lib.map.has(k)).map((k) => lib.map.get(k));

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "mexp-"));
    const src = path.join(tmp, "source.md");
    const bib = path.join(tmp, "refs.json");
    fs.writeFileSync(src, text);
    fs.writeFileSync(bib, JSON.stringify(entries));

    const tmpOut = path.join(tmp, `out.${fmt}`);
    const args = [src, "-f", "markdown", "--citeproc", "--bibliography", bib,
      "--csl", adapter.getFullPath(style.path), "-M", `lang=${locale.lang}`, "-o", tmpOut];
    if (!/^reference-section-title:/m.test(text)) args.push("-M", "reference-section-title=References");
    if (fmt === "docx") args.push("--reference-doc", adapter.getFullPath(normalizePath(`${this.manifest.dir}/reference.docx`)));
    if (fmt === "pdf") {
      args.push("--pdf-engine", engine.path);
      if (engine.kind === "latex") {
        args.push("-V", "mainfont=Times New Roman", "-V", "fontsize=12pt", "-V", "papersize=a4",
          "-V", "geometry:margin=2.54cm", "-V", "linestretch=1.5", "-V", "colorlinks=true");
      } else {
        args.push("-V", "mainfont=Times New Roman", "-V", "fontsize=12pt", "-V", "papersize=a4");
      }
    }

    const env = Object.assign({}, process.env, { PATH: `/Library/TeX/texbin:/opt/homebrew/bin:/usr/local/bin:${process.env.PATH || ""}` });
    const cwd = path.dirname(adapter.getFullPath(file.path));
    await new Promise((res, rej) => execFile(this.settings.pandocPath, args, { cwd, env, maxBuffer: 1 << 24, timeout: 180000 },
      (err, stdout, stderr) => (err ? rej(new Error((stderr || err.message).split("\n").slice(0, 4).join(" "))) : res())));

    const bytes = new Uint8Array(fs.readFileSync(tmpOut));
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) { /* ignore */ }
    const out = await this.writeOutput(file, fmt, bytes);
    return { out, missing };
  }

  async saveSettings() { await this.saveData(this.settings); }
};

const MIME = {
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  pdf: "application/pdf",
};

function canShareFiles() {
  try {
    return typeof navigator !== "undefined" && !!navigator.share && !!navigator.canShare &&
      navigator.canShare({ files: [new File(["x"], "t.pdf", { type: "application/pdf" })] });
  } catch (e) { return false; }
}

// iOS only lets the share sheet open from a tap, so the export ends with a button.
class ShareModal extends Modal {
  constructor(app, file) { super(app); this.file = file; }
  onOpen() {
    const { contentEl } = this;
    contentEl.createEl("h3", { text: "Export ready" });
    contentEl.createEl("p", { text: `${this.file.name} — choose “Save to Files” to put it anywhere, or send it to Word, Mail, AirDrop…` });
    const row = contentEl.createDiv({ cls: "modal-button-container" });
    const btn = row.createEl("button", { text: "Share or save…", cls: "mod-cta" });
    btn.onclick = async () => {
      try { await navigator.share({ files: [this.file] }); this.close(); }
      catch (e) { if (e && e.name !== "AbortError") new Notice(`Sharing failed: ${e.message}`); }
    };
    row.createEl("button", { text: "Cancel" }).onclick = () => this.close();
  }
  onClose() { this.contentEl.empty(); }
}

class SettingsTab extends PluginSettingTab {
  constructor(app, plugin) { super(app, plugin); this.plugin = plugin; }
  display() {
    const { containerEl } = this;
    const s = this.plugin.settings;
    const save = () => this.plugin.saveSettings();
    containerEl.empty();

    const text = (name, desc, key, ph) => new Setting(containerEl).setName(name).setDesc(desc)
      .addText((t) => t.setPlaceholder(ph || "").setValue(s[key]).onChange(async (v) => { s[key] = v.trim(); await save(); }));
    const toggle = (name, desc, key) => new Setting(containerEl).setName(name).setDesc(desc)
      .addToggle((t) => t.setValue(s[key]).onChange(async (v) => { s[key] = v; await save(); }));

    text("Citation style", "File name in the styles folder, without .csl. A note can override it with `csl:` in its frontmatter.", "csl", "chicago-author-date");
    text("Language", "Locale for citations, e.g. en-GB. Needs a matching locales-xx-XX.xml.", "lang", "en-GB");
    text("Styles and library folder", "Vault folder with the .csl files, locales and the Zotero library JSON.", "pandocDir", ".pandoc");
    text("Zotero library file", "CSL-JSON export of your library inside that folder.", "libraryFile", "zotero-library-1.json");
    toggle("Share sheet on iPad", "Hand the file to the iOS share sheet (Save to Files, Word, Mail, AirDrop) instead of saving it in the vault.", "mobileShare");
    text("Export folder (iPad)", "Vault folder used when the share sheet is off or unavailable.", "exportFolder", "Exports");
    toggle("Open after export", "Open the file once it's written.", "openAfterExport");
    toggle("Formatted citations", "Show [@key] as (Author Year) in reading view and live preview. Needs a restart of the plugin.", "renderInline");

    containerEl.createEl("h3", { text: "Mac only" });
    toggle("Citation tools on Mac", "Autocomplete, References sidebar and formatted citations on the Mac too. Turn off if you use Pandoc Reference List there.", "refsOnMac");
    toggle("Use pandoc", "Use pandoc for higher-quality output when it's installed. Off: same engine as iPad.", "macUsePandoc");
    text("Pandoc path", "", "pandocPath", "/opt/homebrew/bin/pandoc");
    text("Output folder", "Where exports go on the Mac. Leave empty to save in the vault export folder instead.", "macOutputDir", "~/Downloads");
    toggle("Refresh library from Zotero", "Pull a fresh copy of the library from Better BibTeX before each export (Zotero must be running). This also keeps the iPad copy up to date.", "refreshFromZotero");
  }
}
