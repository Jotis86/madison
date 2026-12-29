// What an agent program (the Gemini CLI, `codex app-server`) writes beside its answers, as the log of the service shows it.

import { errorForLog } from '@madison/errors'

/** The longest line that is read. The log shows much less of it. */
const LINE_MAX = 64 * 1024
/** A shorter key is also a normal word: an own endpoint with no login takes any text as its key. */
const KEY_MIN = 8

/** The name of a key or token, and not of a file that holds one, of an address, or of a list of names. */
const KEY_NAME =
  /^(?!GIT_CONFIG_|AGENT_ENV_PASS$)(?!.*_(?:FILE|PATH|DIR|URL)$)(?:(?:.*_)?(?:KEY|TOKEN|SECRET|PASSWORD)(?:_|$)|(?:.*_)?(?:BEARER|PASS)$|.+_(?:PAT|PWD)$|.*(?:APIKEY|AUTHKEY|AUTHTOKEN|PASSWORD|PASSWD|PASSPHRASE)$)/i
/** Such a setting holds a key, or says where one is, or how a login works. */
const KEY_OR_PLACE_NAME = /(?:^|_)(?:AUTH|CREDS|CREDENTIALS?)$/i
/** The settings with whole headers, one on each line. */
const HEADERS_NAME = /(?:^|_)CUSTOM_HEADERS$/i

/** The name of a header with a key, one that holds a key or says how a login works, and one whose value is never a key. */
const KEY_HEADER = /key|token|secret|pass|bearer|credential|cookie|signature|^(?:proxy-)?authorization$/i
const LOGIN_HEADER = /auth(?!or(?:$|-))/i
const PLAIN_HEADER =
  /^(?:accept|content-|user-agent$|host$|origin$|referer$)|(?:^|-)(?:id|version|beta|url|region|language|project|workspace|account|org|organization|tenant|team)$/i

/** A path or an address, which a person reads in the log. A key can start with a slash too, and then it often has one of the other signs. */
const isPlace = (value: string): boolean => /^(?:~?\/[^+=\s]*|\.{1,2}\/\S*|[a-z][a-z0-9+.-]*:\/\/\S*)$/i.test(value)
/** A name or a usual word. */
const isWord = (value: string): boolean => /^[a-z _-]{1,30}$/i.test(value)
/** A word like `disabled`. A longer one can be a key with letters only. */
const isShortWord = (value: string): boolean => /^[a-z_-]{1,12}$/i.test(value)

/** A setting in a file can also be a number or a switch. */
const textOf = (value: unknown): string => (typeof value === 'string' ? value.trim() : typeof value === 'number' ? String(value) : '')

/** The keys in the headers that a server gets, without the word before them (`Bearer`), and the ones of each cookie. */
export function headerKeys(headers: Record<string, unknown>): string[] {
  return Object.entries(headers).flatMap(([name, given]) => {
    const key = textOf(given).replace(/^(?:Bearer|Basic|Token)\s+/i, '')
    if (!key) return []
    const isUsual = LOGIN_HEADER.test(name) ? isShortWord : isWord
    if (!KEY_HEADER.test(name) && (PLAIN_HEADER.test(name) || isPlace(key) || isUsual(key))) return []
    if (/cookie/i.test(name)) return [key, ...cookieValues(key)]
    // Another word can stand before the key: a text can have the key without it.
    const [, afterWord] = /^[\w-]+\s+(\S.*)$/.exec(key) ?? []
    return afterWord && (KEY_HEADER.test(name) || LOGIN_HEADER.test(name)) ? [key, afterWord] : [key]
  })
}

const cookieValues = (cookies: string): string[] =>
  cookies.split(';').flatMap((cookie) => {
    const value = cookie.slice(cookie.indexOf('=') + 1).trim()
    return value && !isWord(value) ? [value] : []
  })

const headersOf = (lines: string): Record<string, string> =>
  Object.fromEntries(
    lines.split('\n').flatMap((line) => {
      const colon = line.indexOf(':')
      return colon > 0 ? [[line.slice(0, colon).trim(), line.slice(colon + 1)]] : []
    }),
  )

/** The keys and tokens in the settings that a program is started with. */
export const keysIn = (env: Record<string, unknown>): string[] =>
  Object.entries(env).flatMap(([name, given]) => {
    const value = textOf(given)
    if (!value) return []
    if (HEADERS_NAME.test(name)) return headerKeys(headersOf(value))
    return KEY_NAME.test(name) || (KEY_OR_PLACE_NAME.test(name) && !isPlace(value) && !isShortWord(value)) ? [value] : []
  })

/** Every key that the service holds or held, with its forms: a replaced one can still be in what a running program says. */
const held = new Map<string, string[]>()

/** From now on the log masks these keys. */
export function keepOutOfLog(...keys: (string | null | undefined)[]): void {
  for (const key of keys) if (key && key.length >= KEY_MIN && !held.has(key)) held.set(key, formsOf(key))
}

/** Makes whole lines of the pieces in which a program writes. An empty line is left out, and so is the rest of a line that is too long. */
export class ProgramLines {
  private line = ''
  private readonly onLine: (line: string) => void

  constructor(onLine: (line: string) => void) {
    this.onLine = onLine
  }

  push(piece: string): void {
    const [rest, ...next] = piece.split('\n')
    this.add(rest!)
    for (const line of next) {
      this.end()
      this.add(line)
    }
  }

  /** The line ends here: at a line break, or with the program's output. */
  end(): void {
    const line = this.line.trim()
    this.line = ''
    if (line) this.onLine(line)
  }

  private add(text: string): void {
    this.line += text.slice(0, LINE_MAX - this.line.length)
  }
}

const inJson = (text: string): string => JSON.stringify(text).slice(1, -1)
/** JSON for a page writes these signs as codes. Some programs write the equals sign and the slash in their own way too. */
const inPage = (json: string, signs: RegExp): string =>
  json.replace(signs, (sign) => `\\u${sign.charCodeAt(0).toString(16).padStart(4, '0')}`)
/** An address that a program reads and writes again: only the signs that cannot stand in this part of it are codes. */
const inPart = (text: string, signs: RegExp): string => text.replace(signs, (sign) => encodeURIComponent(sign).replace("'", '%27'))

/** The ways in which an address has a key: as one value, as a field of a form, in the question part, and in the path. */
function inAddress(key: string): string[] {
  try {
    const whole = encodeURIComponent(key)
    const forms = [
      whole,
      // An address inside another one.
      encodeURIComponent(whole),
      encodeURIComponent(whole.replace(/%../g, (code) => code.toLowerCase())),
      new URLSearchParams([['', key]]).toString().slice(1),
      // Some programs leave the slash as it is, and others leave all signs but the slash.
      inPart(key, /[^\w.~/-]/gu),
      inPart(key, /[^\w.~$&+=:@-]/gu),
      inPart(key, /[^\x21-\x7e]|["<>']/gu),
      inPart(key, /[^\x21-\x7e]|["<>'#]/gu),
      inPart(key, /[^\x21-\x7e]|["<>`{}^]/gu),
      inPart(key, /[^\x21-\x7e]|["<>`{}^?#]/gu),
    ]
    return forms.flatMap((form) => [form, form.replace(/%../g, (code) => code.toLowerCase())])
  } catch {
    // Half a character: such a key is in no address.
    return []
  }
}

/** A line of a key with several lines: a text can show the lines apart. */
const LINE_OF_KEY_MIN = 16
const linesOf = (key: string): string[] =>
  key.includes('\n')
    ? key.split('\n').flatMap((line) => (line.trim().length >= LINE_OF_KEY_MIN && !line.startsWith('-----') ? [line.trim()] : []))
    : []

/** The equals signs at the end of a key only fill it up, and a program can leave them out. */
const withoutFill = (key: string): string => key.replace(/=+$/, '')

/** A key as it is, as a part of an address, and as a text inside JSON, also inside another JSON, or between quotes has it. */
function formsOf(key: string): string[] {
  const short = withoutFill(key)
  if (short !== key && short.length >= KEY_MIN) return [...new Set([...waysOf(key), ...waysOf(short)])]
  return waysOf(key)
}

function waysOf(key: string): string[] {
  const json = inJson(key)
  const forms = [
    key,
    json,
    inJson(json),
    json.replaceAll('/', '\\/'),
    inPage(json, /[<>&]/g),
    inPage(json, /[<>&'=]/g),
    key.replaceAll('\\', '\\\\'),
    ...inAddress(key),
    ...linesOf(key),
  ]
  return [...new Set(forms)]
}

/** A text with each of these keys masked, and each key that the service holds, wherever it stands. */
export function maskKeys(text: string, keys: Iterable<string | null | undefined> = []): string {
  const given = [...keys].flatMap((key) => (typeof key === 'string' && key.length >= KEY_MIN && !held.has(key) ? formsOf(key) : []))
  const known = [...new Set([...held.values()].flat().concat(given))]
  // The longest first: a key can be the start of another one.
  return known.sort((a, b) => b.length - a.length).reduce((masked, key) => masked.replaceAll(key, '***'), text)
}

/** The SDK ends the text of a program that failed with the last 2,048 characters of its error output, without the space around them. */
const OUTPUT_END = '. stderr: '
const OUTPUT_IS_CUT_CHARS = 1_900
/** Such an end can start in the middle of a key, and no mask finds the rest of one: its first word is left out. */
function withoutCutWord(text: string): string {
  const at = text.indexOf(OUTPUT_END)
  if (at < 0) return text
  const start = at + OUTPUT_END.length
  const end = text.slice(start)
  return end.length < OUTPUT_IS_CUT_CHARS ? text : `${text.slice(0, start)}[cut]${end.replace(/^\S+/, '')}`
}

/** The text of an error before the log cuts it: with no key that the service holds, and no part of one that was cut before. */
export const maskForLog = (text: string): string => maskKeys(withoutCutWord(text))

/**
 * A whole line of a program for the log: `keys`, which the program was given, the keys that the service holds, and all that looks like a key,
 * a token or an email are masked, and only then the line is cut to `chars`.
 */
export function programLine(line: string, keys: Iterable<string | null | undefined>, chars: number): string {
  return errorForLog(maskKeys(line, keys), chars).slice(0, chars)
}
