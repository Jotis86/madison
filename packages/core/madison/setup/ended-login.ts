import { z } from 'zod';
import { logger } from '@madison/core/logger';
import { getDb } from '../../db';
import type { ZernioApi } from '../../zernio-api';
import type { FacebookCheck } from '../../db/schema/madison-sweeps';
import type { MadisonPlatform } from '../config';
import { findLoginEnded } from '../repositories/sweeps.repository';
import { chosenAccounts } from './setup-access';

/** Where Zernio keeps the time of the last login of a connection. Each login writes it again, also one that keeps the connection's id. */
const LOGGED_IN_AT: Record<MadisonPlatform, 'connectedAt' | 'googleAdsConnectedAt'> = {
  google: 'googleAdsConnectedAt',
  meta: 'connectedAt',
};
const accountSchema = z.object({
  metadata: z.object({ connectedAt: z.unknown(), googleAdsConnectedAt: z.unknown() }).partial().nullish(),
});

export interface EndedLogin {
  /** The connection in Zernio whose login ended. */
  connection: string;
  facebookCheck?: FacebookCheck;
}

/** What the checks stored. A database that does not answer says nothing: then only Zernio's own state counts. */
async function storedEnd(platform: MadisonPlatform) {
  try {
    const account = chosenAccounts().find((one) => one.platform === platform);
    const ended = account ? await findLoginEnded(getDb(), account) : null;
    return ended?.connection === account?.socialAccountId ? ended : null;
  } catch (error) {
    logger.warn('[madison/setup] what the checks say of the login was not read', {
      platform,
      error: error instanceof Error ? error.message : String(error),
    });
    return null;
  }
}

/**
 * Whether the login of the chosen ad account ended, as Madison's own hourly checks found it: Zernio can hold a connection for good after
 * the ad platform refused it. Only of the connection in the settings, and only until its next login: Zernio is asked for the time of the
 * last one, and only when a check stored a refusal. A call that fails is thrown, because then nothing says which of the two is newer.
 */
export async function readEndedLogin(zernio: Pick<ZernioApi, 'get'>, platform: MadisonPlatform): Promise<EndedLogin | null> {
  const ended = await storedEnd(platform);
  if (!ended) return null;
  const { connection, facebookCheck, at } = ended;
  const { metadata } = await zernio.get(`/accounts/${encodeURIComponent(connection)}`, { include: 'metadata' }, accountSchema);
  const loggedInAt = Date.parse(String(metadata?.[LOGGED_IN_AT[platform]] ?? ''));
  return loggedInAt > at.getTime() ? null : { connection, ...(facebookCheck && { facebookCheck }) };
}
