import { MADISON_OFF_INTENT } from '../../db/schema/madison-search-intents';
import { CLASSIFIER_MIN_CONFIDENCE } from '../../classifier/worker-safe';
import type { MadisonConfig } from '../config';
import type { CheckKey, KeywordRow, NegativeKeyword, SearchIntentAnswer, SearchIntents, SearchTermRow } from '../types';
import { aggregateSearchTerms, isExcludedStatus, normalizeTerm, spendOf, termKey } from './aggregate-search-terms';
import { campaignEconomicsBySource } from './campaign-economics-by-source';
import { blockingNegatives } from '../../ads/google/match-negatives';

const escape = (word: string) => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** One spelling of an accent and of an apostrophe, for the search and for the word. */
const plain = (text: string) => normalizeTerm(text).normalize('NFC').replace(/[‘’]/g, "'");

/** The words that appear in the text as whole words, in the order of the list. A letter with an accent is a letter too. */
export function offBrandWords({ text, words }: { text: string; words: readonly string[] }): string[] {
  const lower = plain(text);
  return words.filter((word) => new RegExp(`(^|[^\\p{L}\\p{M}\\p{N}])${escape(plain(word))}($|[^\\p{L}\\p{M}\\p{N}])`, 'u').test(lower));
}

/** The classifier's answer when it is sure; an unsure or missing answer leaves the call to the off-brand words and to Madison. */
function confidentIntent({ intents, text }: { intents: SearchIntents | undefined; text: string }): SearchIntentAnswer | null {
  const intent = intents?.get(normalizeTerm(text));
  return intent && intent.confidence >= CLASSIFIER_MIN_CONFIDENCE ? intent : null;
}

/** A search that converted is one of a buyer, whatever words it has. */
const isOffBrand = ({ intent, words, conversions }: { intent: SearchIntentAnswer | null; words: string[]; conversions: number }) =>
  intent ? intent.intent === MADISON_OFF_INTENT : words.length > 0 && conversions === 0;

export interface ClassifiedKeyword {
  keyword: KeywordRow;
  spend: number;
  signals: CheckKey[];
  /** The classifier's answer on the text, when it is sure. */
  intent: SearchIntentAnswer | null;
  offBrandWords: string[];
  blockers: NegativeKeyword[];
}

export interface ClassifiedSearchTerm {
  /** One row per campaign and term, summed over its ad groups and match sources. */
  term: SearchTermRow;
  spend: number;
  cpc: number | null;
  /** What the campaign pays a click over all its search terms, AI Max included, the yardstick for an overpriced term as its rule reads it; null without clicks. */
  campaignCpc: number | null;
  signals: CheckKey[];
  intent: SearchIntentAnswer | null;
  offBrandWords: string[];
  /** Our negatives stop the term, and it matches in no ad group any more. */
  negated: boolean;
}

/** The checks one keyword we bid on trips: the same rules the weekly signals sum per campaign and the audit stores per item. */
function classifyKeyword({
  keyword,
  negatives,
  intents,
  config,
}: {
  keyword: KeywordRow;
  negatives: NegativeKeyword[];
  intents: SearchIntents | undefined;
  config: MadisonConfig;
}): ClassifiedKeyword {
  const spend = spendOf(keyword);
  const words = offBrandWords({ text: keyword.text, words: config.checks['off-brand'].words });
  const intent = confidentIntent({ intents, text: keyword.text });
  const blockers = blockingNegatives({ text: keyword.text, campaignId: keyword.campaignId, adGroupId: keyword.adGroupId, negatives });
  const signals: CheckKey[] = [];
  if (spend >= config.checks['keyword-waste'].minSpend && keyword.conversions === 0) signals.push('keyword-waste');
  if (blockers.length > 0) signals.push('negative-conflict');
  if (isOffBrand({ intent, words, conversions: keyword.conversions })) signals.push('off-brand');
  return { keyword, spend, signals, intent, offBrandWords: words, blockers };
}

type AdGroupSpend = Pick<SearchTermRow, 'adGroupId' | 'adGroupName' | 'costMicros'>;

/** What a term's ad groups say of it: `open` sums the ones where it still matches, `blocked` says that a negative stops it in one. */
interface TermReach {
  open: { costMicros: number; clicks: number; adGroups: Map<string | null, AdGroupSpend> } | null;
  blocked: boolean;
}

/** A negative or an exclusion can be of one ad group only: the term still matches in the others it ran in. */
function reachByTerm({ rows, negatives }: { rows: SearchTermRow[]; negatives: NegativeKeyword[] }): Map<string, TermReach> {
  const byTerm = new Map<string, TermReach>();
  for (const row of rows) {
    const key = termKey(row);
    const reach = byTerm.get(key) ?? { open: null, blocked: false };
    const { searchTerm: text, campaignId, adGroupId } = row;
    if (blockingNegatives({ text, campaignId, adGroupId, negatives }).length > 0) reach.blocked = true;
    else if (!isExcludedStatus(row.status)) {
      reach.open ??= { costMicros: 0, clicks: 0, adGroups: new Map() };
      reach.open.costMicros += row.costMicros;
      reach.open.clicks += row.clicks;
      const spent = reach.open.adGroups.get(adGroupId)?.costMicros ?? 0;
      reach.open.adGroups.set(adGroupId, { adGroupId, adGroupName: row.adGroupName, costMicros: spent + row.costMicros });
    }
    byTerm.set(key, reach);
  }
  return byTerm;
}

/** The term with the ad group to change: of the ones where it still matches, the one that spent the most on it. */
function inOpenAdGroup(term: SearchTermRow, open: TermReach['open']): SearchTermRow {
  if (!open) return term;
  const { adGroupId, adGroupName } = [...open.adGroups.values()].reduce((most, next) => (next.costMicros > most.costMicros ? next : most));
  return { ...term, adGroupId, adGroupName };
}

function classifySearchTerm({
  term,
  reach: { open, blocked },
  campaignCpc,
  intents,
  config,
}: {
  term: SearchTermRow;
  reach: TermReach;
  campaignCpc: number | null;
  intents: SearchIntents | undefined;
  config: MadisonConfig;
}): ClassifiedSearchTerm {
  const spend = spendOf(term);
  const cpc = term.clicks > 0 ? spend / term.clicks : null;
  const words = offBrandWords({ text: term.searchTerm, words: config.checks['off-brand'].words });
  const intent = confidentIntent({ intents, text: term.searchTerm });
  const outlier = config.checks['term-cpc-outlier'];
  const signals: CheckKey[] = [];
  if (open && spendOf(open) >= config.checks['search-term-waste'].spendFloor && term.conversions === 0) signals.push('search-term-waste');
  if (open && open.clicks >= config.checks['off-brand'].minClicks && isOffBrand({ intent, words, conversions: term.conversions }))
    signals.push('off-brand');
  if (cpc !== null && spend >= outlier.minSpend && cpc >= Math.max(outlier.minCpc, (campaignCpc ?? 0) * outlier.ratioToCampaignCpc))
    signals.push('term-cpc-outlier');
  return { term: inOpenAdGroup(term, open), spend, cpc, campaignCpc, signals, intent, offBrandWords: words, negated: blocked && !open };
}

export function classifyKeywords({
  keywords,
  negatives,
  intents,
  config,
}: {
  keywords: KeywordRow[];
  negatives: NegativeKeyword[];
  intents?: SearchIntents;
  config: MadisonConfig;
}): ClassifiedKeyword[] {
  return keywords.map((keyword) => classifyKeyword({ keyword, negatives, intents, config }));
}

const cpcOf = ({ spend, clicks }: { spend: number; clicks: number }) => (clicks > 0 ? spend / clicks : null);

/** Every term of the raw report classified once aggregated, each against its campaign's cost per click. */
export function classifySearchTerms({
  rows,
  negatives,
  intents,
  config,
}: {
  rows: SearchTermRow[];
  negatives: NegativeKeyword[];
  intents?: SearchIntents;
  config: MadisonConfig;
}): ClassifiedSearchTerm[] {
  const campaignCpcById = new Map(
    campaignEconomicsBySource(rows).map(({ campaignId, keyword, aiMax }) => [
      campaignId,
      cpcOf({ spend: keyword.spend + aiMax.spend, clicks: keyword.clicks + aiMax.clicks }),
    ]),
  );
  const reach = reachByTerm({ rows, negatives });
  return aggregateSearchTerms(rows).map((term) =>
    classifySearchTerm({
      term,
      reach: reach.get(termKey(term))!,
      campaignCpc: term.campaignId ? (campaignCpcById.get(term.campaignId) ?? null) : null,
      intents,
      config,
    }),
  );
}

export function byCampaign<T>(items: T[], campaignIdOf: (item: T) => string | null): Map<string | null, T[]> {
  const groups = new Map<string | null, T[]>();
  for (const item of items) {
    const campaignId = campaignIdOf(item);
    const group = groups.get(campaignId);
    if (group) group.push(item);
    else groups.set(campaignId, [item]);
  }
  return groups;
}
