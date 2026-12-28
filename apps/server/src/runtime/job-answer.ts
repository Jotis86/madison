// How a job's answer is asked for and read when the CLI has no structured output (Gemini), and the notes a job's run gets.
// Pure, with no imports: the cloud Workspace Worker (infra/worker) bundles this file, so a cloud job asks for its answer
// with the same words as a self-hosted one.

const FENCE = '```'
/** What may stand between a fence and the first line in it. */
const AFTER_FENCE = /(?:json)?\s*/iy

/** What the first code fence of a text holds, or null for a text without a whole one. Each part of the text is read once. */
function fenced(text: string): string | null {
  for (let at = text.indexOf(FENCE); at >= 0; at = text.indexOf(FENCE, at + 1)) {
    AFTER_FENCE.lastIndex = at + FENCE.length
    const opening = AFTER_FENCE.exec(text)![0]
    if (!opening.includes('\n')) continue
    const start = at + FENCE.length + opening.length
    const end = text.indexOf(FENCE, start)
    return end < 0 ? null : text.slice(start, end)
  }
  return null
}

/**
 * The JSON object of an answer that was asked for JSON only: Gemini has no structured output in ACP, so the answer is
 * read as text, maybe in a ```json fence or with words around it. Null when there is no JSON object in it.
 */
export function jsonAnswer(text: string): unknown {
  const body = fenced(text) ?? text
  const start = body.indexOf('{')
  const end = body.lastIndexOf('}')
  if (start < 0 || end <= start) return null
  try {
    return JSON.parse(body.slice(start, end + 1))
  } catch {
    return null
  }
}

/** What the model is told when its answer must be JSON that fits `schema`. */
export const jsonInstructions = (schema: unknown): string =>
  `Answer with one JSON object only, with no other words and no code fence. It must fit this JSON schema:\n${JSON.stringify(schema)}`

/** Added to a Gemini job's message: the CLI's system prompt is the chat's, and a job has no structured output. */
export const GEMINI_JOB_NOTE =
  'This is a job, not a chat: no person reads along or answers questions. Use the tools to read what you need, then give your answer as the JSON asked for below, and nothing else.'

/** Added to a Codex job's instructions: the chat's, for a run that no person reads along. */
export const CODEX_JOB_NOTE =
  'This is a job, not a chat: no person reads along or answers questions. Use the tools to read what you need, then give your answer as the JSON that the output schema asks for, and nothing else.'
