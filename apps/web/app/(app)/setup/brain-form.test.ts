// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';

import { forgetTyped, keepTyped, typedBefore } from './brain-form';

afterEach(() => {
  vi.restoreAllMocks();
  sessionStorage.clear();
});

it('gives what a person typed to the same person, also after a reload', () => {
  keepTyped({ brand: 'Dani Bikes', website: 'danibikes.example' }, 'ana');
  for (let time = 0; time < 2; time++) expect(typedBefore('ana')).toEqual({ brand: 'Dani Bikes', website: 'danibikes.example' });
  forgetTyped();
  expect(typedBefore('ana')).toEqual({});
});

it.each(['ben', '', null])('starts with empty fields for another person (%s)', (other) => {
  keepTyped({ brand: 'Dani Bikes' }, 'ana');
  expect(typedBefore(other)).toEqual({});
  expect(sessionStorage.length).toBe(0);
});

it('starts with empty fields when the text was kept with no person', () => {
  keepTyped({ brand: 'Dani Bikes' }, null);
  expect(sessionStorage.length).toBe(0);
  sessionStorage.setItem('madison-brain-form', '{"brand":"Dani Bikes"}');
  expect(typedBefore('ana')).toEqual({});
  expect(sessionStorage.length).toBe(0);
});

it('takes only a text as a field', () => {
  keepTyped({ brand: 3, website: 'danibikes.example' } as never, 'ana');
  expect(typedBefore('ana')).toEqual({ website: 'danibikes.example' });
});

it('works in a browser that stores nothing', () => {
  for (const method of ['getItem', 'setItem', 'removeItem'] as const)
    vi.spyOn(Storage.prototype, method).mockImplementation(() => {
      throw new Error('no storage');
    });
  keepTyped({ brand: 'Dani Bikes' }, 'ana');
  expect(typedBefore('ana')).toEqual({});
  expect(() => forgetTyped()).not.toThrow();
});
