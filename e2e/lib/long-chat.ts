import { expect, type Locator, type Page } from '@playwright/test';

import { CHAT_TITLE, seedChatEvents, seedSetupDone } from './seed';

/**
 * A chat in which each column is longer than the window: many chats in the list, a long thread with tool steps, and staged ad changes with
 * new ads and many values. Every name, id and number is made up. The staged changes are put in the answer to the browser: no ad account
 * and no Zernio is asked.
 */

const ACCOUNT = {
  platform: 'facebook',
  adAccountId: 'act_2000000002',
  adAccountName: 'Example Social',
  adAccountCurrency: 'USD',
  targetBudgetType: null,
  createdAt: '2026-10-11T09:10:00.000Z',
};
const campaign = { id: '21001', name: 'Prospecting', status: 'active' };
const adGroup = { id: '22001', name: 'Founders', status: 'active' };
const set = (field: string, after: unknown) => ({ field, before: null, after, beforeAvailable: false });
const edit = (field: string, before: unknown, after: unknown) => ({ field, before, after, beforeAvailable: true });

const TWO_ADS = [
  {
    name: 'Phone in hand',
    headline: 'Receipts, sorted',
    body: 'You lose one receipt in ten.\nExample Co finds it, reads it and files it.',
    callToAction: 'SIGN_UP',
    linkUrl: 'https://www.example.com/receipts',
  },
  {
    name: 'Friday routine',
    headline: 'Close the month in an hour',
    body: 'A founder shows her Friday routine.',
    callToAction: 'LEARN_MORE',
    linkUrl: 'https://www.example.com/month',
  },
];
/** A staged change that makes these ads; `index` is in its id. */
export const newAd = (index: number, name: string, creatives: Record<string, unknown>[] = TWO_ADS) => ({
  ...ACCOUNT,
  id: `${index}`.padStart(24, 'a'),
  type: 'ad_create',
  level: 'ad',
  creates: true,
  targetId: null,
  targetName: name,
  campaign,
  adGroup,
  ad: { id: null, name, status: null },
  diff: [set('name', name), set('adSetId', adGroup.id), set('creatives', creatives)],
});
const edited = (index: number) => ({
  ...ACCOUNT,
  id: `${index}`.padStart(24, 'b'),
  type: 'ad_set_update',
  level: 'ad_group',
  creates: false,
  targetId: adGroup.id,
  targetName: adGroup.name,
  targetBudgetType: 'daily',
  campaign,
  adGroup,
  ad: null,
  diff: [
    edit('budget.amount', 10 + index, 20 + index),
    edit('targeting.ageMin', 18, 25),
    edit('targeting.countries', ['US'], ['US', 'CA', 'MX']),
    edit('targeting.languages', ['en'], ['en', 'es']),
  ],
});
const CHANGES = [
  newAd(1, 'Receipts launch'),
  newAd(2, 'Friday routine'),
  newAd(3, 'Year end'),
  ...Array.from({ length: 6 }, (_, index) => edited(index + 1)),
];

const events = (): [type: string, payload: Record<string, unknown>][] => [
  [
    'session.init',
    {
      model: 'claude-opus-5-6',
      mcpServers: [{ name: 'zernio', status: 'connected' }],
      tools: ['mcp__madison__render_chart', 'mcp__madison__propose_rule'],
    },
  ],
  ...Array.from({ length: 12 }, (_, turn): [string, Record<string, unknown>][] => [
    ['user.message', { messageId: `question-${turn}`, text: turn === 0 ? CHAT_TITLE : `And what changed in week ${turn}?` }],
    [
      'assistant.message',
      {
        messageId: `answer-${turn}`,
        content: [
          { type: 'tool_use', id: `tool-${turn}`, name: 'Read', input: { file_path: 'knowledge/goals.md' } },
          {
            type: 'text',
            text: `Week ${turn}: the clicks cost 4% more.\n\n- Example Brand Search: 5% more\n- Example Retargeting: the same\n- Example Shopping: 3% less`,
          },
        ],
      },
    ],
    ['tool.result', { toolUseId: `tool-${turn}`, isError: false, content: 'The target is $25 for each booked repair.\n'.repeat(30) }],
    ['turn.completed', { status: 'success', durationMs: 14_000 }],
  ]).flat(),
];

/** Makes the chat with the app, among 40 others, and gives its id. The page must be logged in. */
export async function longChat(page: Page): Promise<string> {
  seedSetupDone();
  const session = await page.evaluate(async (title) => {
    const make = async (title: string) => {
      const response = await fetch('/api/chat/sessions', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ title }),
      });
      if (!response.ok) throw new Error(`creating the chat failed: ${response.status}`);
      return ((await response.json()) as { session: { id: string } }).session.id;
    };
    for (let index = 1; index <= 40; index += 1) await make(`Example chat ${index}`);
    return make(title);
  }, CHAT_TITLE);
  seedChatEvents(session, events());
  await stageChanges(page, session, CHANGES);
  return session;
}

/** Puts these staged changes in the place of the others. */
export const stageChanges = (page: Page, session: string, changes: unknown[]) =>
  page.route(`**/api/chat/sessions/${session}/ad-changes`, (route) => route.fulfill({ json: { changes, canDecide: true } }));

/** Puts one staged change with these new ads in the place of the others. */
export const stageAds = (page: Page, session: string, creatives: Record<string, unknown>[]) =>
  stageChanges(page, session, [newAd(1, 'Receipts launch', creatives)]);

/** Opens the chat and waits until its thread, its staged changes and its tools row are there. */
export async function openLongChat(page: Page, session: string): Promise<void> {
  await page.goto(`/chat?conversation=${session}`);
  await expect(page.getByText('Week 11: the clicks cost 4% more.')).toBeVisible({ timeout: 60_000 });
  await expect(page.getByLabel(/^1\/1 MCPs connected/)).toBeVisible();
  // From 1280 px the changes are beside the thread. In a smaller window a line over the message opens them.
  const changes =
    (page.viewportSize()?.width ?? 0) >= 1280
      ? page.getByRole('complementary', { name: 'Changes', exact: true }).getByText('Receipts launch').filter({ visible: true }).first()
      : page.getByRole('region', { name: 'Waiting for approval' });
  await expect(changes).toBeVisible({ timeout: 60_000 });
}

/** The columns of the chat page that scroll, each at its own scroll area. */
export const columnsOf = (page: Page): Record<'chats' | 'thread' | 'changes', Locator> => ({
  chats: page.getByRole('complementary', { name: 'Conversations' }).locator('ul').first(),
  thread: page.getByRole('log', { name: 'Messages' }).locator(':scope > div').first(),
  changes: page.getByRole('complementary', { name: 'Changes', exact: true }).getByRole('tabpanel'),
});

/**
 * The elements below `root` that do not scroll with their area: the area is not the place that they are positioned from, so they stay
 * where they are when it scrolls, and count for the height of what is around it. Each as a line: the element, its area, and how far its
 * lower edge is below the page.
 */
export const outsideTheirArea = (page: Page, root = '#app-content'): Promise<string[]> =>
  page.evaluate((selector) => {
    const content = document.querySelector(selector);
    if (!content) throw new Error(`the page has no ${selector}`);
    const name = (element: Element | null) => {
      if (!element) return 'the document';
      const role = element.getAttribute('role');
      const label = element.getAttribute('aria-label');
      return `${element.tagName.toLowerCase()}${element.id ? `#${element.id}` : ''}${role ? `[role=${role}]` : ''}${label ? `[${label}]` : ''}`;
    };
    const areaOf = (element: Element) => {
      for (let up = element.parentElement; up; up = up.parentElement) {
        if (up === content) return up;
        if (/auto|scroll/.test(getComputedStyle(up).overflowY)) return up;
      }
      return content;
    };
    const lowest = content.getBoundingClientRect().bottom;
    return [...content.querySelectorAll<HTMLElement>('*')].flatMap((element) => {
      if (getComputedStyle(element).position !== 'absolute' || !element.offsetParent) return [];
      const area = areaOf(element);
      if (area.contains(element.offsetParent)) return [];
      const below = Math.round(element.getBoundingClientRect().bottom - lowest);
      const text = (element.textContent ?? '').trim().slice(0, 30);
      return [
        `${name(element)} "${text}" in ${name(element.parentElement)}, area ${name(area)}, positioned from ${name(element.offsetParent)}, ${below}px below the page`,
      ];
    });
  }, root);

const missed = (index: number, prompt: string) => ({
  id: `follow-up-${index}`,
  name: 'Follow-up',
  prompt,
  userEmail: 'owner@example.com',
  createdAt: '2026-10-11T09:10:00.000Z',
  updatedAt: '2026-10-11T09:10:00.000Z',
  kind: 'followup',
  scope: null,
  schedule: { at: '2026-10-12T09:00:00.000Z' },
  thread: 'same',
  threadSessionId: null,
  enabled: false,
  nextRunAt: null,
  lastRunAt: null,
  lastSessionId: null,
  lastError: null,
});

/** Makes what stands below the thread higher than a low window: three follow-ups that did not run, over a long draft. */
export async function fillBelowThread(page: Page, session: string): Promise<void> {
  const items = ['Did the cost of a click fall?', 'Did the new ads get clicks?', 'Did the budget last for the week?'].map((prompt, index) =>
    missed(index + 1, prompt),
  );
  await page.route(`**/api/chat/sessions/${session}/followups`, (route) =>
    route.request().method() === 'GET' ? route.fulfill({ json: { items } }) : route.fallback(),
  );
  await openLongChat(page, session);
  await expect(page.getByText('Did the budget last for the week?')).toBeAttached();
  await page.getByRole('textbox', { name: 'Message Madison' }).fill('A long message that fills the box. '.repeat(40));
}
