// The log of the agent service, for the person who runs it. A message can carry a text of another party: of a page, of a campaign, of a
// program's error. It stays one entry: only the first line of an entry starts with a time.

/** An entry keeps this much of its start, where the kind of a fault stands, and of its end, where a stack says its place. */
const START_CHARS = 6_000
const END_CHARS = 4_000

const NEXT_LINE = '\n  | '
/** Signs that move the cursor, colour the text, start a line or turn its direction. A tab and a line break are not in it. */
const UNSEEN = /(?![\t\n])[\p{Cc}\u2028\u2029\u200E\u200F\u061C\u202A-\u202E\u2066-\u2069]/gu

const codeOf = (sign: string): string => `\\u${sign.codePointAt(0)!.toString(16).padStart(4, '0')}`

/** A message as the log shows it: each line after the first is marked, a control character shows its code, and a very long text loses its middle. */
export function logText(message: string): string {
  const cut = message.length - START_CHARS - END_CHARS
  const text = cut > 0 ? `${message.slice(0, START_CHARS)} [${cut} characters left out] ${message.slice(-END_CHARS)}` : message
  return text.replace(/\r\n/g, '\n').replace(UNSEEN, codeOf).replaceAll('\n', NEXT_LINE)
}

export const log = (message: string): void => console.log(`${new Date().toISOString()} ${logText(message)}`)
