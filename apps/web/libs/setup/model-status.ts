import { z } from 'zod';

import { getDb } from '@madison/core/db';
import { readAgentCodexSignIn, readAgentLogin, readAgentProvider, readModelChoice, readProviderKeyStatus } from '@madison/core/madison';
import { openRouterOn } from '@madison/core/madison/providers/openrouter';
import { PROVIDER_KEYS } from '@madison/core/madison/providers/providers';

/** The name of a provider key in a route's path. */
export const keyParamsSchema = z.object({ name: z.enum(PROVIDER_KEYS) });

/**
 * What the page may know of the model provider (`api/setup/model`): the choice, each key's source and last 4 characters, what the
 * agent says (the provider that runs, the ones it can run, the keys of its `.env`, the Codex sign-in and its command), and how
 * Madison runs. Never a key. An agent that does not answer gives null there: the page then shows the choice only.
 */
export async function readModelStatus() {
  const [{ choice, stored, canStore }, openai, gemini, endpoint, openrouter, agent, login, codex] = await Promise.all([
    readModelChoice(getDb),
    readProviderKeyStatus(getDb, 'openai'),
    readProviderKeyStatus(getDb, 'gemini'),
    readProviderKeyStatus(getDb, 'endpoint'),
    readProviderKeyStatus(getDb, 'openrouter'),
    readAgentProvider().catch((): Awaited<ReturnType<typeof readAgentProvider>> => ({
      provider: null,
      defaultModels: {},
      codexLogin: null,
      codexLoginRefused: null,
      codexKeyRefused: false,
      codexEndpoint: null,
      codexSendsNoKey: null,
      geminiSendsNoKey: null,
      openRouterSendsNoKey: null,
      openRouterTest: null,
      lastCall: {},
    })),
    readAgentLogin().catch(() => null),
    readAgentCodexSignIn().catch(() => null),
  ]);
  const offersOpenRouter = openRouterOn(process.env);
  return {
    choice,
    stored,
    canStore,
    keys: { openai, gemini, endpoint },
    agent: agent.provider,
    codexLogin: codex?.codexLogin ?? agent.codexLogin,
    /** While the login of `codex login` is refused: its ChatGPT sign-in, or the API key that it saved. */
    codexLoginRefused: (codex?.codexLogin ?? agent.codexLogin) === 'refused' ? agent.codexLoginRefused : null,
    /** Codex refused the API key it uses (in .env, typed here, or the endpoint's). */
    codexKeyRefused: agent.codexKeyRefused,
    /** Codex goes to a custom endpoint, as the agent says (null: it does not say, so the page judges from the choice). */
    codexEndpoint: agent.codexEndpoint,
    /** Codex sends no key, as the agent says (null: it does not say, so the page judges from the stored keys). */
    codexSendsNoKey: agent.codexSendsNoKey,
    /** Gemini has no key, as the agent says (null: it does not say). */
    geminiSendsNoKey: agent.geminiSendsNoKey,
    /** Only where this Madison offers OpenRouter: its key, whether the agent has none, and the tool test of the chosen model. */
    openRouter: offersOpenRouter ? { key: openrouter, sendsNoKey: agent.openRouterSendsNoKey, test: agent.openRouterTest } : undefined,
    /** A key of OpenRouter that is still stored while this Madison does not offer it: the owner can only remove it. */
    leftOpenRouterKey: offersOpenRouter || openrouter.source === 'none' ? undefined : openrouter,
    /** By provider: its last call with the key in use was refused, or its account has no credit left. */
    lastCall: agent.lastCall,
    /** The command that signs Codex in, as the agent service runs it (its CODEX_HOME and user). */
    codexSignIn: codex?.signInCommand ?? null,
    setup: login?.setup ?? null,
  };
}
export type ModelStatus = Awaited<ReturnType<typeof readModelStatus>>;
