// Document model -> PDF with pdfmake, used on iPad (and on Mac when no pandoc PDF engine exists).
// Fonts: Liberation Serif (metric-compatible with Times New Roman), loaded from the plugin folder.
const { imageSize, trimRuns } = require("./render-docx");

function toBase64(bytes) {
  if (typeof Buffer !== "undefined") return Buffer.from(bytes).toString("base64");
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

// fonts: { regular, bold, italic, bolditalic, mono } as Uint8Array
async function toPdf(model, getImage, pdfMake, fonts) {
  const vfs = {
    "serif-r.ttf": toBase64(fonts.regular), "serif-b.ttf": toBase64(fonts.bold),
    "serif-i.ttf": toBase64(fonts.italic), "serif-bi.ttf": toBase64(fonts.bolditalic),
    "mono.ttf": toBase64(fonts.mono || fonts.regular),
  };
  const fontDefs = {
    Serif: { normal: "serif-r.ttf", bold: "serif-b.ttf", italics: "serif-i.ttf", bolditalics: "serif-bi.ttf" },
    Mono: { normal: "mono.ttf", bold: "mono.ttf", italics: "mono.ttf", bolditalics: "mono.ttf" },
  };

  const notes = []; // endnotes: arrays of pdfmake blocks
  const fnNumber = new Map();

  function textNode(r, base) {
    const n = { text: r.text };
    if (r.b || (base && base.b)) n.bold = true;
    const it = r.i !== undefined ? r.i : base && base.i;
    if (it) n.italics = true;
    if (r.strike) n.decoration = "lineThrough";
    if (r.sup) { n.sup = true; }
    if (r.sub) { n.sub = true; }
    if (r.code) { n.font = "Mono"; n.fontSize = 10; }
    if (r.link && /^https?:/.test(r.link)) n.link = r.link;
    return n;
  }

  function noteRef(n) { return { text: String(n), sup: true }; }

  function inline(inl, base, inNote) {
    const out = [];
    for (const r of inl) {
      if (r.fn !== undefined) {
        if (inNote) continue;
        if (!fnNumber.has(r.fn)) {
          notes.push(null);
          const num = notes.length;
          fnNumber.set(r.fn, num);
          notes[num - 1] = blocks(model.footnotes[r.fn] || [], { note: true });
        }
        out.push(noteRef(fnNumber.get(r.fn)));
      } else if (r.cite !== undefined) {
        const cr = model.cites[r.cite] || [];
        if (model.citesAreNotes && !inNote) {
          notes.push([{ text: inline(cr, null, true) }]);
          out.push(noteRef(notes.length));
        } else out.push(...inline(cr, base, inNote));
      } else if (r.text) out.push(textNode(r, base));
    }
    return out.length ? out : [{ text: "" }];
  }

  const images = {};
  let imgCount = 0;
  async function loadImages(list) {
    for (const b of list) {
      if (b.t === "img" && getImage) {
        const bytes = await getImage(b.src);
        const sz = bytes && imageSize(bytes);
        if (sz) {
          const key = "img" + imgCount++;
          images[key] = `data:image/${sz.type === "jpg" ? "jpeg" : "png"};base64,` + toBase64(bytes);
          b._img = key;
        }
      }
      if (b.blocks) await loadImages(b.blocks);
      if (b.items) for (const it of b.items) await loadImages(it);
    }
  }
  await loadImages(model.blocks);

  let afterHeading = true;
  function blocks(list, ctx = {}) {
    const out = [];
    for (const b of list) {
      switch (b.t) {
        case "h":
          out.push({ text: inline(b.inl), style: "h" + Math.min(b.level, 4), headlineLevel: 1 });
          afterHeading = true; break;
        case "p": {
          const p = { text: inline(b.inl, null, ctx.note) };
          if (ctx.note) p.style = "note";
          else if (ctx.quote) p.style = "quote";
          else if (!ctx.list) { p.style = "body"; if (!afterHeading) p.leadingIndent = 28; afterHeading = false; }
          out.push(p); break;
        }
        case "img":
          if (b._img) out.push({ image: b._img, fit: [450, 600], alignment: "center", margin: [0, 6, 0, 4] });
          if (b.alt) out.push({ text: b.alt, style: "caption" });
          break;
        case "quote": out.push(...blocks(b.blocks, Object.assign({}, ctx, { quote: true }))); afterHeading = true; break;
        case "list": {
          const items = b.items.map((item) => {
            const inner = blocks(item, Object.assign({}, ctx, { list: true }));
            return inner.length === 1 ? inner[0] : { stack: inner };
          });
          const l = b.ordered ? { ol: items, start: b.start } : { ul: items };
          l.margin = [ctx.list ? 0 : 14, 2, 0, 6];
          l.style = ctx.note ? "note" : "body";
          out.push(l); afterHeading = true; break;
        }
        case "code": out.push({ text: b.text, style: "code" }); break;
        case "hr": out.push({ text: "*", alignment: "center", margin: [0, 6, 0, 6] }); afterHeading = true; break;
        case "table": {
          const body = b.rows.map((row) => row.map((c) => ({ text: inline(c.inl, c.header ? { b: true } : null), alignment: c.align || "left" })));
          const widths = (b.rows[0] || []).map(() => "*");
          out.push({ table: { headerRows: b.rows[0] && b.rows[0][0] && b.rows[0][0].header ? 1 : 0, widths, body }, layout: "lightHorizontalLines", style: "table" });
          afterHeading = true; break;
        }
      }
    }
    return out;
  }

  const meta = model.meta || {};
  const content = [];
  if (meta.title) content.push({ text: meta.title, style: "title" });
  if (meta.subtitle) content.push({ text: meta.subtitle, style: "subtitle" });
  if (meta.author) content.push({ text: meta.author, style: "subtitle" });
  if (meta.date) content.push({ text: meta.date, style: "subtitle" });
  if (meta.title) content.push({ text: "", margin: [0, 0, 0, 12] });

  content.push(...blocks(model.blocks));

  if (notes.length) {
    content.push({ text: "Notes", style: "h1" });
    notes.forEach((n, i) => {
      const first = n[0] || { text: "" };
      const firstText = Array.isArray(first.text) ? first.text : [first.text];
      content.push(Object.assign({}, first, { text: [{ text: `${i + 1}. `, bold: false }, ...firstText], style: "note" }));
      for (const extra of n.slice(1)) content.push(Object.assign({ style: "note" }, extra));
    });
  }

  if (model.bibliography && model.bibliography.entries.length) {
    content.push({ text: meta["reference-section-title"] || "References", style: "h1" });
    for (const e of model.bibliography.entries) {
      content.push({ text: inline(trimRuns(e)), style: "bib" });
    }
  }

  const dd = {
    pageSize: "A4",
    pageMargins: [72, 72, 72, 72],
    info: { title: meta.title || "", creator: "Academic Writing" },
    defaultStyle: { font: "Serif", fontSize: 12, lineHeight: 1.4 },
    content,
    images,
    footer: (page) => ({ text: String(page), alignment: "center", fontSize: 10, margin: [0, 30, 0, 0] }),
    pageBreakBefore: (node, following) =>
      node.headlineLevel === 1 && following.length === 0,
    styles: {
      title: { fontSize: 16, bold: true, alignment: "center", margin: [0, 0, 0, 6] },
      subtitle: { fontSize: 12, alignment: "center", margin: [0, 0, 0, 2] },
      h1: { fontSize: 14, bold: true, margin: [0, 18, 0, 6] },
      h2: { fontSize: 12, bold: true, italics: true, margin: [0, 12, 0, 4] },
      h3: { fontSize: 12, italics: true, margin: [0, 10, 0, 4] },
      h4: { fontSize: 12, italics: true, margin: [0, 8, 0, 2] },
      body: { alignment: "justify", margin: [0, 0, 0, 4] },
      quote: { alignment: "justify", fontSize: 11, lineHeight: 1.25, margin: [28, 4, 28, 8] },
      note: { alignment: "justify", fontSize: 10, lineHeight: 1.2, margin: [0, 0, 0, 4] },
      bib: { fontSize: 11, lineHeight: 1.25, margin: [0, 0, 0, 6], leadingIndent: 0 },
      code: { font: "Mono", fontSize: 9, lineHeight: 1.15, margin: [0, 4, 0, 8], preserveLeadingSpaces: true },
      caption: { fontSize: 10, italics: true, alignment: "center", margin: [0, 0, 0, 10] },
      table: { fontSize: 10, lineHeight: 1.15, margin: [0, 6, 0, 10] },
    },
  };

  const doc = pdfMake.createPdf(dd, null, fontDefs, vfs);
  return await new Promise((resolve, reject) => {
    try { doc.getBuffer((buf) => resolve(new Uint8Array(buf))); } catch (e) { reject(e); }
  });
}

module.exports = { toPdf };
