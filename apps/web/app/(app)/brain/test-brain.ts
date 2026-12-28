import type { Brain, BrainNode } from '@madison/core/madison/brain/contract';

export const NOW = new Date('2026-11-10T12:00:00Z');

export function brainNode(overrides: Partial<BrainNode> & Pick<BrainNode, 'id' | 'kind'>): BrainNode {
  return {
    title: overrides.id,
    description: '',
    group: '',
    ref: null,
    bytes: 1200,
    updated: '2026-11-01',
    lastCommit: { sha: 'abc123', date: '2026-11-01T09:00:00Z', subject: 'knowledge: first pass' },
    openQuestions: [],
    learnings: [],
    ...overrides,
  };
}

/** A small brain with one of everything the map flags: a stale file, an orphan, open questions, learnings and a broken link. */
export const TEST_BRAIN: Brain = {
  head: { sha: 'abc123', date: '2026-11-10T08:00:00Z' },
  alwaysLoaded: { bytes: 33000, cap: 36000 },
  starter: false,
  nodes: [
    brainNode({
      id: 'CLAUDE.md',
      kind: 'core',
      title: 'Master prompt',
      group: 'Core',
      updated: null,
      lastCommit: { sha: 'c1', date: '2026-09-01T10:00:00Z', subject: 'core: first prompt' },
    }),
    brainNode({ id: 'job/proposals', kind: 'job', title: 'Proposals', group: 'Jobs', updated: null, lastCommit: null }),
    brainNode({ id: '.claude/skills/ad-copy/SKILL.md', kind: 'skill', title: 'Ad copy', group: 'Write', ref: 'skills/ad-copy' }),
    brainNode({
      id: 'knowledge/business/icp.md',
      kind: 'knowledge',
      title: 'Ideal customer',
      description: 'Who buys Acme bikes.',
      group: 'Business',
      ref: 'knowledge/business/icp.md',
      openQuestions: ['Do bike clubs count?', 'Which market comes first?'],
      learnings: [{ date: '2026-11-10', who: 'Robin', learning: 'Bike clubs are not a target.', kind: 'audience' }],
    }),
    brainNode({
      id: 'knowledge/products/gravel-bikes.md',
      kind: 'product',
      title: 'Gravel bikes',
      group: 'Products',
      ref: 'products/gravel-bikes',
      updated: '2026-09-15',
    }),
    brainNode({ id: 'assets/brand/colors.md', kind: 'asset', title: 'Colours', group: 'Brand', ref: 'assets/brand/colors.md' }),
    brainNode({ id: 'assets/brand/old-logo.svg', kind: 'asset', title: 'Old logo', group: 'Brand', ref: 'assets/brand/old-logo.svg' }),
  ],
  edges: [
    { from: 'CLAUDE.md', to: 'knowledge/business/icp.md', kind: 'imports', broken: false },
    { from: 'job/proposals', to: '.claude/skills/ad-copy/SKILL.md', kind: 'reads', broken: false },
    { from: 'job/proposals', to: 'knowledge/products/gravel-bikes.md', kind: 'writes', broken: false },
    { from: '.claude/skills/ad-copy/SKILL.md', to: 'knowledge/business/icp.md', kind: 'mentions', broken: false },
    { from: 'knowledge/business/icp.md', to: 'assets/brand/colors.md', kind: 'mentions', broken: false },
    { from: 'knowledge/business/icp.md', to: 'assets/copy/ads-in-use.md', kind: 'mentions', broken: true },
  ],
};

/** A made-up company with very many images: 60 texts in a ring, 5,000 images of which the first text uses 67, a broken link to an image and one to a text. */
export function imageBrain(): Brain {
  const text = (i: number) => `knowledge/n${i}.md`;
  const image = (i: number) => `assets/photos/photo-${i}.png`;
  const link = (from: string, to: string, broken = false) => ({ from, to, kind: 'mentions' as const, broken });
  return {
    ...TEST_BRAIN,
    nodes: [
      ...Array.from({ length: 60 }, (_, i) => brainNode({ id: text(i), kind: 'knowledge', title: `Note ${i}`, updated: '2026-11-10' })),
      ...Array.from({ length: 5000 }, (_, i) => brainNode({ id: image(i), kind: 'asset', title: `Photo ${i}` })),
    ],
    edges: [
      ...Array.from({ length: 59 }, (_, i) => link(text(i), text(i + 1))),
      link(text(59), text(0)),
      ...Array.from({ length: 67 }, (_, i) => link(text(0), image(i))),
      link(text(1), 'assets/photos/gone.png', true),
      link(text(2), 'knowledge/gone.md', true),
    ],
  };
}
