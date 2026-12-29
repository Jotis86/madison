import { expect, test, type Page } from '@playwright/test';

import { usual } from '../lib/fake';
import { columnsOf, fillBelowThread, longChat, openLongChat, outsideTheirArea } from '../lib/long-chat';
import { freshMadison } from '../lib/stack';
import { expectNoSideScroll, signedIn } from '../lib/ui';

/** The chat page with long columns: the page itself never scrolls, and the tools under the message fit the width of their column. */

const TALL = 900;

let page: Page;
let session = '';

test.beforeAll(async ({ browser }) => {
  await freshMadison(usual());
  page = await (await browser.newContext({ viewport: { width: 1440, height: TALL } })).newPage();
  await signedIn(page);
  session = await longChat(page);
});
test.afterAll(async () => {
  await page.context().close();
});

/** How far the page can scroll, and where it is now. */
const pageScroll = () =>
  page.locator('#app-content').evaluate((content) => ({ room: content.scrollHeight - content.clientHeight, top: content.scrollTop }));

for (const width of [1280, 1440])
  test(`only the columns of the chat scroll, at ${width} px`, async () => {
    await page.setViewportSize({ width, height: TALL });
    await openLongChat(page, session);
    const columns = columnsOf(page);
    const room = async (column: keyof typeof columns) => columns[column].evaluate((element) => element.scrollHeight - element.clientHeight);
    // Each column is longer than the window: without this the test proves nothing.
    for (const column of ['chats', 'thread', 'changes'] as const)
      await expect.poll(() => room(column), { message: `${column} is not long` }).toBeGreaterThan(100);

    const outside = await outsideTheirArea(page);
    if (outside.length > 0) console.log(`outside their scroll area at ${width} px:\n${outside.join('\n')}`);
    // Soft: a page that scrolls shows here each way in which it does.
    expect.soft(outside).toEqual([]);
    expect.soft(await pageScroll()).toEqual({ room: 0, top: 0 });

    for (const column of ['chats', 'thread', 'changes'] as const) {
      const place = columns[column];
      const top = () => place.evaluate((element) => element.scrollTop);
      await place.evaluate((element) => element.scrollTo({ top: 0, behavior: 'instant' }));
      await place.hover();
      await page.mouse.wheel(0, 300);
      await expect.poll(top, { message: `${column} does not scroll` }).toBeGreaterThan(0);
      // To the end and further: what is left of the wheel does not go to the page.
      for (let turn = 0; turn < 12; turn += 1) await page.mouse.wheel(0, 4_000);
      await page.waitForTimeout(300);
      expect.soft((await pageScroll()).top, `the wheel over ${column} scrolls the page`).toBe(0);
      await place.evaluate((element) => {
        const last = [...element.querySelectorAll<HTMLElement>('button, a[href], input, [tabindex="0"]')]
          .filter((one) => one.offsetParent)
          .at(-1);
        if (!last) throw new Error('the column has nothing to focus');
        last.focus();
      });
      expect.soft((await pageScroll()).top, `the focus in ${column} scrolls the page`).toBe(0);
    }
  });

/** The parts of the tools row, by the names that a screen reader hears, from the left to the right. */
const PARTS = [
  ['button', 'Add assets'],
  ['button', 'Plan'],
  ['button', 'Follow up'],
  ['button', /^2 custom tools: /],
  ['button', /^Model: /],
  ['button', 'Send'],
] as const;

// `changes`: the width that a person gave the panel of the changes. The widest one leaves the thread its smallest width.
for (const { width, changes, words } of [
  { width: 1440, changes: null, words: true },
  { width: 1440, changes: 800, words: false },
  { width: 1280, changes: null, words: false },
  { width: 1180, changes: null, words: true },
  { width: 1024, changes: null, words: false },
  { width: 640, changes: null, words: false },
  { width: 390, changes: null, words: false },
  { width: 360, changes: null, words: false },
])
  test(`the tools row fits its column at ${width} px${changes ? `, with the changes at ${changes} px` : ''}`, async () => {
    await page.setViewportSize({ width, height: TALL });
    await page.evaluate((value) => {
      if (value) localStorage.setItem('madison.chat.staged-width', String(value));
      else localStorage.removeItem('madison.chat.staged-width');
    }, changes);
    await openLongChat(page, session);
    const send = page.getByRole('button', { name: 'Send', exact: true });
    const row = send.locator('xpath=ancestor::*[@role="group"][1]');
    for (const [role, name] of PARTS) await expect(row.getByRole(role, { name, exact: true })).toBeVisible();
    await expect(row.getByLabel(/^1\/1 MCPs connected/)).toBeVisible();

    const { box, parts } = await row.evaluate((element) => {
      const edges = (one: Element) => {
        const { left, right, top, bottom } = one.getBoundingClientRect();
        return { left, right, top, bottom };
      };
      const shown = [...element.children].flatMap((side) => [...side.children]).filter((one) => one.getBoundingClientRect().width > 0);
      return {
        box: edges(element),
        // What a part holds can be wider than the part itself.
        parts: shown.map((one) => {
          // A word that is hidden has no size, and its edges are 0.
          const all = [one, ...one.querySelectorAll('*')]
            .filter((inner) => getComputedStyle(inner).position !== 'absolute' && inner.getBoundingClientRect().width > 0)
            .map(edges);
          return {
            name: one.getAttribute('aria-label') ?? one.textContent ?? '',
            left: Math.min(...all.map(({ left }) => left)),
            right: Math.max(...all.map(({ right }) => right)),
            top: Math.min(...all.map(({ top }) => top)),
            bottom: Math.max(...all.map(({ bottom }) => bottom)),
          };
        }),
      };
    });
    const over = parts.flatMap((one, at) =>
      parts
        .slice(at + 1)
        .filter(
          (two) => one.left < two.right - 0.5 && two.left < one.right - 0.5 && one.top < two.bottom - 0.5 && two.top < one.bottom - 0.5,
        )
        .map((two) => `${one.name} lies on ${two.name}`),
    );
    expect.soft(over).toEqual([]);
    expect.soft(parts.filter(({ left, right }) => left < box.left - 0.5 || right > box.right + 0.5).map(({ name }) => name)).toEqual([]);
    // One line. In the column of a phone two, so that the name of the model has room.
    const lines: number[] = [];
    for (const { top, bottom } of [...parts].sort((one, two) => one.top - two.top))
      if (lines.length === 0 || top >= lines[lines.length - 1]! - 0.5) lines.push(bottom);
    expect
      .soft(lines.length, `the lines of a row of ${Math.round(box.right - box.left)} px`)
      .toBeLessThanOrEqual(box.right - box.left < 480 ? 2 : 1);
    const model = await row
      .getByRole('button', { name: /^Model: / })
      .evaluate((one) => one.querySelector('span.truncate')!.getBoundingClientRect().width);
    expect.soft(model, 'the name of the model').toBeGreaterThan(30);
    // Room for the words: they are there. No room: the icons alone.
    const plan = await row.getByText('Plan', { exact: true }).evaluate((word) => word.getBoundingClientRect().width);
    expect.soft(plan > 5, 'the button Plan shows its word').toBe(words);
    await expectNoSideScroll(page);
  });

test('the changes in the drawer of a small window scroll there, and the page does not', async () => {
  await page.setViewportSize({ width: 1180, height: 700 });
  await openLongChat(page, session);
  await page.getByRole('region', { name: 'Waiting for approval' }).getByRole('button', { name: 'Review' }).click();
  const list = page.getByRole('dialog').getByRole('tabpanel');
  await expect(list.getByText('Receipts launch').filter({ visible: true }).first()).toBeVisible();
  await list.hover();
  await page.mouse.wheel(0, 600);
  await expect.poll(() => list.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
  expect(await pageScroll()).toEqual({ room: 0, top: 0 });
});

// The last test: it sends the message.
test('in a low window the message box stays in reach, with the wheel and with the keyboard', async () => {
  await page.setViewportSize({ width: 844, height: 390 });
  await fillBelowThread(page, session);
  const field = page.getByRole('textbox', { name: 'Message Madison' });
  const send = page.getByRole('button', { name: 'Send', exact: true });
  const late = page.getByText('Did the cost of a click fall?');
  expect(await pageScroll()).toEqual({ room: 0, top: 0 });

  // From the top of the block, where the button is not in sight: without this the test proves nothing.
  await late.scrollIntoViewIfNeeded();
  await expect(send).not.toBeInViewport();
  await late.hover();
  for (let turn = 0; turn < 6; turn += 1) await page.mouse.wheel(0, 300);
  await expect(send).toBeInViewport({ ratio: 1 });

  await late.scrollIntoViewIfNeeded();
  await expect(send).not.toBeInViewport();
  await field.focus();
  for (let turn = 0; turn < 15 && !(await send.evaluate((element) => element === document.activeElement)); turn += 1)
    await page.keyboard.press('Tab');
  await expect(send).toBeFocused();
  await expect(send).toBeInViewport({ ratio: 1 });
  expect(await pageScroll()).toEqual({ room: 0, top: 0 });

  // With the mouse itself: a click of the test tool would bring the button into sight first.
  const box = await send.boundingBox();
  if (!box) throw new Error('the button Send has no place');
  const sent = page.waitForRequest((request) => request.method() === 'POST' && request.url().endsWith(`/sessions/${session}/messages`));
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await sent;
});
