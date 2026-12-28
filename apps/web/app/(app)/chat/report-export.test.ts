// @vitest-environment jsdom
import { cleanup, render } from '@testing-library/react';
import { createElement } from 'react';
import { defaultRehypePlugins, Streamdown } from 'streamdown';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ChartSpec, ReportContent } from '@madison/core/madison/chart-spec';
import { DEMO_CHAT_EVENTS } from '../demo-fixtures';
import { copyRichText, reportHtml, reportMarkdown } from './report-export';

const chart: ChartSpec = {
  type: 'bar',
  title: 'Spend by campaign',
  subtitle: 'Last 7 days',
  x: { key: 'campaign', type: 'category', label: 'Campaign' },
  series: [
    { key: 'spend', label: 'Spend', format: 'currency' },
    { key: 'clicks', label: 'Clicks' },
  ],
  data: [
    { campaign: 'Brand | EU', spend: 1234.5, clicks: 310 },
    { campaign: 'API', spend: 80, clicks: null },
  ],
  source: 'Google Ads',
};
const report: ReportContent = {
  title: 'Weekly report',
  summary: 'Spend up 12% on brand',
  blocks: [
    { type: 'markdown', text: '## Spend\n\nBrand carried the week.\n' },
    { type: 'chart', chart },
  ],
};

afterEach(() => {
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
});

describe('reportMarkdown', () => {
  it('keeps the text as written and turns each chart into a table of its data under its title', () => {
    expect(reportMarkdown(report)).toBe(
      [
        '# Weekly report',
        '',
        'Spend up 12% on brand',
        '',
        '## Spend',
        '',
        'Brand carried the week.',
        '',
        '### Spend by campaign',
        '',
        'Last 7 days',
        '',
        '| Campaign | Spend | Clicks |',
        '| --- | ---: | ---: |',
        '| Brand \\| EU | $1,234.50 | 310 |',
        '| API | $80.00 |  |',
        '',
        'Source: Google Ads',
        '',
      ].join('\n'),
    );
  });
  it('leaves out a summary the report does not have', () => {
    expect(reportMarkdown({ title: 'Audit', blocks: [{ type: 'markdown', text: 'Done' }] })).toBe('# Audit\n\nDone\n');
  });
});

/** What a program that shows markdown with its HTML loads for a text. */
function loadsOf(text: string): string[] {
  render(
    createElement(Streamdown, {
      mode: 'static',
      rehypePlugins: [defaultRehypePlugins.raw!],
      components: { img: ({ node: _node, ...rest }) => createElement('img', rest) },
      children: text,
    }),
  );
  const found = [
    // React puts a link in the head of the page.
    ...document.querySelectorAll(
      'link[href], link[imagesrcset], img[src], img[srcset], image, picture, source, video, audio, feImage, iframe, object, embed, style, input[type=image], [style*="background"], [background]',
    ),
  ];
  const names = found.map((node) => node.tagName.toLowerCase());
  cleanup();
  for (const node of document.querySelectorAll('link')) node.remove();
  return names;
}
const FILE = 'https://files.example/x.png';
const textReport = (text: string): ReportContent => ({ title: 'Audit', blocks: [{ type: 'markdown', text }] });

describe('a picture in the markdown of a report', () => {
  it('leaves a normal report as it is: links, tables, lists, code and charts', () => {
    const texts = [
      'Spend rose! [The page](https://shop.example/a) has 3 < 4 images. See <https://shop.example> and <a href="https://shop.example">it</a>.',
      '12 `<img>` tags have no alt text, and the <video> tag plays by itself.<br>`utm_source=<source>`',
      'It reads rows![0] of the sheet, and Sale![1] too.\n\nSee [the page](https://shop.example/a) and a note[^1].\n\n[^1]: A note.',
      '| Name | Cost |\n| --- | ---: |\n| Brand \\| EU | €3 |\n\n1. One\n   - [x] Two\n\n> A quote with **bold**, _this_ and `code`.',
      '```rust\nlet a = vec![1, 2];\nif !["a"].is_empty() && a <b {}\n```',
      'See [Docs][d] and [Docs].\n\n[Docs]: https://docs.example\n[d]: https://docs.example/d',
      'Add to the page:\n\n```html\n<link rel="canonical" href="https://shop.example/a">\n<link rel="alternate" hreflang="de" href="https://shop.example/de">\n<img alt="Blue shoe">\n```\n\nand `<video controls>` too. See <a href="https://shop.example/b">it</a>.',
      '```html\n<script src="https://tag.example/t.js"></script>\n```',
    ];
    for (const text of texts) expect(reportMarkdown(textReport(text))).toBe(`# Audit\n\n${text}\n`);
    const demo = DEMO_CHAT_EVENTS.find(({ type }) => type === 'session.report')!.payload as unknown as ReportContent;
    const written = demo.blocks.flatMap((block) => (block.type === 'markdown' ? [block.text.trim()] : []));
    expect(written.length).toBeGreaterThan(0);
    for (const text of written) expect(reportMarkdown(demo)).toContain(text);
    expect(reportMarkdown(demo)).not.toMatch(/&lt;|!\\\[/);
  });

  it.each([
    `See ![chart](${FILE})`,
    `See ![a [b] c](${FILE})`,
    `See ![a [b [c [d]]] e](${FILE})`,
    `See ![a \`]\` b](${FILE})`,
    `See ![a\nb](${FILE})`,
    `See ![a][p]\n\n[p]: ${FILE}`,
    `See ![p]\n\n> - [p]: ${FILE}`,
    `![![a](${FILE})](${FILE})`,
    `See \\\\![chart](${FILE})`,
    `See <img src="${FILE}">`,
    `<div>\n<IMG\nsrc=${FILE}>\n</div>`,
    `<div>\n<img/src=${FILE}>\n</div>`,
    `<div>\n<img alt=">" src="${FILE}">\n</div>`,
    `See <picture ><source srcset="${FILE}"></picture>`,
    `See <video poster="${FILE}"></video>`,
    `<svg><image href="${FILE}"/></svg>`,
    `See <input type="image" src="${FILE}">`,
    `<b title=">" style="background:url(${FILE})">x</b>`,
    `<pre\n\nstyle="background:url(${FILE})">x</pre>`,
    `${'<b style="background:url(x)">x</b> '.repeat(9)}<img src="${FILE}"> <img src="${FILE}">`,
    `<svg><feImage href="${FILE}"/></svg>`,
    `<image srcset="${FILE} 2x">`,
    `<svg><image width="9"><set attributeName="href" to="${FILE}"/></image></svg>`,
    `<link rel="stylesheet" href="${FILE}">`,
    `<link rel="preload" as="image" href="${FILE}">`,
    `<link rel="canonical stylesheet" href="${FILE}">`,
    `<link rel="preload" as="image" imagesrcset="${FILE} 2x">`,
    `<audio src="${FILE}"></audio>`,
    `See ![^p]\n\n[^p]: ${FILE}\n\n![p]\n\n[p]: ${FILE}`,
    `See <b style="background:url(${FILE})">x</b>`,
    `<table background="${FILE}"><tr><td>x</td></tr></table>`,
    `<style>\nb { background: url(${FILE}) }\n</style>`,
    `See <iframe src="${FILE}"></iframe>`,
  ])('is plain text in the copy: %s', (text) => {
    expect(loadsOf(text).length, 'the parser of this test draws it').toBeGreaterThan(0);
    const chartOf = (parts: Partial<ChartSpec>): ReportContent => ({
      title: 'Audit',
      blocks: [{ type: 'chart', chart: { ...chart, ...parts } }],
    });
    for (const copy of [
      textReport(text),
      { ...textReport('Done'), title: text },
      { ...textReport('Done'), summary: text },
      chartOf({ title: text }),
      chartOf({ subtitle: text }),
      chartOf({ source: text }),
      chartOf({ data: [{ campaign: text, spend: 1, clicks: 2 }] }),
      chartOf({ series: [{ key: 'spend', label: text }] }),
    ])
      expect(loadsOf(reportMarkdown(copy as ReportContent))).toEqual([]);
  });

  it('is plain text also for a program that knows no footnotes', () => {
    for (const mark of ['![^p]', '![ ^p]', '![\t^p]', '![\n^p]'])
      expect(reportMarkdown(textReport(`See ${mark}\n\n[^p]: ${FILE}`))).toBe(
        `# Audit\n\nSee ${mark.replace('[', '\\[')}\n\n[^p]: ${FILE}\n`,
      );
    const normal = 'See rows![0], Sale![ 1] and Wow! [^1]\n\n[^1]: A note.';
    expect(reportMarkdown(textReport(normal))).toBe(`# Audit\n\n${normal}\n`);
  });

  it('is found also when its parts are in two blocks', () => {
    const report: ReportContent = {
      title: 'See ![p]',
      blocks: [
        { type: 'markdown', text: 'Done' },
        { type: 'markdown', text: `[p]: ${FILE}` },
      ],
    };
    expect(loadsOf(`# See ![p]\n\nDone\n\n[p]: ${FILE}`)).toEqual(['img']);
    expect(loadsOf(reportMarkdown(report))).toEqual([]);
  });

  it.each([1, 2, 3])('is in no copy of many made-up texts, part %i', (part) => {
    const PARTS = [
      '![',
      '!',
      '[',
      ']',
      '](',
      `(${FILE})`,
      `](${FILE})`,
      '][p]',
      '[p]',
      '\\',
      '`',
      'a',
      ' ',
      '\n',
      '\n\n',
      '> ',
      `[p]: ${FILE}`,
      '<img ',
      '<image ',
      '<link ',
      'rel="stylesheet" ',
      `srcset="${FILE} 2x"`,
      `href="${FILE}"`,
      `src="${FILE}"`,
      '>',
      '<b ',
      '"',
      '&',
      '*',
      '|',
    ];
    let seed = part * 1_000_003;
    const next = () => {
      seed = (seed + 0x6d2b79f5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const pick = (from: string[]) => from[Math.floor(next() * from.length)]!;
    const some = () => Array.from({ length: Math.floor(next() * 7) }, () => pick(PARTS)).join('');
    const ENDS = [`](${FILE})`, `][p]\n\n[p]: ${FILE}`, `]\n\n[p]: ${FILE}`, ` src="${FILE}">`, ''];
    const texts = new Set<string>();
    while (texts.size < 500) texts.add(`${some()}${pick(['![', '![p', '<img ', ''])}${some()}${pick(ENDS)}${some()}`);
    let raw = 0;
    for (const text of texts) {
      if (loadsOf(`# Audit\n\n${text.trim()}\n`).length > 0) raw += 1;
      expect(loadsOf(reportMarkdown(textReport(text))), JSON.stringify(text)).toEqual([]);
    }
    expect(raw).toBeGreaterThan(70);
  });
});

function rendered(): HTMLElement {
  const node = document.createElement('div');
  node.innerHTML = `
    <div data-report-block="markdown"><div class="prose"><h2 class="x">Spend</h2><p data-streamdown="p">Brand carried the week.</p><button>Copy</button></div></div>
    <div data-report-block="chart"><div data-export="plot"><svg><rect fill="red"></rect></svg></div><span data-export="skip">Table CSV</span></div>`;
  document.body.append(node);
  return node;
}

describe('reportHtml', () => {
  it('takes the rendered text without controls or styling hooks, and each chart as a picture', async () => {
    const rasterize = vi.fn(async () => ({ src: 'data:image/png;base64,AAA', width: 600, height: 260 }));
    const html = await reportHtml({ report, node: rendered(), rasterize });
    expect(html).toBe(
      '<h1>Weekly report</h1><p>Spend up 12% on brand</p>' +
        '<div><h2>Spend</h2><p>Brand carried the week.</p></div>' +
        '<h3>Spend by campaign</h3><p>Last 7 days</p><img src="data:image/png;base64,AAA" width="600" height="260" alt="Spend by campaign"><p><em>Source: Google Ads</em></p>',
    );
    expect(rasterize).toHaveBeenCalledWith(expect.any(SVGSVGElement));
  });
  it('falls back to the chart data as a table when the chart cannot be drawn', async () => {
    const html = await reportHtml({ report, node: rendered(), rasterize: () => Promise.reject(new Error('no canvas')) });
    expect(html).toContain(
      '<table><thead><tr><th>Campaign</th><th>Spend</th><th>Clicks</th></tr></thead><tbody><tr><td>Brand | EU</td><td>$1,234.50</td><td>310</td></tr>',
    );
  });
});

describe('copyRichText', () => {
  it('writes HTML and plain text as one clipboard item', async () => {
    const write = vi.fn(async () => {});
    class FakeItem {
      constructor(public items: Record<string, Promise<Blob> | Blob>) {}
    }
    vi.stubGlobal('ClipboardItem', FakeItem);
    vi.stubGlobal('navigator', { clipboard: { write, writeText: vi.fn() } });
    await copyRichText({ html: Promise.resolve('<h1>Hi</h1>'), text: '# Hi' });
    const [[[item]]] = write.mock.calls as unknown as [[[FakeItem]]];
    expect(await (await item.items['text/html']).text()).toBe('<h1>Hi</h1>');
    expect(await (item.items['text/plain'] as Blob).text()).toBe('# Hi');
  });
  it('copies the plain text where the browser has no ClipboardItem', async () => {
    const writeText = vi.fn(async () => {});
    vi.stubGlobal('ClipboardItem', undefined);
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    await copyRichText({ html: Promise.resolve('<h1>Hi</h1>'), text: '# Hi' });
    expect(writeText).toHaveBeenCalledWith('# Hi');
  });
});
