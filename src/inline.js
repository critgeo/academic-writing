// Show [@key] citations as formatted text in reading view and live preview, with the full
// reference on hover (Mac) or tap (iPad).
const { Notice, editorLivePreviewField, editorInfoField } = require("obsidian");
const { ViewPlugin, Decoration, WidgetType } = require("@codemirror/view");
const { RangeSetBuilder } = require("@codemirror/state");
const { syntaxTree } = require("@codemirror/language");
const CSL = require("citeproc");
const core = require("./core");

const KEY = "[A-Za-z0-9_][A-Za-z0-9_:.#$%&+?<>~/-]*[A-Za-z0-9_]|[A-Za-z0-9_]";
const BRACKET = /(?<![!\]\\])\[([^\[\]\n]*?@[^\[\]\n]*?)\](?![(:\[])/g;
const NARRATIVE = new RegExp(`(^|[\\s(—–"“'‘])@(${KEY})`, "g");

function plain(html) {
  return core.htmlToRuns(html).map((r) => r.text).join("").replace(/\s+/g, " ").trim();
}

class CiteRenderer {
  constructor(plugin) {
    this.plugin = plugin;
    this.version = 0;
    this.engines = new Map(); // style -> {cite, bib}
    this.cache = new Map();
    this.tips = new Map();
    this.lib = null;
  }

  async load() {
    try {
      const lib = await this.plugin.getLibrary();
      const locale = await this.plugin.localeFor(this.plugin.settings.lang);
      this.lib = lib.map;
      this.locale = locale;
      this.engines.clear(); this.cache.clear(); this.tips.clear();
      await this.ensureStyle(this.plugin.settings.csl);
      this.version++;
      this.plugin.app.workspace.updateOptions();
    } catch (e) { console.warn("Academic Writing: citations not ready", e); }
  }

  async ensureStyle(name) {
    name = (name || this.plugin.settings.csl).replace(/\.csl$/, "").split("/").pop();
    if (this.engines.has(name)) return name;
    const style = await this.plugin.styleFor({ csl: name });
    const sys = { retrieveLocale: () => this.locale.xml, retrieveItem: (id) => this.lib.get(id) };
    this.engines.set(name, {
      cite: new CSL.Engine(sys, style.xml, this.locale.lang, true),
      bib: new CSL.Engine(sys, style.xml, this.locale.lang, true),
    });
    return name;
  }

  styleForPath(path) {
    const f = path && this.plugin.app.vault.getAbstractFileByPath(path);
    const fm = f && this.plugin.app.metadataCache.getFileCache(f)?.frontmatter;
    const name = ((fm && fm.csl) || this.plugin.settings.csl).replace(/\.csl$/, "").split("/").pop();
    if (this.engines.has(name)) return name;
    if (this.lib) this.ensureStyle(name).then(() => { this.version++; this.plugin.app.workspace.updateOptions(); }).catch(() => {});
    return this.engines.has(this.plugin.settings.csl) ? this.plugin.settings.csl : null;
  }

  tooltip(style, key) {
    const ck = style + "|" + key;
    if (this.tips.has(ck)) return this.tips.get(ck);
    let t = "";
    try {
      const bib = this.engines.get(style).bib;
      bib.updateItems([key]);
      const out = bib.makeBibliography();
      t = out ? plain(out[1][0]) : "";
    } catch (e) { t = ""; }
    this.tips.set(ck, t);
    return t;
  }

  // -> {text, tip, missing} or null
  render(style, items, narrative) {
    if (!this.lib || !style) return null;
    const ck = style + "|" + (narrative ? "n|" : "") + JSON.stringify(items);
    if (this.cache.has(ck)) return this.cache.get(ck);
    const known = items.filter((i) => this.lib.has(i.key));
    const missing = items.filter((i) => !this.lib.has(i.key)).map((i) => i.key);
    let text = "";
    try {
      const eng = this.engines.get(style).cite;
      const mk = (it, extra) => Object.assign({ id: it.key },
        it.locator ? { locator: it.locator, label: it.label } : {},
        it.prefix ? { prefix: it.prefix } : {}, it.suffix ? { suffix: it.suffix } : {},
        it.suppress ? { "suppress-author": true } : {}, extra || {});
      if (known.length) {
        if (narrative) {
          text = plain(eng.makeCitationCluster([mk(known[0], { "author-only": true })])) + " " +
            plain(eng.makeCitationCluster([mk(known[0], { "suppress-author": true })]));
        } else text = plain(eng.makeCitationCluster(known.map((i) => mk(i))));
      }
    } catch (e) { text = ""; }
    if (missing.length) text += (text ? " " : "") + missing.map((k) => `@${k}?`).join("; ");
    const tip = known.map((i) => this.tooltip(style, i.key)).filter(Boolean).join("\n\n");
    const res = { text: text.trim(), tip, missing: missing.length > 0 };
    this.cache.set(ck, res);
    return res;
  }

  // find citations in a string: [{from, to, items, narrative}]
  find(text) {
    const out = [];
    let m;
    BRACKET.lastIndex = 0;
    while ((m = BRACKET.exec(text))) {
      if (m[1].startsWith("^")) continue;
      const items = core.parseClusterText(m[1]);
      if (items) out.push({ from: m.index, to: m.index + m[0].length, items });
    }
    if (this.lib) {
      NARRATIVE.lastIndex = 0;
      while ((m = NARRATIVE.exec(text))) {
        const from = m.index + m[1].length;
        if (!this.lib.has(m[2])) continue;
        if (out.some((r) => from >= r.from && from < r.to)) continue;
        out.push({ from, to: from + 1 + m[2].length, items: [{ key: m[2] }], narrative: true });
      }
    }
    return out.sort((a, b) => a.from - b.from);
  }
}

function makeSpan(doc, r) {
  const span = doc.createElement("span");
  span.className = "aw-cite" + (r.missing ? " aw-cite-missing" : "");
  span.textContent = r.text;
  if (r.tip) span.setAttribute("aria-label", r.tip);
  span.setAttribute("data-tooltip-position", "top");
  span.addEventListener("click", (e) => {
    if (r.tip && !e.defaultPrevented) { new Notice(r.tip, 10000); }
  });
  return span;
}

// Reading view
function postProcessor(renderer) {
  return (el, ctx) => {
    const style = renderer.styleForPath(ctx.sourcePath);
    if (!style) return;
    const walker = el.ownerDocument.createTreeWalker(el, NodeFilter.SHOW_TEXT, {
      acceptNode: (n) => (n.parentElement && n.parentElement.closest("code, pre, .aw-cite") ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
    });
    const nodes = [];
    while (walker.nextNode()) if (walker.currentNode.nodeValue.includes("@")) nodes.push(walker.currentNode);
    for (const node of nodes) {
      const text = node.nodeValue;
      const hits = renderer.find(text);
      if (!hits.length) continue;
      const frag = el.ownerDocument.createDocumentFragment();
      let last = 0;
      for (const h of hits) {
        const r = renderer.render(style, h.items, h.narrative);
        if (!r || !r.text) continue;
        frag.appendChild(el.ownerDocument.createTextNode(text.slice(last, h.from)));
        frag.appendChild(makeSpan(el.ownerDocument, r));
        last = h.to;
      }
      if (last === 0) continue;
      frag.appendChild(el.ownerDocument.createTextNode(text.slice(last)));
      node.parentNode.replaceChild(frag, node);
    }
  };
}

class CiteWidget extends WidgetType {
  constructor(r) { super(); this.r = r; }
  eq(o) { return o.r.text === this.r.text && o.r.tip === this.r.tip; }
  toDOM(view) { return makeSpan(view.dom.ownerDocument, this.r); }
  ignoreEvent() { return false; }
}

// Live preview: show formatted citations except where the cursor is.
function livePreview(renderer) {
  return ViewPlugin.fromClass(class {
    constructor(view) { this.version = renderer.version; this.decorations = this.build(view); }
    update(u) {
      if (u.docChanged || u.viewportChanged || u.selectionSet || this.version !== renderer.version ||
          u.startState.field(editorLivePreviewField, false) !== u.state.field(editorLivePreviewField, false)) {
        this.version = renderer.version;
        this.decorations = this.build(u.view);
      }
    }
    build(view) {
      const b = new RangeSetBuilder();
      if (!view.state.field(editorLivePreviewField, false)) return b.finish();
      const info = view.state.field(editorInfoField, false);
      const style = renderer.styleForPath(info && info.file && info.file.path);
      if (!style) return b.finish();
      const sel = view.state.selection.ranges;
      const tree = syntaxTree(view.state);
      for (const { from, to } of view.visibleRanges) {
        const text = view.state.doc.sliceString(from, to);
        for (const h of renderer.find(text)) {
          const a = from + h.from, z = from + h.to;
          if (sel.some((r) => r.from <= z && r.to >= a)) continue;
          const node = tree.resolveInner(a + 1, 1);
          if (/code|math|comment|frontmatter|hmd-codeblock/i.test(node.name)) continue;
          const r = renderer.render(style, h.items, h.narrative);
          if (!r || !r.text) continue;
          b.add(a, z, Decoration.replace({ widget: new CiteWidget(r) }));
        }
      }
      return b.finish();
    }
  }, { decorations: (v) => v.decorations });
}

module.exports = { CiteRenderer, postProcessor, livePreview };
