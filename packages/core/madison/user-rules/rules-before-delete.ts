import { zernioApiKey } from '../../zernio-api/client';
import { activeCompanyConfig, activeWorkspaceId } from '../active-workspace';
import { loadZernioKey, wasConnected } from '../secrets/zernio-key';
import type { MadisonDb } from '../types';
import type { RulesBeforeDelete } from './contract';
import { countRulesOn } from './manage-rules';
import { whyReadOnly } from './zernio-rules-api';

/**
 * What goes on in Zernio when this install or its data is deleted: for the question before an uninstall or a fresh start, in the terminal
 * (apps/scheduler/src/stop-rules.ts) and in the browser. It throws when Zernio or the database gives no answer.
 */
export async function readRulesBeforeDelete(db: () => MadisonDb): Promise<RulesBeforeDelete> {
  await loadZernioKey(db);
  if (!process.env.ZERNIO_RULES_API_KEY && !zernioApiKey(process.env)) {
    // The settings say whether an ad account was chosen: `madisonAccounts()` has stand-ins when there is none. One that is switched off
    // counts. The database can know more: it can be of another company folder, or have a key that does not open.
    const wasUsed = Boolean(activeCompanyConfig().accounts?.length) || (await wasConnected(db));
    return { state: wasUsed ? 'no-key' : 'never-connected' };
  }
  const count = await countRulesOn({ workspaceId: activeWorkspaceId() });
  // No clear answer: the pause itself then says what it could not do.
  const readOnly = count.automatic > 0 && (await whyReadOnly().catch(() => null)) !== null;
  return { state: 'read', ...count, readOnly };
}
