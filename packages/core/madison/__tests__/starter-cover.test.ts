import { describe, expect, it } from 'vitest';

import { madisonAccounts, type MadisonConfig } from '../config';
import { checkOf, madisonRules, makesNow } from '../rules/definitions';
import { covers, isInFullSet, type OwnCheck, triggersOf } from '../user-rules/starter-cover';
import { STARTER_RULES } from '../user-rules/starter-rules';

/** The check, or the variant of it, that is named here hides these starters. */
type Table = Record<string, string[]>;

/** Every starter rule against every check of Madison and each of its variants, on each platform, with the conditions that `change` gives. */
const tableOf = (change: (conditions: unknown) => unknown = (conditions) => conditions): Table => {
  const found: Record<string, Set<string>> = {};
  for (const config of madisonAccounts())
    for (const { checkKey, variant, body } of madisonRules(config))
      for (const starter of STARTER_RULES)
        if (covers({ starter, check: { ...body, conditions: change(body.conditions) } }))
          (found[`${config.platform} ${checkKey}${variant ? ` (${variant})` : ''}`] ??= new Set()).add(starter.key);
  return Object.fromEntries(Object.entries(found).map(([check, keys]) => [check, [...keys].sort()]));
};

describe('covers', () => {
  // A check that is named here takes a suggestion from every person: a choice to make on purpose.
  it('hides no starter behind a check of Madison', () => {
    expect(tableOf()).toEqual({});
  });

  it('hides three without the minimums of the checks: the minimums alone are what keeps them suggested', () => {
    const withoutGuards = (conditions: unknown) => ({ any: triggersOf(conditions).map(({ main }) => main) });
    expect(tableOf(withoutGuards)).toEqual({
      'google cpc-drift': ['cpc-high'],
      'google conversion-health': ['no-conversions'],
      'google zero-delivery': ['delivery-stopped'],
      'meta cpc-drift': ['cpc-high'],
      'meta conversion-health': ['no-conversions'],
      'meta zero-delivery': ['delivery-stopped'],
    });
  });

  it('reads each branch of an any group as a way to alert, and the first condition of an all group as what it watches', () => {
    const silent = { metric: 'impressions', window: 'last_3h', op: '<=' };
    const spent = { metric: 'spend', window: 'last_3h', op: '>=' };
    const dead = { metric: 'impressions', window: 'yesterday', op: '<=' };
    expect(triggersOf({ any: [{ all: [silent, { any: [spent] }] }, dead] })).toEqual([
      { main: silent, guards: [spent] },
      { main: dead, guards: [] },
    ]);
  });

  it('is not met by a check with a minimum that the starter does not ask for', () => {
    const clicks = (value: number, more: Record<string, unknown> = {}) => ({
      metric: 'clicks',
      window: 'yesterday',
      op: '>=' as const,
      value,
      ...more,
    });
    const cpc = { metric: 'cpc', window: 'yesterday', op: '>=' as const, value: 1 };
    const starter = { level: 'campaign' as const, conditions: [cpc, clicks(20)] };
    const check = (...guards: unknown[]) => ({ level: 'campaign', conditions: { all: [cpc, ...guards] } });
    expect(covers({ starter, check: check() })).toBe(true);
    // The starter needs 20 clicks as well: a check that needs no more than that is not silent where the starter alerts.
    expect(covers({ starter, check: check(clicks(20)) })).toBe(true);
    expect(covers({ starter, check: check(clicks(21)) })).toBe(false);
    expect(covers({ starter, check: check(clicks(20, { of: 'usual' })) })).toBe(false);
    expect(covers({ starter, check: check({ metric: 'spend', window: 'yesterday', op: '>=', value: 5 }) })).toBe(false);
    expect(covers({ starter, check: check({ any: [clicks(50), clicks(60)] }) })).toBe(false);
  });

  it('needs the same metric, direction, kind of window and level', () => {
    const spendUp = { level: 'campaign' as const, conditions: [{ metric: 'spend', window: 'yesterday', op: '>=' as const, value: 1 }] };
    const check = (leaf: Record<string, unknown>, level = 'campaign') => ({ level, conditions: { all: [leaf] } });
    expect(covers({ starter: spendUp, check: check({ metric: 'spend', window: 'yesterday', op: '>' }) })).toBe(true);
    expect(covers({ starter: spendUp, check: check({ metric: 'spend', window: 'yesterday', op: '<=' }) })).toBe(false);
    expect(covers({ starter: spendUp, check: check({ metric: 'spend', window: 'today_so_far', op: '>=' }) })).toBe(false);
    expect(covers({ starter: spendUp, check: check({ metric: 'spend', window: 'yesterday', op: '>=' }, 'ad') })).toBe(false);
    expect(covers({ starter: spendUp, check: check({ metric: 'cpc', window: 'yesterday', op: '>=' }) })).toBe(false);
  });

  it('needs a check that alerts no later than the starter, when both have a plain limit', () => {
    const at90 = { level: 'campaign' as const, conditions: [{ metric: 'budget_used', window: 'today', op: '>=' as const, value: 90 }] };
    const at = (value: number, compareTo?: string) => ({
      level: 'campaign',
      conditions: { all: [{ metric: 'budget_used', window: 'today', op: '>=', value, ...(compareTo && { compareTo }) }] },
    });
    expect(covers({ starter: at90, check: at(200) })).toBe(false);
    expect(covers({ starter: at90, check: at(80) })).toBe(true);
    // 2 times the usual is not 2%: the limits do not compare.
    expect(covers({ starter: at90, check: at(200, 'usual') })).toBe(true);
  });

  it('is not met by a check of the campaigns that changed a few days ago only', () => {
    const starter = { level: 'campaign' as const, conditions: [{ metric: 'cpc', window: 'yesterday', op: '>' as const, value: 1 }] };
    const check = (field: string, op: string) => ({
      level: 'campaign',
      conditions: { all: [{ metric: 'cpc', window: 'yesterday', op: '>=', value: 1 }] },
      filters: [{ field, op }],
    });
    for (const field of ['days_since_change', 'days_since_goal_change']) {
      expect(covers({ starter, check: check(field, '<') })).toBe(false);
      expect(covers({ starter, check: check(field, '>=') })).toBe(true);
    }
  });
});

describe('isInFullSet', () => {
  /** The checks that Madison makes for the ad account, all on, as Zernio holds them. */
  const setOf = (config: MadisonConfig): OwnCheck[] =>
    madisonRules(config)
      .filter(({ checkKey }) => makesNow(checkKey))
      .map((made) => ({
        check: checkOf(made),
        level: made.body.level,
        conditions: made.body.conditions,
        filters: made.body.filters,
        subjects: { each: made.body.level },
        trigger: { type: 'schedule', every: '1h' },
      }));
  const spike = STARTER_RULES.find(({ key }) => key === 'spend-spike')!;
  const PACE = 'spend-pace';
  /** The set with one check changed. */
  const withPace = (config: MadisonConfig, change: Partial<OwnCheck>) =>
    setOf(config).map((one) => (one.check === PACE ? { ...one, ...change } : one));

  it('takes "Spend spike" only, on each platform, while every check of Madison is on', () => {
    for (const config of madisonAccounts())
      expect(STARTER_RULES.filter((starter) => isInFullSet({ starter, config, active: setOf(config) })).map(({ key }) => key)).toEqual([
        'spend-spike',
      ]);
  });

  it('is not met while any one of the checks is missing', () => {
    for (const config of madisonAccounts()) {
      const all = setOf(config);
      for (const { check } of all)
        expect({ check, met: isInFullSet({ starter: spike, config, active: all.filter((one) => one.check !== check) }) }).toEqual({
          check,
          met: false,
        });
      expect(isInFullSet({ starter: spike, config, active: [] })).toBe(false);
      expect(isInFullSet({ starter: spike, config: { ...config, ruleChecks: [] }, active: all })).toBe(false);
    }
  });

  it('is not met by a check that a person limited to a part of the campaigns or of the time', () => {
    for (const config of madisonAccounts()) {
      const limited: Array<Partial<OwnCheck>> = [
        { subjects: { each: 'campaign', campaignIds: ['1'] } },
        { subjects: { each: 'campaign', groups: [{ campaignIds: ['1'] }] } },
        { trigger: { type: 'schedule', every: '1h', quietHours: { from: '22:00', to: '06:00' } } },
        { trigger: { type: 'schedule', every: '1h', startsAt: '2026-01-01T00:00:00Z' } },
        { trigger: { type: 'schedule', every: '1h', endsAt: '2026-01-01T00:00:00Z' } },
        { filters: [{ field: 'name', op: 'contains', value: 'shoes' }] },
        { level: 'ad' },
      ];
      for (const change of limited)
        expect({ change, met: isInFullSet({ starter: spike, config, active: withPace(config, change) }) }).toEqual({ change, met: false });
      // An empty list limits nothing.
      expect(isInFullSet({ starter: spike, config, active: withPace(config, { subjects: { each: 'campaign', campaignIds: [] } }) })).toBe(
        true,
      );
    }
  });

  it('is not met when the check of the spend alerts later than the starter', () => {
    const [config] = madisonAccounts();
    const pace = (value: number) => ({ all: [{ metric: 'spend', window: 'today_so_far', op: '>=', value, compareTo: 'usual' }] });
    expect(isInFullSet({ starter: spike, config: config!, active: withPace(config!, { conditions: pace(2) }) })).toBe(true);
    expect(isInFullSet({ starter: spike, config: config!, active: withPace(config!, { conditions: pace(2.5) }) })).toBe(false);
  });
});

describe('a campaign that spends and gets few conversions', () => {
  interface Leaf {
    metric: string;
    window: string;
    op: string;
    value: number;
    compareTo?: string;
    of?: string;
  }
  /** What the ad platform says of a campaign: conversions, their value, clicks and spend for each day, the newest first, and its usual conversions a day. */
  interface Campaign {
    conversions: number[];
    value: number[];
    clicks: number;
    spend: number;
    usual: number;
  }
  const DAYS: Record<string, [number, number]> = { yesterday: [1, 1], last_3d: [1, 3], last_7d: [1, 7] };
  const spanOf = (window: string): [number, number] => {
    const between = /^(\d+)_to_(\d+)_days_ago$/.exec(window);
    const span = between ? ([Number(between[2]), Number(between[1])] as [number, number]) : DAYS[window];
    if (!span) throw new Error(`The table has no window ${window}`);
    return span;
  };
  const numberOf = (campaign: Campaign, { metric, window, of }: Leaf): number | null => {
    const [from, to] = spanOf(window);
    const sum = (days: number[]) => days.slice(from - 1, to).reduce((total, one) => total + one, 0);
    const spend = campaign.spend * (to - from + 1);
    const conversions = sum(campaign.conversions);
    if (of === 'usual' && metric === 'conversions') return campaign.usual * (to - from + 1);
    if (of) throw new Error(`The table has no usual ${metric}`);
    if (metric === 'conversions') return conversions;
    if (metric === 'clicks') return campaign.clicks * (to - from + 1);
    if (metric === 'spend') return spend;
    if (metric === 'roas') return sum(campaign.value) / spend;
    if (metric === 'cpa') return conversions > 0 ? spend / conversions : null;
    throw new Error(`The table has no metric ${metric}`);
  };
  const holds = (campaign: Campaign, leaf: Leaf): boolean => {
    if (leaf.compareTo) throw new Error('The table compares with plain limits only');
    const now = numberOf(campaign, leaf);
    if (now === null) return false;
    return { '>': now > leaf.value, '>=': now >= leaf.value, '<': now < leaf.value, '<=': now <= leaf.value }[leaf.op]!;
  };

  const config = madisonAccounts().find(({ platform }) => platform === 'google')!;
  /** The cost per conversion of the account in the starters that are fitted to it: 25. */
  const CPA = 25;
  const starter = (key: string): Leaf[] =>
    STARTER_RULES.find((rule) => rule.key === key)!.conditions.map((condition) =>
      'fit' in condition ? { ...condition, value: condition.fit.times * CPA } : condition,
    );
  const earlierRoas = STARTER_RULES.find(({ key }) => key === 'roas-low')!.earlier!;
  const { conditions: health } = madisonRules(config).find(({ checkKey }) => checkKey === 'conversion-health')!.body;
  const RULES: Record<string, Leaf[]> = {
    'ROAS, before': earlierRoas,
    ROAS: starter('roas-low'),
    'Cost per conversion': starter('cpa-high'),
    'Spend with no conversions': starter('no-conversions'),
    'Clicks but no conversions': (health as { all: Leaf[] }).all,
  };
  /** The starters that need the account's usual cost per conversion are not there without it. */
  const FITTED = ['Cost per conversion', 'Spend with no conversions'];
  const seenBy = (campaign: Campaign, { usualCost }: { usualCost: boolean }) =>
    Object.keys(RULES).filter((name) => (usualCost || !FITTED.includes(name)) && RULES[name]!.every((leaf) => holds(campaign, leaf)));

  const none = [0, 0, 0, 0, 0, 0, 0];
  /** One conversion so many days ago. */
  const one = (day: number, amount = 1) => none.map((_, index) => (index === day - 1 ? amount : 0));
  const spending = { clicks: 50, spend: 100, value: none, usual: 0 };

  it('with 0 conversions: ROAS never saw it, and only a usual number tells it', () => {
    const never = { ...spending, conversions: none };
    const usually = { ...never, usual: 5 };
    expect(seenBy(usually, { usualCost: true })).toEqual(['Spend with no conversions', 'Clicks but no conversions']);
    expect(seenBy(usually, { usualCost: false })).toEqual(['Clicks but no conversions']);
    expect(seenBy(never, { usualCost: true })).toEqual(['Spend with no conversions']);
    // It never converts, and the account has too few conversions for a usual cost: none of these rules sees it, now or before.
    expect(seenBy(never, { usualCost: false })).toEqual([]);
  });

  it('with 1 conversion in 7 days: ROAS does not see it now, and saw it before only when the conversion had a value', () => {
    const recent = { ...spending, conversions: one(2) };
    const older = { ...spending, conversions: one(6) };
    const withValue = { value: one(6, 40) };
    expect(seenBy({ ...older, ...withValue }, { usualCost: true })).toEqual(['ROAS, before', 'Spend with no conversions']);
    expect(seenBy({ ...older, ...withValue }, { usualCost: false })).toEqual(['ROAS, before']);
    expect(seenBy(older, { usualCost: true })).toEqual(['Spend with no conversions']);
    expect(seenBy(recent, { usualCost: true })).toEqual([]);
    expect(seenBy({ ...recent, value: one(2, 40) }, { usualCost: true })).toEqual(['ROAS, before']);
  });

  it('with 2 conversions in 7 days: ROAS sees it as before', () => {
    const two = { ...spending, conversions: [0, 1, 0, 0, 0, 1, 0], value: [0, 40, 0, 0, 0, 40, 0] };
    expect(seenBy(two, { usualCost: true })).toEqual(['ROAS, before', 'ROAS', 'Cost per conversion']);
  });
});
