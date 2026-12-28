// @vitest-environment jsdom
import { beforeAll, expect, it, vi } from 'vitest';
import { render } from '@testing-library/react';
import { buildBrainMap, textMapOf } from './brain-graph';
import { BrainCanvas } from './BrainCanvas';
import { NOW, TEST_BRAIN } from './test-brain';

beforeAll(() => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
});

it('draws a node for each text, no picture, and no kind for the assets', () => {
  const map = textMapOf(buildBrainMap({ brain: TEST_BRAIN, now: NOW }));
  const { container } = render(<BrainCanvas map={map} emphasis={null} selected={null} focus={null} onSelect={vi.fn()} />);
  expect(container.querySelectorAll('.react-flow__node')).toHaveLength(map.nodes.length);
  expect(container.querySelectorAll('img')).toHaveLength(0);
  expect(container.textContent).not.toMatch(/Assets|Old logo/);
});
