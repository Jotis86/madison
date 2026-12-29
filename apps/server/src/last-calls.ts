// The last call with the API key of each model provider, for Settings (`lastCall` of GET /health): whether the provider did not take it. Only
// a word of a fixed list and a digest of the key are held, in this process's memory: after a restart there is no sign until the next call.
// A login of a subscription is not in it: login.ts and codex-login.ts know those.

import { createHash } from 'node:crypto'
import {
  errorForLog,
  keyErrorForLog,
  lastCallInError,
  type LastCallSign,
  lastCallSign,
  lastCallText,
  type LastCallWord,
  type ModelErrorSignal,
  type ModelProviderName,
} from '@madison/errors'
import { maskForLog } from './runtime/program-lines.ts'

/** One call, or one turn, that started with a key. One that a person stopped, or that ran out of time, says neither. */
export type KeyCall = {
  /** The provider took it. */
  worked(): void
  /** It failed. An error that says nothing of the key changes nothing. */
  failed(signal: ModelErrorSignal): void
}

export class LastCalls {
  private notTaken = new Map<ModelProviderName, { key: string; word: LastCallWord }>()
  private keyOf: (provider: ModelProviderName) => string | null
  private log: (msg: string) => void
  /** After each good call with the key in use (main.ts sets it). */
  onWorked: (provider: ModelProviderName) => void = () => {}

  /** `keyOf`: the API key that the provider's calls go out with now, with its address when it has one; null when they use none. */
  constructor(keyOf: (provider: ModelProviderName) => string | null, log: (msg: string) => void) {
    this.keyOf = keyOf
    this.log = log
  }

  /** A digest of the key in use now, never the key. */
  private keyNow(provider: ModelProviderName): string | null {
    const key = this.keyOf(provider)
    return key === null ? null : createHash('sha256').update(key).digest('hex')
  }

  /** A call starts. It keeps the key of now: a late answer to that key says nothing of one that was saved since. */
  start(provider: ModelProviderName): KeyCall {
    const key = this.keyNow(provider)
    const isInUse = () => key !== null && key === this.keyNow(provider)
    return {
      worked: () => {
        if (!isInUse()) return
        if (this.notTaken.delete(provider)) this.log(`last call of ${provider}: the key was taken again`)
        this.onWorked(provider)
      },
      failed: (signal) => {
        const word = lastCallInError(provider, signal)
        const was = this.notTaken.get(provider)
        if (key === null || word === null || !isInUse() || (was?.key === key && was.word === word)) return
        this.notTaken.set(provider, { key, word })
        this.log(`last call of ${provider}: ${lastCallText(word)}`)
      },
    }
  }

  /** The providers that did not take the last call with the key in use now. */
  report(): Partial<Record<ModelProviderName, LastCallSign>> {
    const signs: Partial<Record<ModelProviderName, LastCallSign>> = {}
    for (const [provider, { key, word }] of this.notTaken) {
      const now = this.keyNow(provider)
      if (key === now) signs[provider] = lastCallSign(word)
      // Another key is in use: an old refusal does not come back with the old key.
      else if (now !== null) this.notTaken.delete(provider)
    }
    return signs
  }
}

/** A model error for the log: a word in place of a text about the key, which can hold a part of it. Keys in any other text are masked. */
export const modelErrorForLog = (provider: ModelProviderName, text: string): string =>
  keyErrorForLog(provider, { text }) ?? errorForLog(text, undefined, maskForLog)
