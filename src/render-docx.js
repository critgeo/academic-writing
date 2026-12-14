// Document model -> .docx (plain manuscript format), used on iPad.
const d = require("docx");

const FONT = "Times New Roman";
const LINE = 480; // double spacing
const INDENT = 720; // 0.5 inch

function imageSize(bytes) {
  const b = bytes;
  if (b[0] === 0x89 && b[1] === 0x50) { // PNG
    return { type: "png", w: (b[16] << 24) | (b[17] << 16) | (b[18] << 8) | b[19], h: (b[20] << 24) | (b[21] << 16) | (b[22] << 8) | b[23] };
  }
  if (b[0] === 0xff && b[1] === 0xd8) { // JPEG
    let i = 2;
    while (i < b.length) {
      if (b[i] !== 0xff) { i++; continue; }
      const marker = b[i + 1];
      const len = (b[i + 2] << 8) | b[i + 3];
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
        return { type: "jpg", h: (b[i + 5] << 8) | b[i + 6], w: (b[i + 7] << 8) | b[i + 8] };
      }
      i += 2 + len;
    }
  }
  return null;
}

// getImage(src) -> Uint8Array | null
async function toDocx(model, getImage) {
  const footnotes = {};
  let fnCounter = 0;
  const fnNumber = new Map(); // model footnote id -> docx id

  const runOpts = (r, base) => Object.assign({
    text: r.text,
    bold: r.b || (base && base.b) || undefined,
    italics: (r.i !== undefined ? r.i : base && base.i) || undefined,
    strike: r.strike || undefined,
    superScript: r.sup || undefined,
    subScript: r.sub || undefined,
    smallCaps: r.sc || undefined,
    font: r.code ? "Courier New" : undefined,
  }, base && base.size ? { size: base.size } : {});

  function textRuns(text, opts) {
    // handle explicit line breaks
    const parts = String(text).split("\n");
    return parts.map((p, i) => new d.TextRun(Object.assign({}, opts, { text: p, break: i > 0 ? 1 : undefined })));
  }

  async function runs(inl, base, inNote) {
    const out = [];
    for (const r of inl) {
      if (r.fn !== undefined) {
        if (inNote) continue;
        if (!fnNumber.has(r.fn)) {
          const id = ++fnCounter;
          fnNumber.set(r.fn, id);
          footnotes[id] = { children: await blocks(model.footnotes[r.fn] || [], { note: true }) };
        }
        out.push(new d.FootnoteReferenceRun(fnNumber.get(r.fn)));
      } else if (r.cite !== undefined) {
        const cr = model.cites[r.cite] || [];
        if (model.citesAreNotes && !inNote) {
          const id = ++fnCounter;
          footnotes[id] = { children: [new d.Paragraph({ style: "FootnoteText", children: await runs(cr, null, true) })] };
          out.push(new d.FootnoteReferenceRun(id));
        } else {
          out.push(...(await runs(cr, base, inNote)));
        }
      } else if (r.image) {
        const img = await imageRun(r.image);
        if (img) out.push(img);
      } else if (r.text) {
        const tr = textRuns(r.text, runOpts(r, base));
        if (r.link && /^https?:/.test(r.link)) out.push(new d.ExternalHyperlink({ link: r.link, children: tr }));
        else out.push(...tr);
      }
    }
    return out;
  }

  async function imageRun(src) {
    const bytes = getImage ? await getImage(src) : null;
    if (!bytes) return null;
    const sz = imageSize(bytes);
    if (!sz) return null;
    const maxW = 450; // pt-ish at 96dpi within 6.25in text width
    const scale = Math.min(1, maxW / sz.w);
    return new d.ImageRun({ type: sz.type, data: bytes, transformation: { width: Math.round(sz.w * scale), height: Math.round(sz.h * scale) } });
  }

  let listInstance = 0;
  let afterHeading = true;

  async function blocks(list, ctx = {}) {
    const out = [];
    for (const b of list) {
      switch (b.t) {
        case "h": {
          out.push(new d.Paragraph({ heading: d.HeadingLevel["HEADING_" + Math.min(b.level, 6)], children: await runs(b.inl) }));
          afterHeading = true; break;
        }
        case "p": {
          if (ctx.note) out.push(new d.Paragraph({ style: "FootnoteText", children: await runs(b.inl, null, true) }));
          else if (ctx.quote) out.push(new d.Paragraph({ style: "BlockQuote", children: await runs(b.inl) }));
          else if (ctx.listLevel !== undefined) out.push(new d.Paragraph({ style: "ListPara", indent: { left: INDENT * (ctx.listLevel + 1) }, children: await runs(b.inl, null, ctx.note) }));
          else {
            out.push(new d.Paragraph({ style: afterHeading ? "FirstParagraph" : "BodyText", children: await runs(b.inl) }));
            afterHeading = false;
          }
          break;
        }
        case "img": {
          const img = await imageRun(b.src);
          if (img) out.push(new d.Paragraph({ alignment: d.AlignmentType.CENTER, children: [img] }));
          if (b.alt) out.push(new d.Paragraph({ style: "Caption", children: [new d.TextRun(b.alt)] }));
          break;
        }
        case "quote": out.push(...(await blocks(b.blocks, Object.assign({}, ctx, { quote: true })))); afterHeading = true; break;
        case "list": {
          const ref = b.ordered ? "numbers" : "bullets";
          const level = ctx.listLevel !== undefined ? Math.min(ctx.listLevel + 1, 3) : 0;
          const instance = b.ordered ? ++listInstance : 0;
          for (const item of b.items) {
            const [first, ...rest] = item;
            const numbering = { reference: ref, level, instance };
            if (first && first.t === "p") {
              out.push(new d.Paragraph({ numbering, style: "ListPara", children: await runs(first.inl, null, ctx.note) }));
              out.push(...(await blocks(rest, Object.assign({}, ctx, { listLevel: level }))));
            } else out.push(...(await blocks(item, Object.assign({}, ctx, { listLevel: level }))));
          }
          afterHeading = true; break;
        }
        case "code":
          for (const line of b.text.split("\n")) out.push(new d.Paragraph({ style: "Code", children: [new d.TextRun({ text: line || " " })] }));
          break;
        case "hr": out.push(new d.Paragraph({ alignment: d.AlignmentType.CENTER, children: [new d.TextRun("*")] })); afterHeading = true; break;
        case "table": {
          const rows = [];
          for (const row of b.rows) {
            const cells = [];
            for (const c of row) {
              cells.push(new d.TableCell({ children: [new d.Paragraph({ style: "TableText", alignment: c.align === "right" ? d.AlignmentType.RIGHT : c.align === "center" ? d.AlignmentType.CENTER : undefined, children: await runs(c.inl, c.header ? { b: true } : null) })] }));
            }
            rows.push(new d.TableRow({ children: cells, tableHeader: row[0] && row[0].header }));
          }
          out.push(new d.Table({ rows, width: { size: 100, type: d.WidthType.PERCENTAGE } }));
          out.push(new d.Paragraph({ style: "TableText", children: [] }));
          afterHeading = true; break;
        }
      }
    }
    return out;
  }

  const children = [];
  const meta = model.meta || {};
  if (meta.title) children.push(new d.Paragraph({ style: "Title", children: [new d.TextRun(meta.title)] }));
  if (meta.subtitle) children.push(new d.Paragraph({ style: "Subtitle", children: [new d.TextRun(meta.subtitle)] }));
  if (meta.author) children.push(new d.Paragraph({ style: "Subtitle", children: [new d.TextRun(meta.author)] }));
  if (meta.date) children.push(new d.Paragraph({ style: "Subtitle", children: [new d.TextRun(meta.date)] }));

  children.push(...(await blocks(model.blocks)));

  if (model.bibliography && model.bibliography.entries.length) {
    children.push(new d.Paragraph({ heading: d.HeadingLevel.HEADING_1, children: [new d.TextRun(meta["reference-section-title"] || "References")] }));
    for (const e of model.bibliography.entries) {
      const trimmed = trimRuns(e);
      children.push(new d.Paragraph({ style: "Bibliography", children: await runs(trimmed) }));
    }
  }

  const levels = (fmt, texts) => texts.map((text, level) => ({
    level, format: fmt, text, alignment: d.AlignmentType.LEFT,
    style: { paragraph: { indent: { left: INDENT * (level + 1), hanging: 360 } } },
  }));

  const doc = new d.Document({
    creator: "Academic Writing",
    title: meta.title || "",
    styles: {
      default: {
        document: { run: { font: FONT, size: 24 }, paragraph: { spacing: { line: LINE, before: 0, after: 0 } } },
        heading1: { run: { font: FONT, size: 24, bold: true, color: "000000" }, paragraph: { spacing: { before: 480, after: 0, line: LINE }, keepNext: true } },
        heading2: { run: { font: FONT, size: 24, bold: true, italics: true, color: "000000" }, paragraph: { spacing: { before: 240, after: 0, line: LINE }, keepNext: true } },
        heading3: { run: { font: FONT, size: 24, italics: true, color: "000000" }, paragraph: { spacing: { before: 240, after: 0, line: LINE }, keepNext: true } },
        heading4: { run: { font: FONT, size: 24, italics: true, color: "000000" }, paragraph: { spacing: { before: 240, line: LINE }, keepNext: true } },
        title: { run: { font: FONT, size: 28, bold: true, color: "000000" }, paragraph: { alignment: d.AlignmentType.CENTER, spacing: { after: 240, line: LINE } } },
      },
      paragraphStyles: [
        { id: "BodyText", name: "Body Text", basedOn: "Normal", quickFormat: true, paragraph: { alignment: d.AlignmentType.JUSTIFIED, indent: { firstLine: INDENT } } },
        { id: "FirstParagraph", name: "First Paragraph", basedOn: "BodyText", quickFormat: true, paragraph: { indent: { firstLine: 0 } } },
        { id: "Subtitle", name: "Subtitle", basedOn: "Normal", paragraph: { alignment: d.AlignmentType.CENTER } },
        { id: "BlockQuote", name: "Block Text", basedOn: "Normal", paragraph: { alignment: d.AlignmentType.JUSTIFIED, indent: { left: INDENT, right: INDENT }, spacing: { line: 240, before: 120, after: 240 } } },
        { id: "ListPara", name: "List Paragraph", basedOn: "Normal", paragraph: { alignment: d.AlignmentType.JUSTIFIED } },
        { id: "Code", name: "Source Code", basedOn: "Normal", run: { font: "Courier New", size: 20 }, paragraph: { spacing: { line: 240 } } },
        { id: "TableText", name: "Table Text", basedOn: "Normal", run: { size: 20 }, paragraph: { spacing: { line: 240 } } },
        { id: "Caption", name: "Caption", basedOn: "Normal", run: { italics: true, size: 20 }, paragraph: { alignment: d.AlignmentType.CENTER, spacing: { line: 240, after: 240 } } },
        { id: "FootnoteText", name: "footnote text", basedOn: "Normal", run: { size: 20 }, paragraph: { alignment: d.AlignmentType.JUSTIFIED, spacing: { line: 240, after: 60 } } },
        { id: "Bibliography", name: "Bibliography", basedOn: "Normal", paragraph: { indent: { left: INDENT, hanging: INDENT } } },
      ],
    },
    numbering: {
      config: [
        { reference: "bullets", levels: levels(d.LevelFormat.BULLET, ["•", "◦", "▪", "•"]) },
        { reference: "numbers", levels: levels(d.LevelFormat.DECIMAL, ["%1.", "%2.", "%3.", "%4."]) },
      ],
    },
    footnotes,
    sections: [{
      properties: { page: { size: { width: 11906, height: 16838 }, margin: { top: 1440, bottom: 1440, left: 1440, right: 1440 } } },
      footers: { default: new d.Footer({ children: [new d.Paragraph({ alignment: d.AlignmentType.CENTER, children: [new d.TextRun({ children: [d.PageNumber.CURRENT] })] })] }) },
      children,
    }],
  });
  try {
    const blob = await d.Packer.toBlob(doc);
    return new Uint8Array(await blob.arrayBuffer());
  } catch (e) {
    return new Uint8Array(await d.Packer.toBuffer(doc));
  }
}

function trimRuns(runs) {
  const r = runs.map((x) => Object.assign({}, x));
  while (r.length && r[0].text !== undefined && !r[0].text.trim()) r.shift();
  while (r.length && r[r.length - 1].text !== undefined && !r[r.length - 1].text.trim()) r.pop();
  if (r.length && r[0].text) r[0].text = r[0].text.replace(/^\s+/, "");
  if (r.length && r[r.length - 1].text) r[r.length - 1].text = r[r.length - 1].text.replace(/\s+$/, "");
  return r;
}

module.exports = { toDocx, imageSize, trimRuns };
