'use client';

import { createContext, type ReactNode, useContext } from 'react';

const ViewerContext = createContext<string | null>(null);

/** The user id of the signed-in person, for all pages of the app. */
export function ViewerProvider({ userId, children }: { userId: string; children: ReactNode }) {
  return <ViewerContext value={userId}>{children}</ViewerContext>;
}

/** The user id of the signed-in person; null outside the app's pages. */
export const useViewerId = (): string | null => useContext(ViewerContext);
