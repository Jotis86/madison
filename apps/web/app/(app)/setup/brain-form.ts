import { forgetInTab, keepInTab, keptInTab } from '@/libs/auth/kept-in-tab';

/** What the person typed, for this tab: it stays when they change the choice, start over or reload the page. No key is in it. */
export type Typed = { brand?: string; website?: string };
const TYPED = 'madison-brain-form';

export function typedBefore(userId: string | null): Typed {
  const { brand, website } = (keptInTab(TYPED, userId) ?? {}) as Record<string, unknown>;
  return { ...(typeof brand === 'string' && { brand }), ...(typeof website === 'string' && { website }) };
}

export const keepTyped = (typed: Typed, userId: string | null): void => keepInTab(TYPED, userId, typed);

/** At sign-out: the next person of this tab, or the next workspace, starts with empty fields. */
export const forgetTyped = (): void => forgetInTab(TYPED);
