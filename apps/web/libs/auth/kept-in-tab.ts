/**
 * What a person typed, kept in this tab under their user id. The session can end by itself, and the next person who signs in in this tab
 * can be another one: they do not get it, and it is deleted. The same person gets it back.
 */
export function keepInTab(key: string, userId: string | null, value: unknown): void {
  if (!userId) return;
  try {
    sessionStorage.setItem(key, JSON.stringify({ userId, value }));
  } catch {
    // A browser that stores nothing: the text still stays while the page is open.
  }
}

/** The kept value of this person, or null. One of another person, or one that a version before kept with no person, is deleted. */
export function keptInTab(key: string, userId: string | null): unknown {
  try {
    const kept = JSON.parse(sessionStorage.getItem(key) ?? 'null') as { userId?: unknown; value?: unknown } | null;
    if (userId && kept?.userId === userId) return kept.value ?? null;
  } catch {
    // Not a value of this version, or no storage.
  }
  forgetInTab(key);
  return null;
}

export function forgetInTab(key: string): void {
  try {
    sessionStorage.removeItem(key);
  } catch {
    // Nothing was stored.
  }
}
