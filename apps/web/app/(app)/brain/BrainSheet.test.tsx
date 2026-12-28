// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { buildBrainMap } from './brain-graph';
import { liveAssetFile } from './brain-assets';
import { BrainSheet } from './BrainSheet';
import { imageBrain, NOW, TEST_BRAIN } from './test-brain';

const map = buildBrainMap({ brain: TEST_BRAIN, now: NOW });

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const show = (selected: string, on = map, texts = true) =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <BrainSheet map={on} fileOf={liveAssetFile} texts={texts} selected={selected} onSelect={vi.fn()} onAsk={vi.fn()} />
    </QueryClientProvider>,
  );

describe('BrainSheet', () => {
  it('shows the file, its open questions, what staff taught Madison in it, and its links both ways', () => {
    render(<BrainSheet map={map} fileOf={liveAssetFile} selected="knowledge/business/icp.md" onSelect={vi.fn()} onAsk={vi.fn()} />);
    const sheet = within(screen.getByRole('dialog'));

    expect(sheet.getByText('Ideal customer')).toBeTruthy();
    expect(sheet.getByText('Who buys Acme bikes.')).toBeTruthy();
    expect(sheet.getByText('knowledge/business/icp.md')).toBeTruthy();
    expect(sheet.getByText('Do bike clubs count?')).toBeTruthy();
    expect(sheet.getByText('Bike clubs are not a target.')).toBeTruthy();
    expect(sheet.getByText(/Robin/)).toBeTruthy();
    expect(sheet.getByRole('button', { name: /Master prompt/ })).toBeTruthy();
    expect(sheet.getByRole('button', { name: /ads-in-use\.md.*Broken/ })).toBeTruthy();
  });

  it('jumps to a linked file and asks Madison about this one by its @ token', async () => {
    const onSelect = vi.fn();
    const onAsk = vi.fn();
    render(<BrainSheet map={map} fileOf={liveAssetFile} selected="knowledge/business/icp.md" onSelect={onSelect} onAsk={onAsk} />);

    await userEvent.click(screen.getByRole('button', { name: /Colours/ }));
    expect(onSelect).toHaveBeenCalledWith('assets/brand/colors.md');
    await userEvent.click(screen.getByRole('button', { name: 'Ask Madison' }));
    expect(onAsk).toHaveBeenCalledWith(expect.objectContaining({ ref: 'knowledge/business/icp.md' }));
  });

  it('says of nothing that there is none when the map left texts out', () => {
    const nodes = TEST_BRAIN.nodes.map((node) => ({ ...node, openQuestions: [], learnings: [], updated: null }));
    const bare = { ...TEST_BRAIN, nodes, edges: [] };
    const nones = /^None\.$|No open questions|Nothing recorded|No date in the file|\(0\)/;
    show('knowledge/business/icp.md', buildBrainMap({ brain: bare, now: NOW }));
    expect(screen.getAllByText(nones).length).toBeGreaterThan(4);
    cleanup();
    show('knowledge/business/icp.md', buildBrainMap({ brain: { ...bare, textsUnread: true }, now: NOW }));
    expect(screen.queryAllByText(nones)).toEqual([]);
    expect(screen.getAllByText('Not known')).toHaveLength(5);
  });

  it("marks one of Madison's own files", () => {
    show('knowledge/business/icp.md');
    expect(screen.queryByText('Madison')).toBeNull();
    cleanup();
    const nodes = TEST_BRAIN.nodes.map((node) => ({ ...node, own: true }));
    show('knowledge/business/icp.md', buildBrainMap({ brain: { ...TEST_BRAIN, nodes }, now: NOW }));
    expect(screen.getByText('Madison')).toBeTruthy();
  });

  it('reads the text of a file in its own tab, asked for only when it opens', async () => {
    const fetchMock = vi.fn<typeof fetch>(async () =>
      Response.json({ kind: 'text', path: 'x', size: 9, markdown: true, content: '---\ntitle: ICP\n---\nClubs buy bikes.' }),
    );
    vi.stubGlobal('fetch', fetchMock);
    show('knowledge/business/icp.md');
    expect(fetchMock).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('tab', { name: 'Text' }));
    expect(await screen.findByText('Clubs buy bikes.')).toBeTruthy();
    expect(fetchMock.mock.calls[0]![0]).toBe('/api/brain/text?path=knowledge%2Fbusiness%2Ficp.md');
    // Read only.
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.queryByRole('button', { name: /Delete|Edit|Save/ })).toBeNull();
  });

  it('says when the text did not load, and has no text for an image, a job, a missing file or the demo', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(null, { status: 404 })),
    );
    show('CLAUDE.md');
    await userEvent.click(screen.getByRole('tab', { name: 'Text' }));
    expect(await screen.findByText(/This file did not load/)).toBeTruthy();
    for (const [id, texts] of [
      ['assets/brand/old-logo.svg', true],
      ['job/proposals', true],
      ['assets/copy/ads-in-use.md', true],
      ['CLAUDE.md', false],
    ] as const) {
      cleanup();
      show(id, map, texts);
      expect(screen.getByRole('dialog')).toBeTruthy();
      expect(screen.queryByRole('tab', { name: 'Text' })).toBeNull();
    }
  });

  it('offers no Ask Madison for a file the chat cannot name', () => {
    render(<BrainSheet map={map} fileOf={liveAssetFile} selected="CLAUDE.md" onSelect={vi.fn()} onAsk={vi.fn()} />);
    expect(screen.getByText('Master prompt')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Ask Madison' })).toBeNull();
  });

  it('shows an image large in an img tag, with its type, what uses it, a download and the chat', async () => {
    const onAsk = vi.fn();
    const clicked = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    render(<BrainSheet map={map} fileOf={liveAssetFile} selected="assets/brand/old-logo.svg" onSelect={vi.fn()} onAsk={onAsk} />);
    const sheet = within(screen.getByRole('dialog'));

    expect(sheet.getByRole('img', { name: 'Old logo' }).getAttribute('src')).toBe('/api/brain/asset?path=assets%2Fbrand%2Fold-logo.svg');
    expect(sheet.getByText('SVG image')).toBeTruthy();
    expect(sheet.getByText('1.2 KB')).toBeTruthy();
    expect(sheet.getAllByRole('heading', { name: 'Used by (0)' })[0]).toBeTruthy();
    expect(sheet.queryByText(/Open questions/)).toBeNull();
    // One fixed backdrop: no switch for it.
    expect(sheet.queryByRole('button', { name: 'Dark' })).toBeNull();
    await userEvent.click(sheet.getByRole('button', { name: 'Use in a chat' }));
    expect(onAsk).toHaveBeenCalledWith(expect.objectContaining({ ref: 'assets/brand/old-logo.svg' }));
    await userEvent.click(sheet.getByRole('button', { name: 'Download' }));
    expect(clicked.mock.contexts[0]).toMatchObject({ download: 'old-logo.svg' });
    clicked.mockRestore();
  });

  it('shows the first 10 of a long list of links, with a button for the others, and closes the list for another file', async () => {
    const many = buildBrainMap({ brain: imageBrain(), now: NOW });
    const { rerender } = render(
      <BrainSheet map={many} fileOf={liveAssetFile} selected="knowledge/n0.md" onSelect={vi.fn()} onAsk={vi.fn()} />,
    );
    const photos = () => screen.getAllByRole('button', { name: /^Photo/ });
    expect(screen.getAllByRole('heading', { name: 'Links to (68)' })[0]).toBeTruthy();
    // The link to the next text is the first one.
    expect(photos()).toHaveLength(9);
    await userEvent.click(screen.getByRole('button', { name: 'Show 58 more' }));
    expect(photos()).toHaveLength(67);
    await userEvent.click(screen.getByRole('button', { name: 'Show less' }));
    expect(photos()).toHaveLength(9);
    await userEvent.click(screen.getByRole('button', { name: 'Show 58 more' }));
    for (const [selected, title] of [
      ['knowledge/n5.md', 'Note 5'],
      ['knowledge/n0.md', 'Note 0'],
    ] as const) {
      rerender(<BrainSheet map={many} fileOf={liveAssetFile} selected={selected} onSelect={vi.fn()} onAsk={vi.fn()} />);
      await screen.findByRole('heading', { name: title });
    }
    expect(photos()).toHaveLength(9);
  });

  it('names a broken link first, also to an image, and the users of an image in the same way', () => {
    const brain = imageBrain();
    const used = Array.from({ length: 30 }, (_, i) => ({
      from: `knowledge/n${i + 10}.md`,
      to: 'assets/photos/photo-0.png',
      kind: 'mentions' as const,
      broken: false,
    }));
    const gone = { from: 'knowledge/n0.md', to: 'assets/photos/lost.png', kind: 'mentions' as const, broken: true };
    const many = buildBrainMap({ brain: { ...brain, edges: [...brain.edges, ...used, gone] }, now: NOW });
    show('knowledge/n0.md', many);
    expect(within(screen.getAllByRole('list').at(-1)!).getAllByRole('button')[0]?.textContent).toMatch(/lost\.png.*Broken/);
    cleanup();
    show('assets/photos/photo-0.png', many);
    expect(screen.getAllByRole('heading', { name: 'Used by (31)' })[0]).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Show 21 more' })).toBeTruthy();
  });

  it('says "Not known" only where a link can be missing, when only links to assets are left out', () => {
    const nodes = TEST_BRAIN.nodes.map((node) => ({ ...node, openQuestions: [], learnings: [] }));
    const cut = buildBrainMap({ brain: { ...TEST_BRAIN, nodes, edges: [], partial: true, textsLeftOut: false }, now: NOW });
    show('knowledge/business/icp.md', cut);
    // The links of the file: one can lead to an image.
    expect(screen.getAllByText('Not known')).toHaveLength(1);
    expect(screen.getAllByRole('heading', { name: 'Links to' })[0]).toBeTruthy();
    expect(screen.getAllByRole('heading', { name: 'Linked from (0)' })[0]).toBeTruthy();
    cleanup();
    show('assets/brand/old-logo.svg', cut);
    expect(screen.getAllByRole('heading', { name: 'Used by' })[0]).toBeTruthy();
    expect(screen.getByText('Not known')).toBeTruthy();
  });

  it('says so when the image does not load', () => {
    render(<BrainSheet map={map} fileOf={liveAssetFile} selected="assets/brand/old-logo.svg" onSelect={vi.fn()} onAsk={vi.fn()} />);
    fireEvent.error(screen.getByRole('img', { name: 'Old logo' }));
    expect(screen.getByText(/did not load/)).toBeTruthy();
  });
});
