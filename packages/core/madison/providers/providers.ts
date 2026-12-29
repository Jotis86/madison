/**
 * The model providers that a self-hosted Madison can run its agent on. Claude is the default. Each provider runs in its
 * own program (the Claude Agent SDK, then Codex, then the Gemini CLI), so the agent service says which of them it can run now: the
 * page offers the others only when the agent can start them (`canSwitch`), and the provider that ran before keeps running until a
 * new one passed its start check. Browser-safe: no Node import.
 */

import { OPENROUTER_MODELS } from './openrouter';

/**
 * The names of the agent service's `MADISON_PROVIDER`: OpenAI runs through Codex, so its provider is `codex`. OpenRouter runs through
 * Codex too, in a process of its own, and only with its switch on (`openRouterOn`): a page shows `providersOf`.
 */
export const MODEL_PROVIDERS = ['claude', 'codex', 'gemini', 'openrouter'] as const;
export type ModelProvider = (typeof MODEL_PROVIDERS)[number];
export const DEFAULT_PROVIDER: ModelProvider = 'claude';

export const isModelProvider = (value: unknown): value is ModelProvider =>
  typeof value === 'string' && (MODEL_PROVIDERS as readonly string[]).includes(value);

/** The providers of this install, for a page: OpenRouter only with its switch on. */
export const providersOf = ({ openRouter }: { openRouter: boolean }): readonly ModelProvider[] =>
  MODEL_PROVIDERS.filter((provider) => provider !== 'openrouter' || openRouter);

/** The keys that a person can type in the page, one sealed row each. `endpoint`: the key of the custom (OpenAI-compatible) endpoint. */
export const PROVIDER_KEYS = ['openai', 'gemini', 'endpoint', 'openrouter'] as const;
export type ProviderKeyName = (typeof PROVIDER_KEYS)[number];

/** The setting in the agent's `.env` that wins over what is typed in the page. For the custom endpoint: its address. */
export const PROVIDER_KEY_SETTINGS = {
  openai: 'OPENAI_API_KEY',
  gemini: 'GEMINI_API_KEY',
  endpoint: 'OPENAI_BASE_URL',
  openrouter: 'OPENROUTER_API_KEY',
} as const;

/** The setting in the agent's `.env` that sets the model of each provider, and wins over the page. */
export const MODEL_SETTINGS: Record<ModelProvider, string> = {
  claude: 'DEFAULT_MODEL',
  codex: 'CODEX_MODEL',
  gemini: 'GEMINI_MODEL',
  openrouter: 'OPENROUTER_MODEL',
};

export const PROVIDER_LABELS: Record<ModelProvider, string> = {
  claude: 'Claude',
  codex: 'OpenAI',
  gemini: 'Gemini',
  openrouter: 'OpenRouter',
};
export const KEY_LABELS: Record<ProviderKeyName, string> = {
  openai: 'OpenAI API key',
  gemini: 'Gemini API key',
  endpoint: 'Endpoint key',
  openrouter: 'OpenRouter API key',
};

/**
 * A few models to choose from, as a hint: the field takes any model id of the provider (`MODEL_ID_PATTERN`). The provider's own
 * default is used when none is chosen.
 */
export const SUGGESTED_MODELS: Record<ModelProvider, readonly string[]> = {
  claude: ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5'],
  codex: ['gpt-5.2', 'gpt-5.2-codex'],
  gemini: ['gemini-3.8-flash', 'gemini-3.1-pro-preview', 'gemini-3.5-flash-lite'],
  openrouter: OPENROUTER_MODELS.map(({ id }) => id),
};

/** A model id: letters, digits and . _ : / -, at most 100 characters. Nothing that a shell or a config file reads in another way. */
export const MODEL_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,99}$/;

/**
 * The form of each key, checked in the page and on the server before it is sent anywhere. Visible ASCII only: another character
 * cannot be in a header, and an error of the request would repeat the key. An OpenAI key starts with `sk-` (also `sk-proj-` and
 * `sk-svcacct-`), one of OpenRouter with `sk-or-`. Google changes the form of its keys, so a Gemini key is only checked for its
 * characters and length.
 */
export const KEY_PATTERNS: Record<ProviderKeyName, RegExp> = {
  openai: /^sk-[A-Za-z0-9_-]{20,400}$/,
  gemini: /^[A-Za-z0-9._-]{30,300}$/,
  endpoint: /^[\x21-\x7e]{20,500}$/,
  openrouter: /^sk-or-[A-Za-z0-9_-]{20,400}$/,
};

export const KEY_FORM_HELP: Record<ProviderKeyName, string> = {
  openai: 'This is not an OpenAI API key. It starts with sk- and has no spaces.',
  gemini: 'This is not a Gemini API key. Copy it again from Google AI Studio: it has no spaces.',
  endpoint: 'This is not a key: it has 20 characters or more, and no spaces.',
  openrouter: 'This is not an OpenRouter API key. It starts with sk-or- and has no spaces.',
};

/** The longest custom endpoint URL. */
export const ENDPOINT_URL_MAX = 2048;
