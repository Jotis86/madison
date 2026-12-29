// The log of the agent service, for the person who runs it. A message can carry a text of another party: of a page, of a campaign, of a
// program's error. It stays one entry: only the first line of an entry starts with a time. No key is in it: the ones that the service holds
// are masked wherever they stand, and so is all that looks like a key or a token.

import { format, inspect } from 'node:util'
import { redactUrlSecrets } from '@madison/errors/redact'
import { keepOutOfLog, keysIn, maskKeys } from './runtime/program-lines.ts'

/** An entry keeps this much of its start, where the kind of a fault stands, and of its end, where a stack says its place. */
const START_CHARS = 6_000
const END_CHARS = 4_000
/** Of a longer message only this much of its start and of its end is looked through, which is far more than the entry keeps. */
const READ_CHARS = 32_000

const NEXT_LINE = '\n  | '
/** Signs that move the cursor, colour the text, start a line or turn its direction. A tab and a line break are not in it. */
const UNSEEN = /(?![\t\n])[\p{Cc}\u2028\u2029\u200E\u200F\u061C\u202A-\u202E\u2066-\u2069]/gu

/** The longest wait for the last line of a process that ends. */
const LAST_LINE_MS = 1_000

const LEFT_OUT = 'a line was left out: the log could not take its text'

keepOutOfLog(...keysIn(process.env))

const codeOf = (sign: string): string => `\\u${sign.codePointAt(0)!.toString(16).padStart(4, '0')}`

/** A message with its keys masked, and after that a very long one without its middle. */
function maskedAndCut(message: string): string {
  const text = maskKeys(message)
  if (text.length <= 2 * READ_CHARS) {
    const masked = redactUrlSecrets(text)
    const cut = masked.length - START_CHARS - END_CHARS
    return cut > 0 ? withoutMiddle(masked, masked, cut) : masked
  }
  // Whole words only: the first part of a key does not look like one.
  const start = text.slice(0, READ_CHARS)
  const end = text.slice(-READ_CHARS)
  const lastWord = Math.max(start.lastIndexOf(' '), start.lastIndexOf('\n'), 0)
  const firstSpace = end.search(/\s/)
  return withoutMiddle(
    redactUrlSecrets(start.slice(0, lastWord)),
    redactUrlSecrets(firstSpace < 0 ? '' : end.slice(firstSpace)),
    text.length - START_CHARS - END_CHARS,
  )
}

const withoutMiddle = (start: string, end: string, cut: number): string =>
  `${start.slice(0, START_CHARS)} [${cut} characters left out] ${end.slice(-END_CHARS)}`

/**
 * A message as the log shows it: keys are masked, each line after the first is marked, a control character shows its code, and a very long
 * text loses its middle. A text that it cannot read is left out: it never throws, and never gives the text as it came.
 */
export function logText(message: string): string {
  try {
    return maskedAndCut(message).replace(/\r\n/g, '\n').replace(UNSEEN, codeOf).replaceAll('\n', NEXT_LINE)
  } catch {
    return LEFT_OUT
  }
}

const entryOf = (message: string): string => `${new Date().toISOString()} ${logText(message)}`

export const log = (message: string): void => console.log(entryOf(message))

/** What shared code and libraries write by themselves, with `console.error` or `console.warn`, becomes a line of this log. */
export function takeConsole(): void {
  const write = (...parts: unknown[]): void => {
    let text: string
    try {
      text = format(...parts)
    } catch {
      text = LEFT_OUT
    }
    log(text)
  }
  console.error = write
  console.warn = write
}

/** So many causes and parts of one error are shown. */
const ERRORS_MAX = 10

/** A field of a thrown value, which can fail at each read. */
function fieldOf(value: object, name: string): unknown {
  try {
    return (value as Record<string, unknown>)[name]
  } catch {
    return undefined
  }
}

/** A thrown value by itself: its stack and its code. Its other fields can hold a whole answer or a setting, so they are not shown. */
function oneError(error: unknown): string {
  if (typeof error !== 'object' || error === null) return typeof error === 'string' ? error : inspect(error, { depth: 0 })
  const [stack, name, message, code] = ['stack', 'name', 'message', 'code'].map((field) => fieldOf(error, field))
  const said = typeof message === 'string' && message ? message : 'no message'
  const text = typeof stack === 'string' && stack ? stack : `${typeof name === 'string' && name ? name : 'a thrown object'}: ${said}`
  const isCode = typeof code === 'number' || (typeof code === 'string' && /^[\w.-]{1,60}$/.test(code))
  return isCode ? `${text}\ncode: ${code}` : text
}

/**
 * An error with its stack, its code, its causes and its parts. It never throws. No text in it is cut: that is the work of the log, after its
 * mask.
 */
export function wholeError(error: unknown): string {
  const shown = new Set<unknown>()
  const lines: string[] = []
  const add = (value: unknown, label: string): void => {
    if (shown.has(value) || shown.size >= ERRORS_MAX) return
    shown.add(value)
    lines.push(`${label}${oneError(value)}`)
    if (typeof value !== 'object' || value === null) return
    const cause = fieldOf(value, 'cause')
    if (cause !== undefined && cause !== null) add(cause, '[cause]: ')
    const parts = fieldOf(value, 'errors')
    if (Array.isArray(parts)) for (const part of parts.slice(0, ERRORS_MAX)) add(part, '[part]: ')
  }
  try {
    add(error, '')
  } catch {
    lines.push('an error that cannot be read')
  }
  return lines.join('\n')
}

/**
 * An error that nobody caught, or a promise that nobody did: its stack and its causes go to this log, and then the process ends with code 1,
 * as Node ends it. It ends also when the line cannot be written. A process that listens to `unhandledRejection` itself decides on its promises.
 */
export function endOnUncaughtError(): void {
  const end = () => process.exit(1)
  process.on('uncaughtException', (error: unknown) => {
    try {
      setTimeout(end, LAST_LINE_MS)
      process.stdout.write(`${entryOf(`FATAL uncaught error: ${wholeError(error)}`)}\n`, end)
    } catch {
      end()
    }
  })
}
