// Staff decide on the ad changes Madison staged. The service holds the Zernio key, so it lists the staged
// changes and applies a staff member's decision; the agent itself can only stage (guard.ts, zernioDecision).

import {
  PLATFORM_ID_FIELD,
  type PlatformIds,
  type ReadBidding,
  type ReadPlatformIds,
  campaignsOfChange,
  v1DiffOf,
  partFailureOf,
  wireChangeOf,
  versionOf,
  wireErrorOf,
} from './ad-changes-v2.ts'
// From zernio-guard.ts, not guard.ts: the cloud's Worker imports this file, and guard.ts reads the file system.
import { reportError } from '@madison/errors'
import {
  type AdChangeState,
  isJobId,
  limitWords,
  type OpenConfirm,
  type ResultMemory,
  resultMemory,
  resultReader,
  stateOfJob,
} from './ad-change-results.ts'
import { isZernioStagingCall } from './zernio-guard.ts'

/** Which Zernio API holds the changes Madison stages: the one her MCP server is on, since each keeps its own list. */
export type ZernioApiVersion = 'v1' | 'v2'

const ZERNIO_V1_CHANGES = 'https://zernio.com/api/v1/ads/changes'
const ZERNIO_V2 = 'https://api.zernio.com/v2'
const LIST_LIMIT = 50
const MAX_PAGES = 10

type Json = Record<string, unknown>

/** Zernio's answer passed on as it came: the app shows its error body (a 409 carries the object's current values). */
export type ZernioReply = { status: number; body: unknown }

/** Reads that a client kept: an object's ids on the ad network, by its path. They never change. */
export type KnownIds = Map<string, Promise<PlatformIds | null>>

/** Runs one confirm at a time. Null: another one took too long, and `work` did not run. */
export type ConfirmTurn = <T>(work: () => Promise<T>) => Promise<T | null>
const CONFIRM_WAIT_MS = 15_000

export function confirmTurns(waitMs = CONFIRM_WAIT_MS): ConfirmTurn {
  let running: Promise<unknown> | null = null
  return async (work) => {
    let late = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const deadline = new Promise<void>((resolve) => {
      timer = setTimeout(() => {
        late = true
        resolve()
      }, waitMs)
    })
    while (running && !late) await Promise.race([running.catch(() => {}), deadline])
    clearTimeout(timer)
    if (running) return null
    const mine = work()
    running = mine
    try {
      return await mine
    } finally {
      running = null
    }
  }
}

export type AdChangesClient = {
  /**
   * The staged changes with their before/after diff, newest first; with `only`, just those ids. `open`: every staged change of the team on the
   * pages that were read, so at least the newest 50.
   */
  listStaged: (only?: readonly string[]) => Promise<ZernioReply & { open?: string[] }>
  /** The campaigns that one staged change acts on or in, by the ad network's ids. Null when Zernio does not give them. */
  campaignsOf: (changeId: string) => Promise<string[] | null>
  /**
   * approve confirms the change on the ad network; reject discards it. An approve carries the `version` of the change that the person
   * saw (`seen`). It is compared with the one of now right before the confirm: a confirm of another change on the object moves the values that this
   * one starts from, and Zernio then takes it all the same. `change`: the change as it was read right before a confirm that was sent, for the
   * record of what the person confirmed. Absent when no confirm was sent. `changeStatus`: after a confirm that was refused, Zernio's status of
   * the change then: one that is still staged was only not taken.
   */
  decide: (
    changeId: string,
    decision: 'approve' | 'reject',
    seen?: string | null,
    /** The confirms that the caller's record has as not ended, of the ad accounts of the workspace. This one waits for those of its own account. */
    before?: readonly EarlierConfirm[],
  ) => Promise<ZernioReply & { change?: Json; changeStatus?: string }>
  /**
   * How confirms stand that had not ended, in their order. Each one is asked for seldom, whoever asks: the answer can be the last one that is
   * known.
   */
  results: (confirms: readonly OpenConfirm[]) => Promise<(AdChangeState & { changeId: string })[]>
}

/** A confirm that makes something in an ad account, or gives an ad a new creative. */
export type EarlierConfirm = OpenConfirm & { adAccountId: string; at: number }

const isChangeId = (id: string): boolean => /^[0-9a-f]{24}$/.test(id)

/** One ad account, also when it is written in another way: `act_123`, `123-456-7890`. */
const accountKey = (account: unknown): string =>
  String(account)
    .toLowerCase()
    .replace(/^act_/, '')
    .replace(/[^a-z0-9]/g, '')

/**
 * Whether Zernio writes this change one after the other in its ad account: what makes something, and on Meta also a new creative of an ad. A
 * second one is refused after a short wait. Other edits need no turn.
 */
function takesTurnInAccount({ creates, platform, diff }: Json): boolean {
  if (creates === true) return true
  if (platform !== 'facebook' && platform !== 'instagram') return false
  return Array.isArray(diff) && diff.some((entry) => isObject(entry) && /^creatives?(?:\.|$)/.test(String(entry.field)))
}
const hasJob = (body: unknown): boolean => isObject(body) && isObject(body.details) && body.details.jobId !== undefined
/** Zernio ends a job that did not end by itself after 60 minutes, so an older confirm holds nothing up. */
const JOB_MOST_MS = 65 * 60_000
/** Changes that one call asks for: the reads of a minute are fewer. */
const RESULTS_AT_ONCE = 5

type StoredEvent = { type: string; payload: Record<string, unknown> }
type ContentBlock = { type?: unknown; id?: unknown; name?: unknown; input?: unknown }

/**
 * The id of the staged change in an answer. v1 wraps it (`{"change":{"id":…`); v2 answers the change itself
 * (`{"id":…,"object":"ad_change"`), in either key order. Patterns, not JSON.parse: a long answer is stored cut.
 */
const STAGED_CHANGE_IDS = [
  /"change"\s*:\s*\{\s*"id"\s*:\s*"([0-9a-f]{24})/,
  /"id"\s*:\s*"([0-9a-f]{24})"\s*,\s*"object"\s*:\s*"ad_change"/,
  /"object"\s*:\s*"ad_change"\s*,\s*"id"\s*:\s*"([0-9a-f]{24})/,
]

const STAGED_CHANGE_ID = /^[0-9a-f]{24}$/
const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

/**
 * The id of the staged change in a whole answer, read as JSON: v2's change itself (`object: "ad_change"`), v1's
 * `change`, either one also as the string of a `result`. Null for JSON that names no staged change; undefined when the
 * answer is not JSON (a stored answer cut short). Values Madison sent (a name, a diff's after) are never read as the id.
 */
function parsedStagedChangeId(answer: string): string | null | undefined {
  let parsed: unknown
  try {
    parsed = JSON.parse(answer)
  } catch {
    return undefined
  }
  // The MCP server may wrap the answer in a `result`, as a JSON string or as the object itself.
  if (isObject(parsed) && Object.keys(parsed).length === 1 && 'result' in parsed) {
    if (isObject(parsed.result)) parsed = parsed.result
    else if (typeof parsed.result === 'string') {
      try {
        parsed = JSON.parse(parsed.result)
      } catch {
        return null
      }
    }
  }
  if (!isObject(parsed)) return null
  const change = parsed.object === 'ad_change' ? parsed : isObject(parsed.change) ? parsed.change : null
  return change && typeof change.id === 'string' && STAGED_CHANGE_ID.test(change.id) ? change.id : null
}

/** The id of the staged change in a whole answer (the cloud's hook): JSON only, never a pattern. */
export function strictStagedChangeIdOf(answer: string): string | undefined {
  return parsedStagedChangeId(answer) ?? undefined
}

export function stagedChangeIdOf(answer: string): string | undefined {
  const parsed = parsedStagedChangeId(answer)
  if (parsed) return parsed
  // A stored answer cut short, or a shape not known here: the patterns. The MCP server may put Zernio's JSON in a string, so its quotes and line
  // breaks may be escaped. The first match in the text: Zernio writes a change's id before the values Madison sent.
  const text = answer.replaceAll('\\n', ' ').replaceAll('\\"', '"')
  const found = STAGED_CHANGE_IDS.map((pattern) => pattern.exec(text)).filter((match) => match !== null)
  return found.sort((a, b) => a.index - b.index)[0]?.[1]
}

/**
 * The ids of the ad changes one conversation staged, read from its own event log: a call of a stageable write (v1 or
 * v2, through a gateway or not), and the answer to that call naming the change. Nothing else is stored, so a
 * conversation from before this existed is covered too.
 */
export function stagedChangeIdsOf(events: StoredEvent[]): string[] {
  const stagingCalls = new Set<string>()
  const ids = new Set<string>()
  for (const { type, payload } of events) {
    if (type === 'assistant.message' && Array.isArray(payload.content)) {
      for (const block of payload.content as ContentBlock[]) {
        if (
          block.type === 'tool_use' &&
          typeof block.name === 'string' &&
          typeof block.id === 'string' &&
          isZernioStagingCall(block.name, block.input)
        )
          stagingCalls.add(block.id)
      }
    }
    if (type !== 'tool.result' || payload.isError === true || typeof payload.toolUseId !== 'string' || !stagingCalls.has(payload.toolUseId))
      continue
    const id = stagedChangeIdOf(typeof payload.content === 'string' ? payload.content : '')
    if (id) ids.add(id)
  }
  return [...ids]
}

type ZernioCall = (url: string, method: 'GET' | 'POST' | 'DELETE', options?: { body?: string; timeoutMs?: number }) => Promise<ZernioReply>
/** Time, for the wait on a job; tests give their own. */
type Clock = { now: () => number; sleep: (ms: number) => Promise<void> }
const realClock: Clock = { now: Date.now, sleep: (ms) => new Promise((done) => setTimeout(done, ms)) }

export function adChangesClient({
  apiKey,
  api = 'v2',
  fetchImpl = fetch,
  clock = realClock,
  known = new Map(),
  turn = confirmTurns(),
  memory = resultMemory(),
}: {
  apiKey: string | null
  api?: ZernioApiVersion
  fetchImpl?: typeof fetch
  clock?: Clock
  /** Kept by a caller that makes a client for each call. */
  known?: KnownIds
  turn?: ConfirmTurn
  /** Kept as `known`: what was read of the results, and the creates that were sent. */
  memory?: ResultMemory
}): AdChangesClient {
  /** How many reads Zernio refused for Madison's own login. */
  let refusedReads = 0
  const call: ZernioCall = async (url, method, { body, timeoutMs = 120_000 } = {}) => {
    if (!apiKey) return { status: 503, body: { error: 'Madison has no access to Zernio now. An owner can change that in Settings.' } }
    const res = await fetchImpl(url, {
      method,
      headers: { authorization: `Bearer ${apiKey}`, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
      ...(body !== undefined ? { body } : {}),
      signal: AbortSignal.timeout(timeoutMs),
    })
    if (method === 'GET' && (res.status === 401 || res.status === 403)) refusedReads += 1
    const text = await res.text()
    try {
      return { status: res.status, body: text ? JSON.parse(text) : null }
    } catch {
      const next = method === 'GET' ? 'Try again in a minute.' : 'Check the ad account before you try again.'
      const shown = `Zernio did not answer as expected. ${next}`
      const { text: error } = reportError({ where: `Zernio ad changes, answer ${res.status}`, error: text.slice(0, 500), text: shown })
      return { status: res.status, body: { error } }
    }
  }
  const { summaries, detail, campaigns, approve, reject, record, job } = api === 'v1' ? v1Changes(call) : v2Changes(call, clock, known)

  /** The record itself; null when Zernio has none (any more), undefined for no clear answer. */
  const recordOf = async (read: () => Promise<{ status: number; body: unknown }>): Promise<Json | null | undefined> => {
    const { status, body } = await read()
    if (status === 404) return null
    return status === 200 && isObject(body) ? body : undefined
  }
  const result = resultReader({
    memory,
    now: clock.now,
    readChange: (id) => recordOf(() => record(id)),
    readJob: (id) => recordOf(() => job(id)),
  })

  /** Why a change that takes a turn in its ad account is not sent now; null when it can go. */
  const heldUp = async (
    account: string,
    changeId: string,
    before: readonly EarlierConfirm[],
    deadline: number,
  ): Promise<ZernioReply | null> => {
    const since = clock.now() - JOB_MOST_MS
    memory.creates = memory.creates.filter(({ at }) => at > since)
    const told = before.filter((one) => one.at > since && accountKey(one.adAccountId) === account)
    const own = memory.creates.filter((one) => one.account === account)
    const open = new Map<string, OpenConfirm>([...told, ...own].map((one) => [one.changeId, one]))
    // Its own earlier confirm did not take when the change is still staged.
    open.delete(changeId)
    for (const one of open.values()) {
      if (clock.now() > deadline - SEND_MS) return TOO_LATE
      const { state } = await result(one, { atOnce: true })
      if (state === 'in_progress') return ACCOUNT_BUSY
      // One without an answer is enough to wait for: the others are not asked while Zernio is out.
      if (state === 'later') return BEFORE_UNKNOWN
      memory.creates = memory.creates.filter((mine) => mine.changeId !== one.changeId)
      // The Zernio of now does not know a change of another login: that is no answer to keep for the one that does.
      if (state === 'unknown') memory.kept.delete(one.changeId)
    }
    return null
  }

  /** The change of now, when it has the values that the person saw. Else why it is not confirmed: they are other ones, or cannot be compared. */
  const asSeen = async (changeId: string, seen: string): Promise<{ change: Json } | { refusal: ZernioReply }> => {
    const refusal = (status: number, why: string) => ({ refusal: notConfirmed(status, why) })
    const refusedBefore = refusedReads
    let timer: ReturnType<typeof setTimeout> | undefined
    const late = new Promise<'late'>((resolve) => (timer = setTimeout(() => resolve('late'), COMPARE_MS)))
    const now = await Promise.race([detail({ id: changeId }), late])
      .catch(() => 'late' as const)
      .finally(() => clearTimeout(timer))
    if (now === null) return refusal(409, 'This change is not open any more. Look at the list again.')
    if (now !== 'late' && !now.unread && seen === now.version) return { change: now }
    if ((now === 'late' || now.unread) && refusedReads > refusedBefore)
      return refusal(503, 'Zernio does not accept this Madison. Check Zernio in Settings.')
    if (now === 'late' || now.unread) return refusal(503, 'Zernio did not give its values now. Try again in a minute.')
    if (now.biddingUnread)
      return refusal(503, 'Its values changed, or Zernio did not give all of them. Look at the list and confirm it again.')
    return refusal(409, 'Its values changed. Look at the list and confirm it again.')
  }

  return {
    listStaged: async (only) => {
      if (only && only.length === 0) return { status: 200, body: { changes: [] } }
      const wanted = only && new Set(only)
      const found: Json[] = []
      const open: string[] = []
      let cursor: string | undefined
      // The list is the whole team's, newest first, so a conversation's older change can sit pages down.
      for (let page = 0; page < MAX_PAGES; page += 1) {
        const list = await summaries(cursor)
        if ('status' in list) return list
        open.push(...list.rows.map((row) => String(row.id)))
        found.push(...(wanted ? list.rows.filter((row) => wanted.has(String(row.id))) : list.rows))
        cursor = list.cursor
        if (!wanted || !cursor || found.length === wanted.size) break
      }
      const changes = await Promise.all(found.map(detail))
      return { status: 200, body: { changes: changes.filter((change) => change !== null) }, open }
    },
    campaignsOf: async (changeId) => (isChangeId(changeId) ? campaigns(changeId) : null),
    results: async (confirms) => {
      const states: (AdChangeState & { changeId: string })[] = []
      const known = confirms.filter(({ changeId }) => isChangeId(changeId))
      for (let at = 0; at < known.length; at += RESULTS_AT_ONCE)
        states.push(
          ...(await Promise.all(
            known.slice(at, at + RESULTS_AT_ONCE).map(async (one) => ({ ...(await result(one)), changeId: one.changeId })),
          )),
        )
      return states
    },
    decide: async (changeId, decision, seen, before = []) => {
      if (!isChangeId(changeId)) return { status: 400, body: { error: 'Invalid change id' } }
      if (decision === 'reject') return reject(changeId)
      if (!apiKey) return approve(changeId, 0, false)
      if (!seen) return notConfirmed(409, 'The page does not have its values. Reload the page, then confirm again.')
      // The wait for a job counts from here, so that the answer comes before the web app gives up.
      const deadline = clock.now() + APPROVE_MS
      const reply = await turn(async () => {
        // One that waited is asked for again and again: its own values are read when it can go.
        const waitsIn = memory.waiting.get(changeId)
        const waits = waitsIn === undefined ? null : await heldUp(waitsIn, changeId, before, deadline)
        if (waits) return waits
        memory.waiting.delete(changeId)
        const read = await asSeen(changeId, seen)
        if ('refusal' in read) return read.refusal
        const account = takesTurnInAccount(read.change) ? accountKey(read.change.adAccountId) : null
        const refusal = account === null || waitsIn === account ? null : await heldUp(account, changeId, before, deadline)
        if (refusal) {
          memory.waiting.set(changeId, account!)
          return refusal
        }
        // The page and the web app give up soon: a confirm that goes out now would look like one that did not.
        if (clock.now() > deadline - SEND_MS) return TOO_LATE
        const answer = await approve(changeId, deadline, read.change.creates === true)
        // What was read of an earlier confirm of this change, also while this one was sent, says nothing about this one.
        memory.kept.delete(changeId)
        // Not told as ended: the next one of this ad account asks first.
        if (account !== null && answer.status === 504) {
          const { jobId } = (isObject(answer.body) && isObject(answer.body.details) ? answer.body.details : {}) as { jobId?: string }
          memory.creates.push({ account, changeId, jobId, at: clock.now() })
        }
        const isRefused = answer.status >= 400 && answer.status !== 504 && !hasJob(answer.body)
        const after = isRefused ? await recordOf(() => record(changeId)).catch(() => undefined) : undefined
        return { ...answer, change: read.change, ...(typeof after?.status === 'string' ? { changeStatus: after.status } : {}) }
      })
      return reply ?? notConfirmed(503, 'Another confirm still runs in this workspace. Try again in a minute.')
    },
  }
}

type ChangesApi = {
  /** One page of the staged changes, or Zernio's refusal. */
  summaries: (cursor?: string) => Promise<{ rows: Json[]; cursor?: string } | ZernioReply>
  /** A listed change with its diff, as the web app reads it; null when it is staged no more. */
  detail: (summary: Json) => Promise<Json | null>
  /** The network's ids of the campaigns of a staged change; null when they are not known. */
  campaigns: (id: string) => Promise<string[] | null>
  approve: (id: string, deadline: number, creates: boolean) => Promise<ZernioReply>
  reject: (id: string) => Promise<ZernioReply>
  /** The change as Zernio has it now, whatever its status, and the job of a long write. */
  record: (id: string) => Promise<ZernioReply>
  job: (id: string) => Promise<ZernioReply>
}

/** How long the read of the values before a confirm may take. */
const COMPARE_MS = 20_000

const notConfirmed = (status: number, why: string): ZernioReply => ({
  status,
  body: { error: `Not confirmed. ${why}`, code: status === 409 ? 'invalid_resource_state' : 'temporarily_unavailable' },
})

const TOO_LATE = notConfirmed(503, 'Zernio was too slow, so nothing was sent. Try again in a minute.')

/** Nothing was sent, and nothing is wrong: the change goes when the write before it has ended. */
const ACCOUNT_BUSY: ZernioReply = {
  status: 409,
  body: { error: 'Not confirmed. Another ad is still being created in this ad account.', code: 'ad_account_busy' },
}
const BEFORE_UNKNOWN: ZernioReply = {
  status: 503,
  body: { error: 'Not confirmed. Zernio did not say if the ad before it is done.', code: 'ad_account_busy' },
}

const cursorOf = (value: unknown) => (typeof value === 'string' ? value : undefined)
const cursorQuery = (cursor?: string) => (cursor ? `&cursor=${encodeURIComponent(cursor)}` : '')

/** The way back to v1 (`MCP_ZERNIO_URL`, docs/internals/agent-api.md). */
function v1Changes(call: ZernioCall): ChangesApi {
  return {
    summaries: async (cursor) => {
      const list = await call(`${ZERNIO_V1_CHANGES}?limit=${LIST_LIMIT}${cursorQuery(cursor)}`, 'GET')
      const body = list.body as { changes?: Json[]; nextCursor?: unknown } | null
      return list.status === 200 && Array.isArray(body?.changes) ? { rows: body.changes, cursor: cursorOf(body.nextCursor) } : list
    },
    detail: async (summary) => {
      const read = await call(`${ZERNIO_V1_CHANGES}/${String(summary.id)}`, 'GET')
      const change = (read.body as { change?: Json } | null)?.change
      // Decided between the two reads.
      if (read.status === 404 || (change?.status !== undefined && change.status !== 'staged')) return null
      if (read.status !== 200 || !change || !Array.isArray(change.diff)) return { ...summary, diff: [], unread: true }
      const { diff: own, type, targetId, accountId, adAccountId, body, request } = change
      const diff = v1DiffOf(change)
      const version = versionOf([diff, type, targetId, accountId, adAccountId, own, body, request])
      // The list gives the summary; a read by the id alone takes it from the change.
      return { ...('type' in summary ? {} : change), ...summary, diff, version }
    },
    // v1 does not say it without more reads: no change is named in another chat.
    campaigns: async () => [],
    approve: async (id, deadline) => {
      const reply = await call(`${ZERNIO_V1_CHANGES}/${id}/confirm`, 'POST', {
        body: '{}',
        timeoutMs: Math.max(1, deadline - Date.now()),
      }).catch(() => NO_ANSWER)
      const receipt = reply.body as Json | null
      return reply.status < 400 && (reply.status !== 200 || !receipt || receipt.error) ? NOT_STATED : reply
    },
    reject: (id) => call(`${ZERNIO_V1_CHANGES}/${id}`, 'DELETE'),
    record: async (id) => {
      const { status, body } = await call(`${ZERNIO_V1_CHANGES}/${id}`, 'GET', { timeoutMs: RESULT_READ_MS })
      return { status, body: (body as { change?: Json } | null)?.change ?? null }
    },
    // v1 has none: its confirm waits for the write.
    job: async () => ({ status: 404, body: null }),
  }
}

const NO_ANSWER: ZernioReply = {
  status: 504,
  body: { error: 'Zernio did not answer, so this change may be on the ad network. Check the ad account before you stage it again.' },
}

/** Zernio took the confirm and did not say how it ended: never told as done. */
const NOT_STATED: ZernioReply = {
  status: 504,
  body: { error: 'Zernio did not say if this change is done. Check the ad account before you stage it again.' },
}

/** How long an approve may take, the confirm and the wait for its job together: the web app gives up after 120 s. */
const APPROVE_MS = 100_000
/** A confirm is sent only with so much of that time left. */
const SEND_MS = 30_000
/** A person waits so long for a job that ends soon. One that takes longer is told as in progress, and its result is read later. */
const JOB_WAIT_MS = 10_000
const JOB_POLL_MS = 3_000
const RESULT_READ_MS = 10_000

function v2Changes(call: ZernioCall, { now, sleep }: Clock, known: KnownIds): ChangesApi {
  const changes = `${ZERNIO_V2}/ads/changes`
  /** `again`: false where a part of the change can be there. */
  const refused = (reply: ZernioReply, again = true): ZernioReply => {
    const body = wireErrorOf(reply.body)
    const words = isObject(body) ? limitWords({ code: body.code, message: body.error }, again) : null
    return { status: reply.status, body: words ? { ...(body as Json), error: words } : body }
  }

  // An object's platform ids never change, and the panel reads the list again every 30 s.
  const readIds: ReadPlatformIds = (path, zernioId) => {
    const key = `${path}/${zernioId}`
    const cached = known.get(key)
    if (cached) return cached
    const read = call(`${ZERNIO_V2}/${key}`, 'GET')
      .then(({ status, body }) => {
        const row = (status === 200 ? body : null) as Json | null
        const id = row?.[PLATFORM_ID_FIELD[path]]
        const text = (value: unknown) => (typeof value === 'string' ? value : null)
        return row ? { id: text(id), adAccountId: text(row.platformAdAccountId), campaignId: text(row.platformCampaignId) } : null
      })
      .catch(() => null)
    known.set(key, read)
    void read.then((ids) => {
      if (!ids) known.delete(key)
    })
    return read
  }

  const readBidding: ReadBidding = (campaignId) =>
    call(`${ZERNIO_V2}/campaigns/${encodeURIComponent(campaignId)}/bidding`, 'GET')
      .then(({ status, body }) => (status === 200 ? (body as Json | null) : null))
      .catch(() => null)

  /** A write Zernio answered as done: refused when some of its items failed, since Zernio answers 200 for those too. */
  const done = (body: unknown, result: unknown): ZernioReply => {
    const failure = partFailureOf(result)
    return failure ? { status: 409, body: failure } : { status: 200, body }
  }

  /** The job of a confirmed change: done, failed, or in progress after a short wait. */
  const outcomeOfJob = async (jobId: string, deadline: number): Promise<ZernioReply> => {
    while (now() < deadline) {
      // Zernio has the change by now, so a read that fails is tried again: it says nothing about the write.
      const reply = await call(`${ZERNIO_V2}/jobs/${jobId}`, 'GET', { timeoutMs: RESULT_READ_MS }).catch(() => null)
      const job = (reply?.status === 200 ? reply.body : null) as Json | null
      if (job?.status === 'succeeded') return done(job, job.result)
      if (job?.status === 'failed') {
        const state = stateOfJob(job, jobId)
        if (state.state !== 'failed')
          return {
            status: 504,
            body: {
              error: 'Zernio does not know if this change is done. Check the ad account before you stage it again.',
              code: 'change_outcome_unknown',
              details: { jobId },
            },
          }
        const [first] = Array.isArray(job.errors) ? (job.errors as unknown[]) : []
        // What Zernio says that the write left on the ad network.
        const details = isObject(first) && isObject(first.details) ? first.details : {}
        return { status: 502, body: { error: state.reason, details: { ...details, jobId } } }
      }
      await sleep(JOB_POLL_MS)
    }
    return {
      status: 504,
      body: {
        error: 'Zernio accepted this change and is still writing it. Check the ad account in a few minutes before you stage it again.',
        code: 'change_in_progress',
        details: { jobId },
      },
    }
  }

  return {
    summaries: async (cursor) => {
      const list = await call(`${changes}?status=staged&limit=${LIST_LIMIT}${cursorQuery(cursor)}`, 'GET')
      const body = list.body as { data?: Json[]; pagination?: { nextCursor?: unknown } } | null
      return list.status === 200 && Array.isArray(body?.data)
        ? { rows: body.data, cursor: cursorOf(body.pagination?.nextCursor) }
        : refused(list)
    },
    detail: async (summary) => {
      const { status, body } = await call(`${changes}/${String(summary.id)}`, 'GET')
      const change = body as Json | null
      if (status === 404 || (status === 200 && change?.status !== 'staged')) return null
      if (status === 200 && change) return wireChangeOf(change, { readIds, readBidding })
      // Never an empty diff here: the panel reads one as "nothing changes".
      const unread = {
        field: 'values not read',
        before: null,
        after: `Zernio did not answer (${status}). Reload before you publish.`,
        beforeAvailable: false,
      }
      return { ...(await wireChangeOf(summary, { readIds, readBidding })), diff: [unread], unread: true, version: undefined }
    },
    campaigns: async (id) => {
      const { status, body } = await call(`${changes}/${id}`, 'GET')
      return status === 200 && body ? campaignsOfChange(body as Json, readIds) : null
    },
    approve: async (id, deadline, creates) => {
      let reply: ZernioReply
      try {
        // The operation takes no body.
        reply = await call(`${changes}/${id}/confirm`, 'POST', { timeoutMs: Math.max(1, deadline - now()) })
      } catch {
        return NO_ANSWER
      }
      if (reply.status >= 400) return refused(reply, !creates)
      const answer = reply.body as Json | null
      if (reply.status === 202 && isJobId(answer?.id)) return outcomeOfJob(answer.id, Math.min(deadline, now() + JOB_WAIT_MS))
      return answer?.status === 'confirmed' ? done(answer, answer.result) : NOT_STATED
    },
    reject: async (id) => {
      const reply = await call(`${changes}/${id}`, 'DELETE')
      return reply.status >= 400 ? refused(reply) : reply
    },
    record: (id) => call(`${changes}/${id}`, 'GET', { timeoutMs: RESULT_READ_MS }),
    job: (id) => call(`${ZERNIO_V2}/jobs/${id}`, 'GET', { timeoutMs: RESULT_READ_MS }),
  }
}
