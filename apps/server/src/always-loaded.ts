// What every chat and job loads: CLAUDE.md and the files it imports. One byte count for the map (brain.ts), the repo
// test (catalog.test.ts) and the check before a learning is published (staging.ts).

/** What every session loads, at most; the repo test in catalog.test.ts fails above it, and staging.ts refuses to publish above it. Raised from 36 000 on 24 Nov 2026 (main was at 37 456), and to 40 000 on 1 Dec 2026 (main was at 39 214). */
export const ALWAYS_LOADED_CAP = 40_000
export const MASTER = 'CLAUDE.md'

const importLines = (text: string): string[] => [...text.matchAll(/^@(\S+)$/gm)].map((m) => m[1]!)
/** A path from the top of a disk or of the home folder, or with a `..` in it. */
const leadsOut = (path: string): boolean => /^(?:[\\/]|~[\\/]|[a-z]:[\\/])/i.test(path) || path.split(/[\\/]/).includes('..')

/** The files CLAUDE.md imports with an `@path` line: only paths in the company folder. */
export const masterImports = (text: string): string[] => importLines(text).filter((path) => !leadsOut(path))

/** The import lines of CLAUDE.md that are left out. */
export const importsLeftOut = (text: string): string[] => importLines(text).filter(leadsOut)

/** CLAUDE.md and its imports, with their total size. `read` gives a file's text, '' when there is none. */
export function alwaysLoaded(read: (path: string) => string): { paths: string[]; bytes: number } {
  const paths = [...new Set([MASTER, ...masterImports(read(MASTER))])]
  return { paths, bytes: paths.reduce((sum, path) => sum + Buffer.byteLength(read(path)), 0) }
}
