import { withLock } from '../store.ts'
import { freshRequestId, readRequest } from '../requests/store.ts'
import type { RuntimeDeps } from './handle.ts'
import type { RuntimeResponse } from './types.ts'
import { digestOf, dropRecord, ensureWrites, lockPathOf, pruneWrites, putRecord, readRecord, type WriteAnswer, type WriteRecord } from './write-store.ts'

/**
 * `writeId` (agency#1502), the idempotency key of the writes an agent makes through the node (`ask`, `reply`, `close`, `talkReply`). The node sends a write
 * again when a run was not answered in time, and the run it gave up on may still be going, so without this the same `ask` could be filed twice.
 *
 * The same `writeId` for the same call is answered what the first call was answered, whether a result or a refusal, and writes nothing. Another call under it
 * is 409 and changes nothing. A 503 is not an answer: its record is taken away and the write may be sent again. The write runs while the `writeId`'s lock is held,
 * so a second call that comes while the first still runs waits for it, up to 15 seconds, and answers what it answered, or 503 without running.
 *
 * A record is made before the write and finished after it. A write that throws is a 503, which is no answer: its record is taken away (an `ask` keeps its record, which
 * names the request it would have filed, so the next call finds that request or files it under that id). Where a run is gone with its record only started (the process
 * died), the write may or may not have been done: an `ask` is settled by looking for the request under the id chosen before the write (found: answered as the first call would
 * have; not found: it was not done, and it is run now), and any other write is 503 and not run, since nothing says whether it was done.
 */

/** How long a call that finds the first still running waits for it. */
export const WRITE_WAIT_MS = 15_000



/** A call with the key: what `handle` hands over, whichever write it is. */
export type KeyedWrite = { readonly op: 'ask' | 'reply' | 'close' | 'talkReply'; readonly writeId?: string }

const unavailable = (message: string): RuntimeResponse<unknown> => ({ error: { status: 503, message } })

/** Whether the answer says the runtime could not act, which is not an answer to keep. */
const isNotAnswered = (answer: WriteAnswer): boolean => 'error' in answer && answer.error.status === 503

/**
 * Runs `work` once for a `writeId`. `work` receives the id an `ask` is to file its request under (chosen here, before the write), and is the write itself.
 * Without a `writeId` the write runs as it always did.
 */
export function writeOnce(request: KeyedWrite, deps: RuntimeDeps, work: (requestId: string | undefined) => WriteAnswer): RuntimeResponse<unknown> {
  const { writeId } = request
  if (writeId === undefined) return work(undefined)
  const dir = deps.p.writes
  ensureWrites(dir)
  pruneWrites(dir, deps.now)
  const digest = digestOf(request)
  const locked = withLock(lockPathOf(dir, writeId), deps.writeWaitMs ?? WRITE_WAIT_MS, (): RuntimeResponse<unknown> => {
    const found = readRecord(dir, writeId)
    if (found === 'unreadable') return unavailable('the record of this write cannot be read, so it is not known whether it was done; look before writing again')
    if (found === null) return first(dir, writeId, digest, request, deps, work)
    if (found.digest !== digest) return { error: { status: 409, message: 'writeId reused' } }
    if (found.state === 'done' && found.answer !== undefined) return found.answer
    return settle(dir, found, request, deps, work)
  })
  return locked === null ? unavailable('the same write is still running') : locked.value
}

/** The first call under a `writeId`: the record is made, the write runs, and the record is finished with its answer (or taken away on a 503). */
function first(dir: string, writeId: string, digest: string, request: KeyedWrite, deps: RuntimeDeps, work: (requestId: string | undefined) => WriteAnswer, planned?: string): RuntimeResponse<unknown> {
  const requestId = request.op === 'ask' ? (planned ?? freshRequestId(deps.p, deps.now)) : undefined
  const started: WriteRecord = { writeId, digest, at: deps.now.toISOString(), state: 'started', ...(requestId === undefined ? {} : { plan: { id: requestId } }) }
  putRecord(dir, started)
  const answer = ((): WriteAnswer => {
    try {
      return work(requestId)
    } catch (error) {
      // A write that threw ends in a 503 ("could not act"), which is no answer: the same write may be sent again. An `ask` keeps its started record, which names
      // the request it would have filed, so the next call finds it or files it under that id and never files a second. For any other write the record is taken away.
      if (request.op !== 'ask') dropRecord(dir, writeId)
      throw error
    }
  })()
  if (isNotAnswered(answer)) dropRecord(dir, writeId)
  else putRecord(dir, { ...started, state: 'done', answer })
  return answer
}

/** A record that was started and never finished: its run is gone. */
function settle(dir: string, found: WriteRecord, request: KeyedWrite, deps: RuntimeDeps, work: (requestId: string | undefined) => WriteAnswer): RuntimeResponse<unknown> {
  if (found.plan === undefined) return unavailable('the earlier run of this write ended without an answer, and it cannot be told whether it was done; look before writing again')
  if (readRequest(deps.p, found.plan.id) !== null) {
    const answer: WriteAnswer = { result: { id: found.plan.id } }
    putRecord(dir, { ...found, state: 'done', answer })
    return answer
  }
  return first(dir, found.writeId, found.digest, request, deps, work, found.plan.id)
}
