import { describe, expect, it } from 'vitest';
import { brainSchema } from '@madison/core/madison/brain/contract';
import {
  brainStats,
  buildBrainMap,
  emphasised,
  filterByKind,
  isStale,
  KIND_ORDER,
  layoutBrain,
  MISSING,
  NODE_HEIGHT,
  nodeLayer,
  textMapOf,
  type BrainMap,
} from './brain-graph';
import demoBrain from './demo-brain.json';
import { brainNode, imageBrain, NOW, TEST_BRAIN } from './test-brain';

const full = buildBrainMap({ brain: TEST_BRAIN, now: NOW });
const map = textMapOf(full);
const flagsOf = (id: string) => full.nodes.find((node) => node.id === id)?.flags;

describe('isStale', () => {
  it('reads the frontmatter date first and the last commit when there is none, past 30 days', () => {
    expect(isStale({ node: brainNode({ id: 'a', kind: 'knowledge', updated: '2026-10-11' }), now: NOW })).toBe(false);
    expect(isStale({ node: brainNode({ id: 'a', kind: 'knowledge', updated: '2026-10-10' }), now: NOW })).toBe(true);
    expect(
      isStale({
        node: brainNode({
          id: 'a',
          kind: 'knowledge',
          updated: '2026-11-01',
          lastCommit: { sha: 's', date: '2026-01-01T00:00:00Z', subject: '' },
        }),
        now: NOW,
      }),
    ).toBe(false);
    expect(
      isStale({
        node: brainNode({ id: 'a', kind: 'core', updated: null, lastCommit: { sha: 's', date: '2026-09-01T00:00:00Z', subject: '' } }),
        now: NOW,
      }),
    ).toBe(true);
  });

  it('never calls a file with no date at all stale', () => {
    expect(isStale({ node: brainNode({ id: 'job/x', kind: 'job', updated: null, lastCommit: null }), now: NOW })).toBe(false);
  });
});

describe('buildBrainMap', () => {
  it('flags the orphan, the open questions and the broken links of each file', () => {
    expect(flagsOf('assets/brand/old-logo.svg')).toMatchObject({ orphan: true });
    expect(flagsOf('knowledge/business/icp.md')).toEqual({ stale: false, orphan: false, openQuestions: 2, brokenLinks: 1 });
    expect(flagsOf('knowledge/products/gravel-bikes.md')).toMatchObject({ stale: true, orphan: false });
  });

  it('calls no file an orphan when the map left links out', () => {
    for (const left of [{ partial: true }, { textsUnread: true }]) {
      const map = buildBrainMap({ brain: { ...TEST_BRAIN, ...left }, now: NOW });
      expect(map.nodes.filter((node) => node.flags.orphan)).toEqual([]);
      expect(map.leftOut).toBe(true);
    }
  });

  it("calls none of Madison's own files stale or an orphan: nobody in the company keeps them", () => {
    const own = buildBrainMap({ brain: { ...TEST_BRAIN, nodes: TEST_BRAIN.nodes.map((node) => ({ ...node, own: true })) }, now: NOW });
    expect(own.nodes.filter((node) => node.flags.stale || node.flags.orphan)).toEqual([]);
  });

  it('never calls the core or a job an orphan, though nothing links to them', () => {
    expect(flagsOf('CLAUDE.md')).toMatchObject({ orphan: false, stale: true });
    expect(flagsOf('job/proposals')).toMatchObject({ orphan: false });
  });

  it('adds a missing node for a broken link target, so the dashed link has an end', () => {
    expect(map.nodes.find((node) => node.id === 'assets/copy/ads-in-use.md')).toMatchObject({ kind: MISSING, title: 'ads-in-use.md' });
    expect(nodeLayer({ id: 'assets/copy/ads-in-use.md', kind: MISSING })).toBe(KIND_ORDER.indexOf('knowledge'));
  });

  it('calls a file an orphan only when no link to it can be left out', () => {
    const orphans = (left: object) =>
      buildBrainMap({ brain: { ...TEST_BRAIN, edges: [], ...left }, now: NOW })
        .nodes.filter((node) => node.flags.orphan)
        .map((node) => node.id);
    const texts = orphans({}).filter((id) => !id.endsWith('.svg'));
    expect(texts.length).toBeGreaterThan(1);
    // Only links to assets are left out: what links to a text is known, and what links to an image is not.
    expect(orphans({ partial: true, textsLeftOut: false })).toEqual(texts);
    expect(orphans({ partial: true, textsLeftOut: true })).toEqual([]);
    expect(orphans({ partial: true })).toEqual([]);
    expect(orphans({ partial: true, textsLeftOut: false, textsUnread: true })).toEqual([]);
  });
});

describe('textMapOf', () => {
  it('draws the 60 texts and the one that is missing of a brain with 5,000 images, and no image', () => {
    const brain = imageBrain();
    expect(brain.nodes).toHaveLength(5060);
    const whole = buildBrainMap({ brain, now: NOW });
    const texts = textMapOf(whole);
    expect(texts.nodes.filter((node) => node.kind !== MISSING)).toHaveLength(60);
    expect(texts.nodes.filter((node) => node.kind === MISSING).map((node) => node.id)).toEqual(['knowledge/gone.md']);
    expect(layoutBrain(texts).size).toBe(61);
    expect(brainStats({ brain, map: texts })).toMatchObject({ files: 60, links: 61, broken: 2, orphans: 0, stale: 0 });
    expect(emphasised({ map: texts, selected: null, term: '', highlights: ['broken'] })).toEqual(
      new Set(['knowledge/n1.md', 'knowledge/n2.md', 'knowledge/gone.md']),
    );
    expect(emphasised({ map: texts, selected: null, term: 'photo', highlights: [] })).toEqual(new Set());
  });

  it('keeps a Markdown file of the assets folder, in the column and the kind of the knowledge, also a missing one', () => {
    expect(map.nodes.map((node) => [node.id, node.kind]).filter(([id]) => id?.startsWith('assets/'))).toEqual([
      ['assets/brand/colors.md', 'knowledge'],
      ['assets/copy/ads-in-use.md', MISSING],
    ]);
  });

  it('has no image that every session loads', () => {
    const brain = {
      ...TEST_BRAIN,
      nodes: [brainNode({ id: 'CLAUDE.md', kind: 'core' }), brainNode({ id: 'assets/logo.svg', kind: 'core' })],
      edges: [{ from: 'CLAUDE.md', to: 'assets/logo.svg', kind: 'imports' as const, broken: false }],
    };
    expect(textMapOf(buildBrainMap({ brain, now: NOW }))).toMatchObject({ nodes: [{ id: 'CLAUDE.md' }], edges: [] });
  });

  it('is empty for a brain with only images, and for an empty one', () => {
    for (const nodes of [TEST_BRAIN.nodes.filter((node) => node.id.endsWith('.svg')), []]) {
      const brain = { ...TEST_BRAIN, nodes, edges: [] };
      const texts = textMapOf(buildBrainMap({ brain, now: NOW }));
      expect(texts).toMatchObject({ nodes: [], edges: [] });
      expect(layoutBrain(texts).size).toBe(0);
      expect(brainStats({ brain, map: texts })).toMatchObject({ files: 0, links: 0, orphans: 0, broken: 0 });
    }
  });

  it('knows its own numbers when only assets are left out', () => {
    const left = (more: object) => textMapOf(buildBrainMap({ brain: { ...TEST_BRAIN, partial: true, ...more }, now: NOW })).leftOut;
    expect(left({ textsLeftOut: false })).toBe(false);
    expect(left({ textsLeftOut: true })).toBe(true);
    // A service that does not say it.
    expect(left({})).toBe(true);
  });
});

describe('brainStats', () => {
  it('counts files without jobs, every link, the broken ones and the open questions, and warns near the cap', () => {
    expect(brainStats({ brain: TEST_BRAIN, map })).toEqual({
      leftOut: false,
      brokenLeftOut: false,
      files: 5,
      links: 6,
      broken: 1,
      openQuestions: 2,
      orphans: 0,
      stale: 2,
      alwaysLoaded: { bytes: 33000, cap: 36000, nearCap: true },
    });
    expect(brainStats({ brain: { ...TEST_BRAIN, alwaysLoaded: { bytes: 18000, cap: 36000 } }, map }).alwaysLoaded.nearCap).toBe(false);
  });
});

describe('filterByKind', () => {
  it('keeps every node while no kind is picked', () => {
    expect(filterByKind({ map, kinds: [] })).toBe(map);
  });

  it('drops the other kinds and their links, keeping a missing target of a node it keeps', () => {
    const knowledge = filterByKind({ map, kinds: ['knowledge'] });
    expect(knowledge.nodes.map((node) => node.id)).toEqual([
      'knowledge/business/icp.md',
      'assets/brand/colors.md',
      'assets/copy/ads-in-use.md',
    ]);
    expect(knowledge.edges).toEqual(TEST_BRAIN.edges.filter((edge) => edge.from === 'knowledge/business/icp.md'));
  });
});

describe('emphasised', () => {
  it('shows everything while nothing narrows the view', () => {
    expect(emphasised({ map, selected: null, term: '  ', highlights: [] })).toBeNull();
  });

  it('keeps a picked node and its neighbours on both sides', () => {
    expect(emphasised({ map, selected: 'knowledge/business/icp.md', term: '', highlights: [] })).toEqual(
      new Set([
        'knowledge/business/icp.md',
        'CLAUDE.md',
        '.claude/skills/ad-copy/SKILL.md',
        'assets/brand/colors.md',
        'assets/copy/ads-in-use.md',
      ]),
    );
  });

  it('matches the search on title, group or path, and every highlight that is on', () => {
    expect(emphasised({ map, selected: null, term: 'brand', highlights: [] })).toEqual(new Set(['assets/brand/colors.md']));
    expect(emphasised({ map, selected: null, term: '', highlights: ['stale'] })).toEqual(
      new Set(['CLAUDE.md', 'knowledge/products/gravel-bikes.md']),
    );
    expect(emphasised({ map, selected: null, term: '', highlights: ['questions', 'broken'] })).toEqual(
      new Set(['knowledge/business/icp.md']),
    );
    expect(emphasised({ map, selected: null, term: 'brand', highlights: ['orphans'] })).toEqual(new Set());
  });
});

describe('layoutBrain', () => {
  it('puts each kind in its own column, left to right from jobs to products', () => {
    const positions = layoutBrain(map);
    const x = (id: string) => positions.get(id)?.x ?? Number.NaN;
    expect(x('job/proposals')).toBeLessThan(x('.claude/skills/ad-copy/SKILL.md'));
    expect(x('.claude/skills/ad-copy/SKILL.md')).toBeLessThan(x('CLAUDE.md'));
    expect(x('CLAUDE.md')).toBeLessThan(x('knowledge/business/icp.md'));
    expect(x('knowledge/business/icp.md')).toBeLessThan(x('knowledge/products/gravel-bikes.md'));
    expect(x('assets/brand/colors.md')).toBe(x('knowledge/business/icp.md'));
    expect(x('assets/copy/ads-in-use.md')).toBe(x('knowledge/business/icp.md'));
  });

  it('never stacks two nodes of a column on top of each other', () => {
    const positions = [...layoutBrain(map).values()];
    for (const a of positions) {
      for (const b of positions) {
        if (a !== b && a.x === b.x) expect(Math.abs(a.y - b.y)).toBeGreaterThanOrEqual(NODE_HEIGHT);
      }
    }
  });

  it('orders a column after its neighbours, so parallel links do not cross', () => {
    const skill = (id: string) => brainNode({ id, kind: 'skill' });
    const note = (id: string) => brainNode({ id, kind: 'knowledge' });
    const crossed: BrainMap = buildBrainMap({
      brain: {
        ...TEST_BRAIN,
        nodes: [skill('s-a'), skill('s-b'), skill('s-c'), note('a-c'), note('a-a'), note('a-b')],
        edges: [
          { from: 's-a', to: 'a-a', kind: 'mentions', broken: false },
          { from: 's-b', to: 'a-b', kind: 'mentions', broken: false },
          { from: 's-c', to: 'a-c', kind: 'mentions', broken: false },
        ],
      },
      now: NOW,
    });
    const positions = layoutBrain(crossed);
    const order = (ids: string[]) =>
      [...ids].sort((a, b) => (positions.get(a)?.y ?? 0) - (positions.get(b)?.y ?? 0)).map((id) => id.slice(2));
    expect(order(['a-a', 'a-b', 'a-c'])).toEqual(order(['s-a', 's-b', 's-c']));
  });

  it('places a very large brain at once, each column by group and title', () => {
    const nodes = Array.from({ length: 5000 }, (_, i) =>
      brainNode({ id: `n${i}`, kind: i % 2 ? 'skill' : 'knowledge', title: `T${9999 - i}` }),
    );
    const edges = Array.from({ length: 20_000 }, (_, i) => ({
      from: `n${i % 5000}`,
      to: `n${(i * 7919 + 1) % 5000}`,
      kind: 'mentions' as const,
      broken: false,
    }));
    const started = performance.now();
    const positions = layoutBrain(buildBrainMap({ brain: { ...TEST_BRAIN, nodes, edges }, now: NOW }));
    expect(performance.now() - started).toBeLessThan(3000);
    expect(positions.size).toBe(5000);
    // The title of n4998 comes before the one of n0.
    expect(positions.get('n4998')?.y).toBeLessThan(positions.get('n0')?.y ?? 0);
  });
});

describe('the demo brain', () => {
  const brain = brainSchema.parse(demoBrain);

  it('has a file of every kind and something for every highlight to show', () => {
    const stats = brainStats({ brain, map: textMapOf(buildBrainMap({ brain, now: new Date('2026-12-14T12:00:00Z') })) });

    expect(new Set(brain.nodes.map((node) => node.kind))).toEqual(new Set([...KIND_ORDER, 'asset']));
    for (const count of [stats.stale, stats.openQuestions, stats.orphans, stats.broken]) expect(count).toBeGreaterThan(0);
  });

  it('marks exactly the links to a file that does not exist as broken', () => {
    const ids = new Set(brain.nodes.map((node) => node.id));

    for (const edge of brain.edges) expect([edge.to, edge.broken]).toEqual([edge.to, !ids.has(edge.to)]);
  });
});
