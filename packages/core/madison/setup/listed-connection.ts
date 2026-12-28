import { z } from 'zod';
import { type ZernioApi, zernioApiKey, zernioV2 } from '../../zernio-api';
import type { MadisonConfig, MadisonPlatform } from '../config';
import { PAGE, pages, pagination } from './ad-account-list';

/** The connections that the settings may name. Meta ads also go through the Facebook or Instagram login. */
export const ADS_LOGINS: Record<MadisonPlatform, readonly string[]> = { google: ['googleads'], meta: ['metaads', 'facebook', 'instagram'] };

const listSchema = z.object({ data: z.array(z.object({ id: z.string() })), pagination });
const TIMEOUT_MS = 10_000;

function apiOfChecks(): ZernioApi {
  const key = zernioApiKey(process.env);
  if (!key) throw new Error('There is no Zernio login or key to read the list of connections with');
  return zernioV2(key, process.env, { timeoutMs: TIMEOUT_MS });
}

/**
 * Whether Zernio's list of connections still has the one of this ad account, also one whose login has ended. It asks with the same key or
 * login as the checks, or with `zernio`. False only after the whole list: a page that fails, and a list with more pages than are read, throw.
 */
export async function isConnectionListed(
  { platform, socialAccountId }: Pick<MadisonConfig, 'platform' | 'socialAccountId'>,
  zernio: Pick<ZernioApi, 'get'> = apiOfChecks(),
): Promise<boolean> {
  const has = (page: ReadonlyArray<{ id: string }>) => page.some(({ id }) => id === socialAccountId);
  for (const login of ADS_LOGINS[platform]) {
    const listed = await pages((cursor) => zernio.get('/account-health', { platform: login, limit: PAGE, cursor }, listSchema), {
      onCut: (error) => {
        throw error ?? new Error('The list of connections has more pages than Madison reads');
      },
      isEnough: has,
    });
    if (has(listed)) return true;
  }
  return false;
}
