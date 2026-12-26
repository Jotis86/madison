import { describe, expect, it } from 'vitest';
import { csvOf, viewOf } from './chart-view';

describe('csvOf', () => {
  it('guards the texts of a chart, and keeps its numbers', () => {
    const view = viewOf({
      type: 'bar',
      title: 'Spend',
      x: { key: 'campaign', type: 'category' },
      series: [{ key: 'spend', label: '=Spend' }],
      data: [
        { campaign: '=HYPERLINK("x")', spend: -5 },
        { campaign: 'a\rb', spend: null },
      ],
    } as never);
    expect(csvOf(view).split('\r\n').slice(1)).toEqual([`"'=HYPERLINK(""x"")",-5`, '"a\rb",', '']);
    expect(csvOf(view).split('\r\n')[0]).toContain("'=Spend");
  });

  it('opens with one byte order mark, so that a spreadsheet reads accents and the euro sign', () => {
    const view = viewOf({
      type: 'bar',
      title: 'Spend',
      x: { key: 'campaign', type: 'category', label: 'Campaña' },
      series: [{ key: 'spend', label: 'Spend (€)' }],
      data: [{ campaign: 'Otoño', spend: 20 }],
    } as never);
    expect(csvOf(view)).toBe('\uFEFFCampaña,Spend (€)\r\nOtoño,20\r\n');
  });
});
