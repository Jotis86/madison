/**
 * OpenRouter as a model provider: one key for the models of many companies. Only a self-hosted Madison has it, and only with its switch
 * on (MADISON_OPENROUTER=true in `.env`). Browser-safe: no import.
 */

/** Whether this Madison offers OpenRouter. Never in the cloud, nor in the hosted Madison of one company. */
export const openRouterOn = (settings: Record<string, string | undefined>): boolean =>
  settings.MADISON_AUTH === 'local' && settings.MADISON_OPENROUTER?.trim() === 'true';

/**
 * The models that the page offers first, the default one at the top. Only of companies that Madison has no choice of its own for: Claude,
 * OpenAI and Gemini run in the program that their company supports.
 */
export const OPENROUTER_MODELS = [
  { id: 'z-ai/glm-5.4', name: 'GLM 5.4' },
  { id: 'moonshotai/kimi-k3.2-flash', name: 'Kimi K3.2 Flash' },
  { id: 'qwen/qwen4-max', name: 'Qwen4 Max' },
  { id: 'minimax/minimax-m4', name: 'MiniMax M4' },
  { id: 'mistralai/mistral-large-4-0', name: 'Mistral Large 4' },
] as const;

/** The model of a choice that names none: the own default of Codex is a model of OpenAI. */
export const OPENROUTER_DEFAULT_MODEL: string = OPENROUTER_MODELS[0].id;

/** `company/model`, with an optional ending such as `:nitro`. */
const MODEL_ID = /^[a-z0-9][a-z0-9._-]{0,40}\/[A-Za-z0-9][A-Za-z0-9._-]{0,80}(?::([a-z0-9-]{1,20}))?$/;
/** `:free` has too few calls each day, `:online` searches the web at OpenRouter, and `:batch` answers hours later. */
const REFUSED_ENDINGS: readonly string[] = ['free', 'online', 'batch'];

/** What is wrong with a model id of OpenRouter, for the page. Null when Madison can try the model. */
export function openRouterModelProblem(id: string): string | null {
  // The model behind these can change at any time, so a test of it proves nothing.
  if (/^(?:openrouter\/|@|~)/.test(id)) return 'Madison needs one fixed model here. Enter a company and a model, like z-ai/glm-5.4.';
  const found = MODEL_ID.exec(id);
  if (!found) return 'An OpenRouter model has a company and a name, like z-ai/glm-5.4.';
  const ending = found[1];
  return ending && REFUSED_ENDINGS.includes(ending)
    ? `Madison cannot work with :${ending} models. Enter the model without :${ending}.`
    : null;
}

/** The limit in dollars that the sign-in proposes for the new key. The person can change it at OpenRouter. */
export const OPENROUTER_KEY_LIMIT_USD = 25;

const PAGES: Partial<Record<string, { label: string; href: string }>> = {
  credit: { label: 'Add credit', href: 'https://openrouter.ai/settings/credits' },
  limit: { label: 'Open the key', href: 'https://openrouter.ai/settings/keys' },
  place: { label: 'Open OpenRouter', href: 'https://openrouter.ai/settings' },
};

/**
 * Whether a custom endpoint is the address that the provider OpenRouter calls. Its other hosts (one keeps the data in Europe) stay custom
 * endpoints, which can only read (`openRouterHost` of the agent service): the choice of OpenRouter would send the same chats to another place.
 */
export const isOpenRouterProviderUrl = (url: string | null): boolean => url !== null && /^https:\/\/openrouter\.ai(?:\/|$)/i.test(url);

/** The page of OpenRouter where the owner ends an error of this kind (`ModelErrorKind`), or null when they end it in Madison, or not at all. */
export const openRouterPageOf = (kind: unknown): { label: string; href: string } | null =>
  typeof kind === 'string' && Object.hasOwn(PAGES, kind) ? PAGES[kind]! : null;
