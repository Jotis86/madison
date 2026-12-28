/**
 * Whether a folder that lists `listed` has a file or a folder of this name. A disk can find one by another name too (a short name, other
 * letter case, a sign that it leaves out), and `realpath` gives that name back on Linux: only the listing has the real one. The two
 * Unicode forms of a letter are the same name.
 */
export function isListedName(name: string, listed: readonly string[]): boolean {
  const wanted = name.normalize('NFC')
  return listed.some((other) => other.normalize('NFC') === wanted)
}
