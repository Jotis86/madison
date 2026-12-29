import { getDb } from '../../db';
import { envZernioKey } from '../../zernio-api';
import { activeWorkspaceId } from '../active-workspace';
import { cloudMode } from '../install-mode';
import { roleOf } from '../members/members';
import { workspaceContext } from '../workspace-context';
import { readZernioLoginStatus } from '../zernio-login/login';
import { OWNER_VIEWS_ONLY, TO_ALLOW } from './cloud-keys-contract';
import type { ZernioPage } from './connect-contract';

/** The person has not the right in their Zernio workspace. The page adds the other way out, where the person can go it (`rightsAgain`). */
const NO_RIGHT = 'Zernio did not allow this for your Zernio login. Ask an owner of your Zernio workspace.';

/** What the login may do that Madison calls Zernio with, as it is stored. Null when Madison cannot tell: a typed key, or a login that cannot be read. */
async function readRights(): Promise<{ mayWrite: boolean; readOnlyChosen: boolean } | null> {
  if (envZernioKey(process.env)) return null;
  try {
    const { state, mayWrite, readOnlyChosen } = await readZernioLoginStatus(getDb(), activeWorkspaceId(), process.env);
    return state === 'connected' ? { mayWrite, readOnlyChosen } : null;
  } catch {
    return null;
  }
}

/** Whether it is certain that the login may only read. */
export const mayOnlyRead = async (): Promise<boolean> => (await readRights())?.mayWrite === false;

/** A member of a hosted workspace, who cannot connect Zernio. A self-hosted Madison has only its owner. */
async function isMember(): Promise<boolean> {
  const { workspaceId, userId } = workspaceContext() ?? {};
  if (!workspaceId || !userId) return false;
  try {
    return (await roleOf(getDb(), workspaceId, userId)) !== 'owner';
  } catch {
    return false;
  }
}

/**
 * Zernio refused by rights, and does not say which one is missing: the right of Madison's login, or the one of the person in their Zernio
 * workspace. What is stored of the login tells them apart, with no question to Zernio. `page`: the way out, for who can go it.
 */
export async function rightsRefusal(): Promise<{ text: string; page?: ZernioPage }> {
  if (await isMember()) return { text: NO_RIGHT };
  const rights = await readRights();
  if (rights?.mayWrite === false)
    return {
      text: rights.readOnlyChosen ? `${OWNER_VIEWS_ONLY} ${TO_ALLOW}` : TO_ALLOW,
      page: cloudMode() ? 'allow' : 'settingsAllow',
    };
  return { text: rights ? NO_RIGHT : `${TO_ALLOW} ${NO_RIGHT}`, page: cloudMode() ? 'rights' : 'settingsRights' };
}
