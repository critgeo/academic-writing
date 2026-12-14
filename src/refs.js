// Citekey autocomplete and a References sidebar that work on iPad (no pandoc needed).
const { EditorSuggest, ItemView, Notice, MarkdownView, debounce, setIcon } = require("obsidian");
const { trimRuns } = require("./render-docx");

const VIEW_TYPE = "manuscript-references";

function names(item) {
  const list = item.author || item.editor || [];
  const fam = list.map((a) => a.family || a.literal || "").filter(Boolean);
  if (fam.length > 2) return fam[0] + " et al.";
  return fam.join(" & ");
}
function year(item) {
  const d = item.issued && item.issued["date-parts"];
  return d && d[0] && d[0][0] ? String(d[0][0]) : "n.d.";
}

function buildIndex(map) {
  const out = [];
  for (const [key, item] of map) {
    const who = names(item), yr = year(item), title = item.title || "";
    const allNames = (item.author || item.editor || []).map((a) => `${a.given || ""} ${a.family || a.literal || ""}`).join(" ");
    out.push({ key, who, yr, title, hay: `${key} ${allNames} ${yr} ${title}`.toLowerCase() });
  }
  return out;
}

class CiteSuggest extends EditorSuggest {
  constructor(plugin) { super(plugin.app); this.plugin = plugin; this.limit = 40; }

  onTrigger(cursor, editor) {
    if (!this.plugin.refsActive()) return null;
    const before = editor.getLine(cursor.line).slice(0, cursor.ch);
    const m = before.match(/(?:^|[\s\[;(-])@([^\s\[\];@,]*)$/);
    if (!m || m[1].length < 2) return null;
    return { start: { line: cursor.line, ch: cursor.ch - m[1].length - 1 }, end: cursor, query: m[1] };
  }

  async getSuggestions(ctx) {
    const index = await this.plugin.getIndex();
    const terms = ctx.query.toLowerCase().split(/\s+|(?=[A-Z])/).filter(Boolean);
    const q = ctx.query.toLowerCase();
    const hits = [];
    for (const e of index) {
      if (terms.every((t) => e.hay.includes(t))) {
        const score = e.key.toLowerCase().startsWith(q) ? 0 : e.who.toLowerCase().startsWith(q) ? 1 : 2;
        hits.push([score, e]);
        if (hits.length > 400) break;
      }
    }
    hits.sort((a, b) => a[0] - b[0] || b[1].yr.localeCompare(a[1].yr));
    return hits.slice(0, 40).map((h) => h[1]);
  }

  renderSuggestion(e, el) {
    el.addClass("mexp-suggest");
    el.createDiv({ cls: "mexp-suggest-title", text: e.title || e.key });
    el.createDiv({ cls: "mexp-suggest-meta", text: `${e.who || "—"} ${e.yr} · @${e.key}` });
  }

  selectSuggestion(e) {
    const { editor, start, end } = this.context;
    editor.replaceRange("@" + e.key, start, end);
    editor.setCursor({ line: start.line, ch: start.ch + e.key.length + 1 });
  }
}

class ReferencesView extends ItemView {
  constructor(leaf, plugin) {
    super(leaf);
    this.plugin = plugin;
    this.refresh = debounce(() => this.render(), 1200, true);
  }
  getViewType() { return VIEW_TYPE; }
  getDisplayText() { return "References"; }
  getIcon() { return "library"; }

  async onOpen() {
    this.containerEl.children[1].addClass("mexp-refs");
    this.registerEvent(this.app.workspace.on("active-leaf-change", () => this.refresh()));
    this.registerEvent(this.app.workspace.on("editor-change", () => this.refresh()));
    this.registerEvent(this.app.vault.on("modify", (f) => { if (f.path === this.file?.path) this.refresh(); }));
    await this.render();
  }

  async render() {
    const el = this.containerEl.children[1];
    const mdView = this.app.workspace.getActiveViewOfType(MarkdownView);
    if (mdView && mdView.file) this.file = mdView.file;
    if (!this.file) { el.empty(); el.createDiv({ cls: "mexp-refs-empty", text: "Open a note to see its references." }); return; }

    let data;
    try {
      const text = mdView && mdView.file === this.file ? mdView.editor.getValue() : await this.app.vault.cachedRead(this.file);
      data = await this.plugin.referencesFor(text);
    } catch (e) {
      el.empty(); el.createDiv({ cls: "mexp-refs-empty", text: `Couldn't build references: ${e.message}` }); return;
    }

    el.empty();
    const head = el.createDiv({ cls: "mexp-refs-head" });
    head.createSpan({ text: `${this.file.basename}` });
    head.createSpan({ cls: "mexp-refs-count", text: `${data.count} cited · ${data.style}` });

    if (data.missing.length) {
      const box = el.createDiv({ cls: "mexp-refs-missing" });
      box.createDiv({ text: `Not in Zotero (${data.missing.length}):` });
      for (const k of data.missing) box.createDiv({ cls: "mexp-refs-missing-key", text: "@" + k });
    }
    if (!data.entries.length) { el.createDiv({ cls: "mexp-refs-empty", text: "No citations in this note." }); return; }

    for (const ent of data.entries) {
      const row = el.createDiv({ cls: "mexp-refs-entry" });
      const body = row.createDiv({ cls: "mexp-refs-text" });
      for (const r of trimRuns(ent.runs)) {
        const span = body.createSpan({ text: r.text });
        if (r.i) span.style.fontStyle = "italic";
        if (r.b) span.style.fontWeight = "bold";
        if (r.sc) span.style.fontVariant = "small-caps";
      }
      const actions = row.createDiv({ cls: "mexp-refs-actions" });
      if (ent.key) {
        const copy = actions.createEl("button", { cls: "clickable-icon", attr: { "aria-label": `Copy [@${ent.key}]` } });
        setIcon(copy, "copy");
        copy.onclick = async () => {
          try { await navigator.clipboard.writeText(`[@${ent.key}]`); new Notice(`Copied [@${ent.key}]`); }
          catch (e) { new Notice(`@${ent.key}`); }
        };
      }
      if (ent.url) {
        const open = actions.createEl("a", { cls: "clickable-icon", href: ent.url, attr: { "aria-label": "Open link" } });
        setIcon(open, "external-link");
      }
    }
  }
}

module.exports = { CiteSuggest, ReferencesView, VIEW_TYPE, buildIndex };
