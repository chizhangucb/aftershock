// B6. The one-page report of a model run. It prints the cards Results shows, so the file and the screen cannot disagree,
// as a PDF written here byte by byte: one page as tall as its content, text in the standard Courier fonts, nothing embedded.
import { blockLines, type Block, type Card } from './results-view';

export interface ReportSection {
  title: string;
  blocks: Block[];
  /** Lines of this section that open something: the text as printed, and where it goes. */
  links?: { text: string; url: string }[];
}

export interface Report {
  title: string;
  /** Under the title: the model run, its day, when the report was made. */
  meta: string[];
  sections: ReportSection[];
}

export const sectionOf = (card: Card): ReportSection => ({ title: card.title, blocks: card.blocks });

/** Every line of the report as text, in print order. The test of the export reads the file back and compares it with this and with the screen. */
export const reportLines = (report: Report): string[] => [report.title, ...report.meta, ...report.sections.flatMap((s) => [s.title, ...s.blocks.flatMap(blockLines), ...(s.links ?? []).map((l) => l.text)])];

const PAGE_WIDTH = 595;
const MARGIN = 40;
const SIZE = 9;
/** Courier is 600 units wide for every glyph, so a line's width is its length. */
const CHAR = SIZE * 0.6;
const COLUMNS = Math.floor((PAGE_WIDTH - 2 * MARGIN) / CHAR);
const LEADING = 13;

/** WinAnsi holds Latin-1 and a few more; anything else prints as a question mark. */
const winAnsi = (text: string) => text.replace(/[−‐-―]/g, '-').replace(/[^\x20-\x7e\xa0-\xff]/g, '?');
const escape = (text: string) => winAnsi(text).replace(/[\\()]/g, (c) => `\\${c}`);

export function wrap(text: string, columns = COLUMNS): string[] {
  const out: string[] = [];
  let current = '';
  for (const word of winAnsi(text).split(' ')) {
    let rest = word;
    while (rest.length > columns) {
      if (current) out.push(current);
      out.push(rest.slice(0, columns));
      rest = rest.slice(columns);
      current = '';
    }
    if (!current) current = rest;
    else if (current.length + 1 + rest.length <= columns) current += ` ${rest}`;
    else {
      out.push(current);
      current = rest;
    }
  }
  out.push(current);
  return out;
}

interface Placed {
  text: string;
  bold: boolean;
  size: number;
  /** Distance of the baseline from the top of the page. */
  y: number;
  link?: string;
}

interface Bar {
  y: number;
  low: number;
  high: number;
  at: number;
}

/** A report as PDF bytes. */
export function renderPdf(report: Report): Uint8Array {
  const placed: Placed[] = [];
  const bars: Bar[] = [];
  let y = MARGIN;
  const put = (text: string, options: { bold?: boolean; size?: number; link?: string; gap?: number } = {}) => {
    const size = options.size ?? SIZE;
    for (const part of wrap(text, Math.floor((PAGE_WIDTH - 2 * MARGIN) / (size * 0.6)))) {
      y += Math.max(LEADING, size + 4);
      placed.push({ text: part, bold: !!options.bold, size, y, ...(options.link ? { link: options.link } : {}) });
    }
    y += options.gap ?? 0;
  };
  const bar = (low: number, high: number, at: number) => {
    y += 9;
    bars.push({ y, low, high, at });
    y += 3;
  };

  put(report.title, { bold: true, size: 16, gap: 2 });
  report.meta.forEach((m) => put(m));
  for (const section of report.sections) {
    y += 10;
    put(section.title, { bold: true, size: 11, gap: 2 });
    for (const block of section.blocks) {
      if (block.kind === 'table') {
        const [caption, head, ...rows] = blockLines(block);
        put(caption, { bold: true });
        put(head, { bold: true });
        rows.forEach((row) => put(row));
        continue;
      }
      blockLines(block).forEach((text) => put(text, { bold: block.kind === 'line' && block.tone === 'strong' }));
      if (block.kind === 'rate') bar(block.low, block.high, block.rate);
      if (block.kind === 'dist') {
        const span = block.summary.max - block.summary.min || 1;
        bar((block.summary.q1 - block.summary.min) / span, (block.summary.q3 - block.summary.min) / span, (block.summary.median - block.summary.min) / span);
      }
    }
    for (const link of section.links ?? []) put(link.text, { link: link.url });
  }
  const height = Math.ceil(y + MARGIN);

  const content: string[] = [];
  for (const line of placed) {
    content.push(`BT /${line.bold ? 'F2' : 'F1'} ${line.size} Tf ${line.link ? '0.18 0.36 0.83 rg' : '0 g'} 1 0 0 1 ${MARGIN} ${height - line.y} Tm (${escape(line.text)}) Tj ET`);
  }
  const BAR_WIDTH = 200;
  for (const b of bars) {
    const base = height - b.y;
    content.push(`0.89 0.9 0.92 rg ${MARGIN} ${base + 2} ${BAR_WIDTH} 1 re f`);
    content.push(`0.18 0.36 0.83 RG 0.93 0.95 0.98 rg ${(MARGIN + b.low * BAR_WIDTH).toFixed(2)} ${base} ${Math.max(1, (b.high - b.low) * BAR_WIDTH).toFixed(2)} 5 re B`);
    content.push(`0.18 0.36 0.83 rg ${(MARGIN + b.at * BAR_WIDTH - 2).toFixed(2)} ${base - 0.5} 4 6 re f`);
  }
  const stream = content.join('\n');

  const links = placed.filter((line) => line.link);
  const objects: string[] = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE_WIDTH} ${height}] /Resources << /Font << /F1 5 0 R /F2 6 0 R >> >> /Contents 4 0 R /Annots [${links.map((_, i) => `${7 + i} 0 R`).join(' ')}] >>`,
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Courier /Encoding /WinAnsiEncoding >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Courier-Bold /Encoding /WinAnsiEncoding >>',
    ...links.map(
      (line) =>
        `<< /Type /Annot /Subtype /Link /Border [0 0 0] /Rect [${MARGIN} ${height - line.y - 3} ${(MARGIN + line.text.length * line.size * 0.6).toFixed(2)} ${height - line.y + line.size}] /A << /S /URI /URI (${escape(line.link!)}) >> >>`,
    ),
  ];
  let pdf = '%PDF-1.4\n';
  const offsets: number[] = [];
  objects.forEach((body, i) => {
    offsets.push(pdf.length);
    pdf += `${i + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xref = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  // Every character is below 256 after winAnsi(), so one byte each.
  return Uint8Array.from(pdf, (c) => c.charCodeAt(0));
}

/** The text lines of a PDF made by renderPdf, in print order: what a reader of the file sees. */
export function pdfText(bytes: Uint8Array): string[] {
  const source = Array.from(bytes, (b) => String.fromCharCode(b)).join('');
  return [...source.matchAll(/Tm \(((?:\\.|[^\\)])*)\) Tj/g)].map((m) => m[1].replace(/\\(.)/g, '$1'));
}
