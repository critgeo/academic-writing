// Shared export core: Obsidian markdown -> document model -> DOCX / PDF.
// No Obsidian or Node APIs in here, so it runs the same on Mac and iPad.

const MarkdownIt = require("markdown-it");
const footnote = require("markdown-it-footnote");
const CSL = require("citeproc");

const CITE_OPEN = "";
const CITE_CLOSE = "";
const CITE_RE = /(\d+)/g;
const KEY = "[A-Za-z0-9_][A-Za-z0-9_:.#$%&+?<>~/-]*[A-Za-z0-9_]|[A-Za-z0-9_]";

// ---------------------------------------------------------------- frontmatter

function splitFrontmatter(md) {
  const m = md.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
  if (!m) return { meta: {}, body: md };
  const meta = {};
  for (const line of m[1].split(/\r?\n/)) {
    const kv = line.match(/^([A-Za-z][\w-]*):\s*(.*)$/);
    if (!kv) continue;
    let v = kv[2].trim();
    if (/^".*"$|^'.*'$/.test(v)) v = v.slice(1, -1);
    meta[kv[1].toLowerCase()] = v;
  }
  return { meta, body: md.slice(m[0].length) };
}

// ------------------------------------------------------- Obsidian cleanup

// resolve(link) -> {kind:'note', text} | {kind:'image', path} | null
function cleanObsidian(body, resolve, depth = 0) {
  let s = body;

  // %% comments %%
  s = s.replace(/%%[\s\S]*?%%/g, "");

  // LibreOffice-style footnotes left over from .docx conversions:
  //   text[10](#sdfootnote10sym)   ...   [10](#sdfootnote10anc) note text
  if (/\(#sdfootnote\d+sym\)/.test(s)) {
    s = s.replace(/^\s*\[(\d+)\]\(#sdfootnote\d+anc\)\s*/gm, "[^sd$1]: ");
    s = s.replace(/\[(\d+)\]\(#sdfootnote\d+sym\)/g, "[^sd$1]");
    s = s.replace(/<\/?p[^>]*>/g, "");
  }

  // embeds ![[...]]
  s = s.replace(/!\[\[([^\]|#^]+)(#[^\]|]*)?(\|[^\]]*)?\]\]/g, (all, target, sub) => {
    const r = resolve ? resolve(target.trim(), sub ? sub.slice(1) : null) : null;
    if (!r) return "";
    if (r.kind === "image") return `![](<${r.path}>)`;
    if (r.kind === "note" && depth < 3) {
      const inner = splitFrontmatter(r.text).body;
      return "\n" + cleanObsidian(inner, resolve, depth + 1) + "\n";
    }
    return "";
  });

  // wikilinks [[target|alias]] -> alias / target
  s = s.replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, "$2");
  s = s.replace(/\[\[([^\]#]*)(#[^\]]*)?\]\]/g, (a, t, h) => (t || (h || "").replace(/^#\^?/, "")).trim());

  // ==highlight== -> plain
  s = s.replace(/==([^=\n]+)==/g, "$1");

  // callouts: > [!note] Title  ->  > **Title**
  s = s.replace(/^(\s*>+\s*)\[!(\w+)\][+-]?\s*(.*)$/gm, (a, q, type, title) =>
    title ? `${q}**${title}**` : q.trimEnd());

  // block ids
  s = s.replace(/\s\^[A-Za-z0-9-]+$/gm, "");

  return s;
}

// ------------------------------------------------------------ citations

function parseLocator(suffix) {
  // ", p. 12, emphasis added" -> {label:'page', locator:'12', suffix:', emphasis added'}
  const labels = {
    p: "page", pp: "page", page: "page", pages: "page",
    chap: "chapter", ch: "chapter", chapter: "chapter",
    sec: "section", section: "section", para: "paragraph", "¶": "paragraph",
    fig: "figure", n: "note", nn: "note", vol: "volume", col: "column", l: "line",
  };
  let s = suffix.replace(/^\s*,?\s*/, "");
  let m = s.match(/^(pp?|pages?|chap|ch|chapter|sec|section|para|¶|fig|nn?|vol|col|l)\.?\s+([0-9ivxlcdmIVXLCDM][\w\-–—]*(?:\s*[,–-]\s*\d[\w\-–]*)*)(.*)$/);
  if (m) return { label: labels[m[1]], locator: m[2], suffix: m[3] };
  m = s.match(/^(\d[\d\-–]*(?:\s*,\s*\d[\d\-–]*)*)(.*)$/);
  if (m) return { label: "page", locator: m[1], suffix: m[2] };
  return { suffix: suffix.trim() ? " " + suffix.trim().replace(/^,\s*/, "") : "" };
}

function parseClusterText(inner) {
  const items = [];
  for (const part of inner.split(";")) {
    const m = part.match(new RegExp(`^([\\s\\S]*?)(-?)@(${KEY})([\\s\\S]*)$`));
    if (!m) return null;
    const loc = parseLocator(m[4]);
    const it = { key: m[3] };
    if (m[1].trim()) it.prefix = m[1].trim() + " ";
    if (m[2]) it.suppress = true;
    if (loc.locator) { it.locator = loc.locator; it.label = loc.label; }
    if (loc.suffix && loc.suffix.trim()) it.suffix = loc.suffix.trim().startsWith(",") ? loc.suffix.trim() : " " + loc.suffix.trim();
    items.push(it);
  }
  return items.length ? items : null;
}

// Replace citations in the markdown with placeholders, collecting clusters.
function extractCitations(md, isKnownKey) {
  const clusters = [];
  const add = (items, narrative) => {
    clusters.push({ items, narrative });
    return CITE_OPEN + (clusters.length - 1) + CITE_CLOSE;
  };

  // don't touch code
  const protectedParts = [];
  let s = md.replace(/```[\s\S]*?```|`[^`\n]+`/g, (m) => {
    protectedParts.push(m);
    return `${protectedParts.length - 1}`;
  });

  // [see @a, p. 3; @b]  (not a link, not a footnote ref)
  s = s.replace(/(?<![!\]\\])\[([^\[\]\n]*?@[^\[\]\n]*?)\](?![(:\[])/g, (all, inner) => {
    if (/^\^/.test(inner)) return all;
    const items = parseClusterText(inner);
    if (!items) return all;
    return add(items, false);
  });

  // narrative @key [p. 33]
  s = s.replace(new RegExp(`(^|[\\s(—–"“'‘])@(${KEY})(\\s*\\[([^\\[\\]\\n]+)\\])?`, "g"),
    (all, pre, key, locPart, loc) => {
      if (!isKnownKey(key)) return all;
      const it = { key };
      if (loc) {
        const l = parseLocator(loc);
        if (l.locator) { it.locator = l.locator; it.label = l.label; }
        if (l.suffix && l.suffix.trim()) it.suffix = " " + l.suffix.trim();
      }
      return pre + add([it], true);
    });

  s = s.replace(/(\d+)/g, (m, i) => protectedParts[+i]);
  return { text: s, clusters };
}

function makeLibrary(libraryJson) {
  const list = typeof libraryJson === "string" ? JSON.parse(libraryJson) : libraryJson;
  const byKey = new Map();
  for (const item of list) {
    const key = item["citation-key"] || item.citekey || item.id;
    if (!key) continue;
    const copy = Object.assign({}, item, { id: key });
    delete copy["citation-key"]; delete copy.citekey; delete copy.library;
    byKey.set(key, copy);
  }
  return byKey;
}

// Render every cluster plus the bibliography with citeproc-js.
function renderCitations(clusters, library, styleXml, localeXml, lang, noteOffsets) {
  const missing = new Set();
  const used = new Set();
  for (const c of clusters) for (const it of c.items) {
    if (library.has(it.key)) used.add(it.key); else missing.add(it.key);
  }
  const result = { strings: [], bibliography: null, missing: [...missing], isNote: false };
  if (!clusters.length) return result;

  const sys = {
    retrieveLocale: () => localeXml,
    retrieveItem: (id) => library.get(id),
  };
  const engine = new CSL.Engine(sys, styleXml, lang || "en-GB", true);
  result.isNote = engine.cslXml && engine.opt.xclass === "note";
  engine.updateItems([...used]);

  // build citation list; a narrative cite becomes "Author (Year)"
  const cits = [];
  const mkItem = (it, extra) => Object.assign({ id: it.key },
    it.locator ? { locator: it.locator, label: it.label } : {},
    it.prefix ? { prefix: it.prefix } : {},
    it.suffix ? { suffix: it.suffix } : {},
    it.suppress ? { "suppress-author": true } : {}, extra || {});
  clusters.forEach((c, i) => {
    const items = c.items.filter((it) => library.has(it.key));
    if (!items.length) return;
    const noteIndex = result.isNote ? (noteOffsets ? noteOffsets[i] : i + 1) : 0;
    if (c.narrative && !result.isNote) {
      cits.push({ ci: i, part: "author", c: { citationID: `c${i}a`, citationItems: [mkItem(items[0], { "author-only": true })], properties: { noteIndex } } });
      cits.push({ ci: i, part: "year", c: { citationID: `c${i}y`, citationItems: [mkItem(items[0], { "suppress-author": true })], properties: { noteIndex } } });
    } else {
      cits.push({ ci: i, part: "all", c: { citationID: `c${i}`, citationItems: items.map((it) => mkItem(it)), properties: { noteIndex } } });
    }
  });

  const out = engine.rebuildProcessorState(cits.map((x) => x.c), "html");
  const byId = new Map(out.map((r) => [r[0], r[2]]));
  clusters.forEach((c, i) => {
    const miss = c.items.filter((it) => !library.has(it.key)).map((it) => it.key);
    let html;
    if (byId.has(`c${i}`)) html = byId.get(`c${i}`);
    else if (byId.has(`c${i}a`)) html = `${byId.get(`c${i}a`)} ${byId.get(`c${i}y`)}`;
    else html = "";
    if (miss.length) html += (html ? " " : "") + `<b>[??? ${miss.map(esc).join("; ")}]</b>`;
    result.strings[i] = html;
  });

  const bib = engine.makeBibliography();
  if (bib) result.bibliography = { params: bib[0], entries: bib[1], ids: (bib[0].entry_ids || []).map((x) => x[0]) };
  return result;
}

function esc(s) {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

// citeproc html fragment -> inline runs
function htmlToRuns(html) {
  const runs = [];
  const stack = [{}];
  const re = /<(\/?)([a-z0-9]+)([^>]*)>|([^<]+)/gi;
  let m;
  while ((m = re.exec(html))) {
    if (m[4] !== undefined) {
      const text = decodeEntities(m[4]);
      if (text) runs.push(Object.assign({ text }, stack[stack.length - 1]));
      continue;
    }
    const closing = !!m[1], tag = m[2].toLowerCase(), attrs = m[3] || "";
    if (tag === "br") { runs.push({ text: "\n" }); continue; }
    if (closing) { if (stack.length > 1) stack.pop(); continue; }
    const top = Object.assign({}, stack[stack.length - 1]);
    if (tag === "i" || tag === "em" || /font-style:\s*italic/.test(attrs)) top.i = !top.i;
    if (/font-style:\s*normal/.test(attrs)) top.i = false;
    if (tag === "b" || tag === "strong" || /font-weight:\s*bold/.test(attrs)) top.b = true;
    if (tag === "sup") top.sup = true;
    if (tag === "sub") top.sub = true;
    if (/font-variant:\s*small-caps/.test(attrs)) top.sc = true;
    if (tag === "a") { const h = attrs.match(/href="([^"]*)"/); if (h) top.link = decodeEntities(h[1]); }
    if (tag === "div" && /csl-(left-margin|right-inline|indent)/.test(attrs)) { /* flatten */ }
    if (!/^(br|img|hr|meta|link|input)$/.test(tag)) stack.push(top);
  }
  return runs;
}

function decodeEntities(s) {
  return s
    .replace(/&#(\d+);/g, (a, n) => String.fromCodePoint(+n))
    .replace(/&#x([0-9a-f]+);/gi, (a, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&nbsp;/g, " ").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&amp;/g, "&");
}

// --------------------------------------------------------- markdown -> model

function buildModel(md) {
  const mdi = new MarkdownIt({ html: true, linkify: false, typographer: false }).use(footnote);
  const env = {};
  const tokens = mdi.parse(md, env);
  const footnotes = {}; // id -> blocks

  function inlineRuns(children) {
    const runs = [];
    const st = { b: 0, i: 0, s: 0, sup: 0, sub: 0, link: [] };
    const mk = (text, extra) => {
      const r = { text };
      if (st.b) r.b = true; if (st.i) r.i = true; if (st.s) r.strike = true;
      if (st.sup) r.sup = true; if (st.sub) r.sub = true;
      if (st.link.length) r.link = st.link[st.link.length - 1];
      return Object.assign(r, extra || {});
    };
    for (const t of children || []) {
      switch (t.type) {
        case "text": pushText(runs, t.content, mk); break;
        case "softbreak": runs.push(mk(" ")); break;
        case "hardbreak": runs.push(mk("\n")); break;
        case "code_inline": runs.push(mk(t.content, { code: true })); break;
        case "strong_open": st.b++; break; case "strong_close": st.b--; break;
        case "em_open": st.i++; break; case "em_close": st.i--; break;
        case "s_open": st.s++; break; case "s_close": st.s--; break;
        case "link_open": st.link.push(t.attrGet("href")); break;
        case "link_close": st.link.pop(); break;
        case "image": runs.push({ image: t.attrGet("src"), alt: t.content }); break;
        case "footnote_ref": runs.push({ fn: t.meta.id }); break;
        case "html_inline": {
          const tag = t.content.toLowerCase();
          if (/^<sup/.test(tag)) st.sup++; else if (/^<\/sup/.test(tag)) st.sup = Math.max(0, st.sup - 1);
          else if (/^<sub/.test(tag)) st.sub++; else if (/^<\/sub/.test(tag)) st.sub = Math.max(0, st.sub - 1);
          else if (/^<br/.test(tag)) runs.push(mk("\n"));
          else if (/^<(b|strong)>/.test(tag)) st.b++; else if (/^<\/(b|strong)>/.test(tag)) st.b = Math.max(0, st.b - 1);
          else if (/^<(i|em)>/.test(tag)) st.i++; else if (/^<\/(i|em)>/.test(tag)) st.i = Math.max(0, st.i - 1);
          break;
        }
        default:
          if (t.content) pushText(runs, t.content, mk);
      }
    }
    return runs;
  }

  function pushText(runs, text, mk) {
    let last = 0, m;
    CITE_RE.lastIndex = 0;
    while ((m = CITE_RE.exec(text))) {
      if (m.index > last) runs.push(mk(text.slice(last, m.index)));
      runs.push({ cite: +m[1] });
      last = m.index + m[0].length;
    }
    if (last < text.length) runs.push(mk(text.slice(last)));
  }

  // recursive descent over block tokens
  function parseBlocks(i, endType) {
    const blocks = [];
    while (i < tokens.length) {
      const t = tokens[i];
      if (endType && t.type === endType) return [blocks, i + 1];
      switch (t.type) {
        case "heading_open": {
          blocks.push({ t: "h", level: +t.tag.slice(1), inl: inlineRuns(tokens[i + 1].children) });
          i += 3; break;
        }
        case "paragraph_open": {
          const inl = inlineRuns(tokens[i + 1].children);
          const nonEmpty = inl.filter((r) => r.image || r.cite !== undefined || r.fn !== undefined || (r.text && r.text.trim()));
          if (nonEmpty.length === 1 && nonEmpty[0].image) blocks.push({ t: "img", src: nonEmpty[0].image, alt: nonEmpty[0].alt });
          else if (nonEmpty.length) blocks.push({ t: "p", inl });
          i += 3; break;
        }
        case "blockquote_open": {
          const [inner, j] = parseBlocks(i + 1, "blockquote_close");
          blocks.push({ t: "quote", blocks: inner }); i = j; break;
        }
        case "bullet_list_open":
        case "ordered_list_open": {
          const ordered = t.type === "ordered_list_open";
          const start = ordered ? +(t.attrGet("start") || 1) : 1;
          const close = ordered ? "ordered_list_close" : "bullet_list_close";
          const items = [];
          i++;
          while (tokens[i].type !== close) {
            const [inner, j] = parseBlocks(i + 1, "list_item_close");
            items.push(inner); i = j;
          }
          blocks.push({ t: "list", ordered, start, items }); i++; break;
        }
        case "list_item_open": { // tight lists: paragraphs hidden
          const [inner, j] = parseBlocks(i + 1, "list_item_close"); blocks.push(...inner); i = j; break;
        }
        case "fence": case "code_block":
          blocks.push({ t: "code", text: t.content.replace(/\n$/, "") }); i++; break;
        case "hr": blocks.push({ t: "hr" }); i++; break;
        case "html_block": {
          const text = t.content.replace(/<[^>]+>/g, "").trim();
          if (text) blocks.push({ t: "p", inl: [{ text: decodeEntities(text) }] });
          i++; break;
        }
        case "table_open": {
          const rows = []; let row = null; let header = false;
          i++;
          while (tokens[i].type !== "table_close") {
            const tt = tokens[i];
            if (tt.type === "thead_open") header = true;
            if (tt.type === "thead_close") header = false;
            if (tt.type === "tr_open") row = [];
            if (tt.type === "tr_close") rows.push(row);
            if (tt.type === "th_open" || tt.type === "td_open") {
              const style = tt.attrGet("style") || "";
              const align = (style.match(/text-align:(\w+)/) || [])[1];
              row.push({ header: tt.type === "th_open" || header, align, inl: inlineRuns(tokens[i + 1].children) });
            }
            i++;
          }
          blocks.push({ t: "table", rows }); i++; break;
        }
        case "footnote_block_open": {
          i++;
          while (tokens[i].type !== "footnote_block_close") {
            if (tokens[i].type === "footnote_open") {
              const id = tokens[i].meta.id;
              const [inner, j] = parseBlocks(i + 1, "footnote_close");
              // drop the back-reference anchor tokens
              footnotes[id] = inner; i = j;
            } else i++;
          }
          i++; break;
        }
        case "footnote_anchor": i++; break;
        default: i++;
      }
    }
    return [blocks, i];
  }

  const [blocks] = parseBlocks(0, null);
  return { blocks, footnotes };
}

// ----------------------------------------------------------- pipeline

// opts: { markdown, resolve, library (Map), styleXml, localeXml, lang }
function prepare(opts) {
  const { meta, body } = splitFrontmatter(opts.markdown);
  const cleaned = cleanObsidian(body, opts.resolve);
  const lib = opts.library;
  const { text, clusters } = extractCitations(cleaned, (k) => lib.has(k));

  // note numbers for note styles: count user footnote refs + cites in order
  const noteOffsets = [];
  {
    let n = 0;
    const re = /\[\^[^\]]+\](?!:)|(\d+)/g;
    const main = text.replace(/^\[\^[^\]]+\]:.*$/gm, "");
    let m;
    while ((m = re.exec(main))) { n++; if (m[1] !== undefined) noteOffsets[+m[1]] = n; }
  }

  const cites = renderCitations(clusters, lib, opts.styleXml, opts.localeXml, opts.lang, noteOffsets);
  const model = buildModel(text);
  model.meta = meta;
  model.cites = cites.strings.map((h) => htmlToRuns(h || ""));
  model.citesAreNotes = cites.isNote;
  model.bibliography = cites.bibliography
    ? { hanging: !!cites.bibliography.params.hangingindent, entries: cites.bibliography.entries.map(htmlToRuns) }
    : null;
  model.missing = cites.missing;
  model.citedKeys = [...new Set(clusters.flatMap((c) => c.items.map((i) => i.key)))];
  return model;
}

// Plain markdown for pandoc (Mac): Obsidian syntax removed, citations untouched.
function prepareForPandoc(markdown, resolve) {
  const { body } = splitFrontmatter(markdown);
  const fm = markdown.match(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/);
  return (fm ? fm[0] : "") + cleanObsidian(body, resolve);
}

module.exports = {
  splitFrontmatter, cleanObsidian, extractCitations, makeLibrary, parseClusterText,
  renderCitations, htmlToRuns, buildModel, prepare, prepareForPandoc,
};
