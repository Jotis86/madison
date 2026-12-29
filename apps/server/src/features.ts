// What differs between installs. A self-hosted install (MADISON_AUTH=local) is the only one whose company folder a person
// names in the web app. The proposals feature and its switch are removed; a company folder may still hold the skill of it.

/** A self-hosted install (MADISON_AUTH=local): the only one whose company folder a person names in the web app. The same rule as
 * `installKind` of packages/core/madison/install-mode.ts, which the web app uses. */
export function selfHosted(env: Record<string, string | undefined> = process.env): boolean {
  return env.MADISON_AUTH === 'local'
}

/**
 * The switch of OpenRouter as a model provider (docs/user/model-providers.md), as the web app reads it (`openRouterOn` in
 * packages/core/madison/providers/openrouter.ts). Off, nothing names it.
 */
export const openRouterOn = (env: Record<string, string | undefined>): boolean =>
  selfHosted(env) && env.MADISON_OPENROUTER?.trim() === 'true'

/** The address of the provider OpenRouter. OpenRouter has more hosts, such as one that keeps the data in Europe. */
export const OPENROUTER_HOST = 'openrouter.ai'

/** The host of OpenRouter that a custom endpoint is, or null: the one rule of this service for "is it OpenRouter". */
export function openRouterHost(url: string | null): string | null {
  if (url === null || !URL.canParse(url)) return null
  const host = new URL(url).hostname.replace(/\.$/, '')
  return host === OPENROUTER_HOST || host.endsWith(`.${OPENROUTER_HOST}`) ? host : null
}

/** Skills of removed features, which a company folder may still hold: the menus do not list them. */
const RETIRED_SKILLS: readonly string[] = ['campaign-proposals']

/** Whether the menus list this skill. */
export function skillOffered(name: string): boolean {
  return !RETIRED_SKILLS.includes(name)
}
