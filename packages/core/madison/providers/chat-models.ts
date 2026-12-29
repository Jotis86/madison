import { OPENROUTER_MODELS } from './openrouter';
import { MODEL_PROVIDERS, type ModelProvider, SUGGESTED_MODELS } from './providers';

/** The provider and the model of one chat. `model` null: the provider's own default. */
export interface ChatModelChoice {
  provider: ModelProvider;
  model: string | null;
}

/** The models of one connected provider, as the menu of the chat box lists them. Null in the list is the provider's default. */
export interface ChatModelGroup {
  provider: ModelProvider;
  models: Array<string | null>;
}

/** What the model button of the chat box and its menu show. It never holds a key. Browser-safe, as this whole file. */
export interface ChatModelMenu {
  groups: ChatModelGroup[];
  /** What the chat runs on from its next message, or what a new chat starts with. Null: Madison has no model to start one with. */
  current: ChatModelChoice | null;
  /** A person chose it for this chat (or for their new chats); false when it follows the workspace. */
  chosen: boolean;
  /** What each provider's default is now, by its name, where Madison knows it. */
  defaults: Partial<Record<ModelProvider, string | null>>;
  /** The other providers that this person can connect now: none for a member. */
  connectable: ModelProvider[];
  /** This person uses the workspace's model: an owner turned off the choice of the members. */
  locked?: boolean;
}

/** What the workspace can run chats on now. */
export interface ChatModelFacts {
  /** The providers whose key or login is there, and that Madison can start. */
  connected: readonly ModelProvider[];
  /** The ones without a key or a login that Madison could run with one. */
  connectable: readonly ModelProvider[];
  /** What new chats run on when nobody chose a model for them. */
  workspace: ChatModelChoice;
  /** The model that the settings (`.env`) fix for a provider: a chat cannot have another one. */
  fixed: Partial<Record<ModelProvider, string | null>>;
  /** What each provider's default is now, where Madison knows it. */
  defaults?: Partial<Record<ModelProvider, string | null>>;
  /** The agent service is from before a chat had a model of its own: a chat follows the workspace, and nothing can be chosen. */
  followsOnly?: boolean;
  /** OpenAI goes to a custom endpoint, which has models of its own: only the one that is set is known to work there. */
  ownEndpoint: boolean;
}

/**
 * The models that a chat can run on: the short list of Settings for each connected provider, with the model that is set now first when the
 * list does not have it. The menu and the server's check of a choice both read them here, so the menu never offers what the server refuses.
 */
export function chatModelGroups(facts: ChatModelFacts, current: ChatModelChoice | null = null): ChatModelGroup[] {
  const { connected, workspace, fixed, ownEndpoint, followsOnly } = facts;
  if (followsOnly) return connected.includes(workspace.provider) ? [{ provider: workspace.provider, models: [workspace.model] }] : [];
  const groups = MODEL_PROVIDERS.filter((provider) => connected.includes(provider)).map((provider) => {
    const only = fixed[provider];
    if (only) return { provider, models: [only] };
    const listed: Array<string | null> = provider === 'codex' && ownEndpoint ? [] : [...SUGGESTED_MODELS[provider]];
    const set = [workspace, current].flatMap((one) => (one?.provider === provider ? [one.model] : []));
    return { provider, models: [...new Set([...set.filter((model) => !listed.includes(model)), ...listed])] };
  });
  // A custom endpoint with no model set has none to choose.
  return groups.filter(({ models }) => models.length > 0);
}

export const offersModel = (groups: ChatModelGroup[], choice: ChatModelChoice): boolean =>
  groups.some(({ provider, models }) => provider === choice.provider && models.includes(choice.model));

/** The choice with the model that the settings fix for its provider, if they fix one. */
export const withFixedModel = (choice: ChatModelChoice, { fixed }: Pick<ChatModelFacts, 'fixed'>): ChatModelChoice => ({
  provider: choice.provider,
  model: fixed[choice.provider] || choice.model,
});

const WORDS: Record<string, string> = { gpt: 'GPT', codex: 'Codex', lite: 'Lite' };
const asName = (word: string) => WORDS[word] ?? word.charAt(0).toUpperCase() + word.slice(1);

/**
 * A model id as a person reads it: `claude-opus-5-5-20261001` is "Opus 5.5", `gpt-5.2-codex` is "GPT-5.2 Codex", `gemini-3.5-flash-lite` is
 * "Gemini 3.5 Flash-Lite". An id of another form stays as it is.
 */
export function modelName(id: string): string {
  const openRouter = OPENROUTER_MODELS.find((model) => model.id === id);
  if (openRouter) return openRouter.name;
  const claude = /^claude-([a-z]+)-(\d+)(?:-(\d{1,2}))?(?:-\d{8})?(?:\[1m\])?$/.exec(id);
  if (claude) return `${asName(claude[1])} ${claude[2]}${claude[3] ? `.${claude[3]}` : ''}`;
  const gpt = /^gpt-(\d+(?:\.\d+)?)((?:-[a-z]+)*)$/.exec(id);
  if (gpt) return [`GPT-${gpt[1]}`, ...gpt[2].split('-').filter(Boolean).map(asName)].join(' ');
  const gemini = /^gemini-(\d+(?:\.\d+)?)((?:-[a-z]+)*)$/.exec(id);
  if (gemini) {
    const words = gemini[2].split('-').filter(Boolean).map(asName).join(' ').replace('Flash Lite', 'Flash-Lite');
    return `Gemini ${gemini[1]} ${words}`.trim();
  }
  return id;
}
