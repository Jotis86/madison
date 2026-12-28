import type { ChartSpec, ReportContent } from '@madison/core/madison/chart-spec';
import { viewOf } from './chart-view';

type Exportable = Pick<ReportContent, 'title' | 'summary' | 'blocks'>;
interface Picture {
  src: string;
  width: number;
  height: number;
}
export type Rasterize = (svg: SVGSVGElement) => Promise<Picture>;

/** The rows a chart plots as text, under the same column names and number formats as its Table toggle. */
function chartTable(spec: ChartSpec): { header: string[]; rows: string[][] } {
  const view = viewOf(spec);
  const header = [view.xName, ...spec.series.map((series) => series.label)];
  const rows = view.rows.map((row) => [
    view.xText(row[spec.x.key]),
    ...spec.series.map((series) => view.valueText(series, row[series.key])),
  ]);
  return { header, rows };
}

const markdownCell = (text: string) => text.replace(/\|/g, '\\|').replace(/\s*\n\s*/g, ' ');

function chartMarkdown(spec: ChartSpec): string {
  const { header, rows } = chartTable(spec);
  const line = (cells: string[]) => `| ${cells.map(markdownCell).join(' | ')} |`;
  const table = [line(header), `| ${header.map((_, index) => (index === 0 ? '---' : '---:')).join(' | ')} |`, ...rows.map(line)].join('\n');
  return [`### ${spec.title}`, spec.subtitle, table, spec.source ? `Source: ${spec.source}` : undefined].filter(Boolean).join('\n\n');
}

/**
 * The tags that load a file or have a picture behind them, some with what must come after them for that. So a tag that a text only names,
 * as `<video>` or `<img alt="Shoe">`, stays, and so does a `<link>` that names another page. The last one is any tag with more than its
 * name, but no address between `<` and `>`.
 */
const LOADING_TAGS: { tag: RegExp; needs?: RegExp }[] = [
  {
    tag: /<(?:img|picture|source|video|audio|track|input|object|embed|iframe)[\s/]/iy,
    needs: /\b(?:src|srcset|srcdoc|poster|data)\s*=/gi,
  },
  { tag: /<(?:image|feimage)[\s/]/iy },
  { tag: /<link(?!\s+rel="(?:canonical|alternate)"[\s/>])[\s/]/iy, needs: /\b(?:href|imagesrcset)\s*=/gi },
  { tag: /<style\b/iy },
  {
    tag: /<(?=[a-z])(?![a-z][a-z0-9-]{0,30}\s{0,9}\/?>)(?![a-z][a-z0-9+.-]{0,30}:[^\s<>]{0,2000}>)/iy,
    needs: /\b(?:style|background)\s*=/gi,
  },
];
/** Where the words of a picture end and its address or its name starts. */
const ADDRESS = /\]\s?[([]/g;
/** `[name]: address`, which makes a picture of `![name]`. A footnote has the same form, so it counts only for a name that starts as one. */
const NAMED_ADDRESS = /(?<!\[\^[^\]\n]{0,99})\]:/;

const lastOf = (text: string, sign: RegExp): number => [...text.matchAll(sign)].at(-1)?.index ?? -1;

/**
 * The same markdown with each picture as plain text: a report has none, and another program would load it. A mark that can start no
 * picture (`rows![0]`) stays. A picture ends in its own paragraph, so the last address of a paragraph says which marks can start one.
 */
function withoutPictures(markdown: string): string {
  const named = NAMED_ADDRESS.test(markdown);
  const footnotes = markdown.includes(']:');
  const tags = LOADING_TAGS.map(({ tag, needs }) => ({ tag, before: needs ? lastOf(markdown, needs) : Infinity }));
  const loads = (at: number) =>
    tags.some(({ tag, before }) => {
      tag.lastIndex = at;
      return at < before && tag.test(markdown);
    });
  return markdown
    .replace(/</g, (sign, at: number) => (loads(at) ? '&lt;' : sign))
    .split(/(\n[ \t]*\n)/)
    .map((paragraph) => {
      const last = lastOf(paragraph, ADDRESS);
      return paragraph.replace(/!\[(\s*\^?)/g, (mark, start: string, at: number) =>
        named || at < last || (footnotes && start.includes('^')) ? `!\\[${start}` : mark,
      );
    })
    .join('');
}

/** The report as markdown: its text as Madison wrote it, each chart as a table of its data under the chart's title. */
export function reportMarkdown(report: Exportable): string {
  const blocks = report.blocks.map((block) => (block.type === 'markdown' ? block.text.trim() : chartMarkdown(block.chart)));
  return withoutPictures(`${[`# ${report.title}`, report.summary, ...blocks].filter(Boolean).join('\n\n')}\n`);
}

const escapeHtml = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function chartTableHtml(spec: ChartSpec): string {
  const { header, rows } = chartTable(spec);
  const cells = (tag: 'th' | 'td', values: string[]) =>
    `<tr>${values.map((value) => `<${tag}>${escapeHtml(value)}</${tag}>`).join('')}</tr>`;
  return `<table><thead>${cells('th', header)}</thead><tbody>${rows.map((row) => cells('td', row)).join('')}</tbody></table>`;
}

/** The rendered text without the page's own controls and styling hooks, which mean nothing where it is pasted. */
function cleanMarkup(element: Element): string {
  const clone = element.cloneNode(true) as Element;
  clone.querySelectorAll('button, [data-export="skip"]').forEach((node) => node.remove());
  clone.querySelectorAll('*').forEach((node) => {
    for (const { name } of [...node.attributes]) {
      if (name === 'class' || name === 'style' || name.startsWith('data-') || name.startsWith('aria-')) node.removeAttribute(name);
    }
  });
  return clone.innerHTML;
}

async function chartHtml({ spec, element, rasterize }: { spec: ChartSpec; element: Element; rasterize: Rasterize }): Promise<string> {
  const svg = element.querySelector<SVGSVGElement>('[data-export="plot"] svg');
  let picture: Picture | null = null;
  if (svg) picture = await rasterize(svg).catch(() => null);
  const body = picture
    ? `<img src="${picture.src}" width="${picture.width}" height="${picture.height}" alt="${escapeHtml(spec.title)}">`
    : chartTableHtml(spec);
  return [
    `<h3>${escapeHtml(spec.title)}</h3>`,
    spec.subtitle ? `<p>${escapeHtml(spec.subtitle)}</p>` : '',
    body,
    spec.source ? `<p><em>Source: ${escapeHtml(spec.source)}</em></p>` : '',
  ].join('');
}

/**
 * The report as HTML to paste into a document or an email: the rendered text of each block, read from `node`, whose
 * `[data-report-block]` children follow `report.blocks` in order, and each chart as a PNG picture of its SVG (its data
 * table when it cannot be drawn), since pasted SVG does not survive Google Docs or mail clients.
 */
export async function reportHtml({
  report,
  node,
  rasterize = svgToPng,
}: {
  report: Exportable;
  node: Element;
  rasterize?: Rasterize;
}): Promise<string> {
  const elements = [...node.querySelectorAll('[data-report-block]')];
  const blocks = await Promise.all(
    report.blocks.map((block, index) => {
      const element = elements[index];
      if (block.type === 'chart')
        return element ? chartHtml({ spec: block.chart, element, rasterize }) : Promise.resolve(chartTableHtml(block.chart));
      return Promise.resolve(element ? cleanMarkup(element) : `<p>${escapeHtml(block.text)}</p>`);
    }),
  );
  const summary = report.summary ? `<p>${escapeHtml(report.summary)}</p>` : '';
  return `<h1>${escapeHtml(report.title)}</h1>${summary}${blocks.join('')}`;
}

const PAINT = [
  'fill',
  'stroke',
  'stroke-width',
  'stroke-dasharray',
  'opacity',
  'fill-opacity',
  'stroke-opacity',
  'font-family',
  'font-size',
  'font-weight',
];

/** Draws a chart's SVG on a canvas at twice its size. Its colours come from CSS variables, so each one is copied onto the clone first. */
async function svgToPng(svg: SVGSVGElement): Promise<Picture> {
  const { width, height } = svg.getBoundingClientRect();
  const clone = svg.cloneNode(true) as SVGSVGElement;
  const live = [svg, ...svg.querySelectorAll('*')];
  const copies = [clone, ...clone.querySelectorAll('*')];
  live.forEach((element, index) => {
    const computed = getComputedStyle(element);
    const copy = copies[index] as SVGElement;
    for (const property of PAINT) copy.style.setProperty(property, computed.getPropertyValue(property));
  });
  clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
  clone.setAttribute('width', String(width));
  clone.setAttribute('height', String(height));
  const image = new Image();
  image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(new XMLSerializer().serializeToString(clone))}`;
  await image.decode();
  const scale = 2;
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(width * scale);
  canvas.height = Math.round(height * scale);
  const context = canvas.getContext('2d');
  if (!context) throw new Error('No canvas');
  // The card's own background: in the dark theme the first series and the axis words are light.
  context.fillStyle = `hsl(${getComputedStyle(svg).getPropertyValue('--card')})`;
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(image, 0, 0, canvas.width, canvas.height);
  return { src: canvas.toDataURL('image/png'), width: Math.round(width), height: Math.round(height) };
}

/**
 * Puts the HTML and its plain-text twin on the clipboard as one item, so a rich editor takes the HTML and a plain field
 * the text. The HTML is handed over as a promise because Safari only allows the write inside the click that asked for it.
 */
export async function copyRichText({ html, text }: { html: Promise<string>; text: string }): Promise<void> {
  if (typeof ClipboardItem === 'undefined') {
    await navigator.clipboard.writeText(text);
    return;
  }
  await navigator.clipboard.write([
    new ClipboardItem({
      'text/html': html.then((markup) => new Blob([markup], { type: 'text/html' })),
      'text/plain': new Blob([text], { type: 'text/plain' }),
    }),
  ]);
}
