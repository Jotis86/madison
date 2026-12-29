import { describe, expect, it } from 'vitest';
import { madisonConfig } from '../config';
import { classifyKeywords, classifySearchTerms } from '../detectors/classify-audit-items';
import type { NegativeKeyword } from '../types';
import { keyword, searchTerm } from './keyword-fixtures';

/** `free`, in a shared list that only the campaign c2 has. */
const negatives: NegativeKeyword[] = [
  { text: 'free', matchType: 'PHRASE', campaignId: null, adGroupId: null, sharedWith: new Set(['c2']) },
];
const config = madisonConfig();

describe('negatives of a shared list', () => {
  it('reports the waste of a search term in a campaign that does not have the list', () => {
    const wasted = { searchTerm: 'free bike', costMicros: 200_000_000, clicks: 40, conversions: 0 };
    const rows = [searchTerm({ ...wasted, campaignId: 'c1' }), searchTerm({ ...wasted, campaignId: 'c2' })];
    const found = classifySearchTerms({ rows, negatives, config });
    expect(found.map(({ term, negated, signals }) => [term.campaignId, negated, signals.includes('search-term-waste')])).toEqual([
      ['c1', false, true],
      ['c2', true, false],
    ]);
  });
  it('sees a conflict with a keyword only in a campaign that has the list', () => {
    const keywords = ['c1', 'c2'].map((campaignId) => keyword({ text: 'free city bike', campaignId }));
    const found = classifyKeywords({ keywords, negatives, config });
    expect(found.map((item) => [item.keyword.campaignId, item.signals.includes('negative-conflict')])).toEqual([
      ['c1', false],
      ['c2', true],
    ]);
  });
  it('does not block a search term whose campaign is not known', () => {
    const [found] = classifySearchTerms({ rows: [searchTerm({ searchTerm: 'free bike', campaignId: null })], negatives, config });
    expect(found.negated).toBe(false);
  });
});
