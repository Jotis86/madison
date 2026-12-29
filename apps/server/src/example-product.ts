// Workers-safe: no node imports. The example product of examples/company/, which is a template and no product. An import with Merge that
// brings product files takes it away while it is still the text that Madison shipped. Both imports use this: brain-transfer.ts
// (self-hosted) and packages/core/madison/brain/store/r2.ts (the cloud).

export const EXAMPLE_PRODUCT = 'knowledge/products/example-product.md'
export const PRODUCTS_INDEX = 'knowledge/products/INDEX.md'
/** Above this, a file is not the one that Madison shipped, and an index is not read. */
export const EXAMPLE_READ_BYTES = 1024 * 1024

/** The SHA-256 of each text that the example has had. A change of the file adds the new one; the older ones stay. */
const SHIPPED = new Set([
  'e948733c73debd5320de224c73fbc8bc17cf7d86b779cb21755405073327bf03',
  'caca2a69c7b0c05521ddace4a2dd0632b108736fc618dd3f5536ace1b6010890',
  '657abce787e8db8740c74247bb8cb29a4c3851aa5af7702e2770440c98fdf24b',
])
/** Whether a file with this SHA-256 is the example as Madison shipped it, with no word of a person. */
export const isShipped = (sha256: string): boolean => SHIPPED.has(sha256)
/** Its row in the index of the products. */
const ROW =
  '| Example product | `knowledge/products/example-product.md` | A template. Copy it for each product, then delete it and this row |'
const PRODUCT = /^knowledge\/products\/(?!(?:INDEX|README|example-product)\.md$)[^/]+\.md$/

/** What a Merge changes beside the files of its zip. */
export type ExampleGone = {
  removed: string[]
  changed: string[]
  /** The index without the row of the example, when `changed` names it. */
  index: Uint8Array | null
}

/**
 * What an import with Merge does with the example product: null when it stays. `written`: the new and the changed files of the zip.
 * `sha256`: of the example here. `index`: of the products here. `zipIndex`: the one of the zip, `undefined` when the zip has none and null
 * when it is not read. The example stays when the zip has it, or has an index that names it or that is no text. A row that a person changed
 * stays.
 */
export function withoutExample({
  written,
  inZip,
  sha256,
  index,
  zipIndex,
}: {
  written: string[]
  inZip: (path: string) => boolean
  sha256: string | null
  index: Uint8Array | null
  zipIndex: Uint8Array | null | undefined
}): ExampleGone | null {
  if (sha256 === null || !isShipped(sha256) || inZip(EXAMPLE_PRODUCT) || !written.some((path) => PRODUCT.test(path))) return null
  const gone = { removed: [EXAMPLE_PRODUCT], changed: [], index: null }
  if (zipIndex !== undefined) {
    const text = zipIndex && textOf(zipIndex)
    return text === null || text.includes('example-product') ? null : gone
  }
  const lines = index && textOf(index)?.split('\n')
  const left = lines?.filter((line) => line.replace(/\r$/, '') !== ROW)
  if (!lines || !left || left.length === lines.length) return gone
  return { ...gone, changed: [PRODUCTS_INDEX], index: new TextEncoder().encode(left.join('\n')) }
}

function textOf(bytes: Uint8Array): string | null {
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
  } catch {
    return null
  }
}
