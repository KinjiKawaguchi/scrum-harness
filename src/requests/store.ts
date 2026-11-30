import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import { readJson, withLock, writeJson, type Paths } from '../store.ts'
import { isRequestId, newRequestId } from './model.ts'
import type { OwnerRequest } from './types.ts'

export function requestsDir(p: Paths): string {
  return join(p.dir, 'requests')
}

const isTime = (value: unknown): boolean => typeof value === 'string' && !Number.isNaN(Date.parse(value))
const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null

/** Whether a stored value has the shape the harness relies on. A file edited by hand into another shape is skipped, not trusted. */
const isRequest = (value: unknown): value is OwnerRequest => {
  if (!isObject(value)) return false
  const { id, title, kind, waiting, createdAt, messages, options, blocks } = value
  return (
    typeof id === 'string' &&
    typeof title === 'string' &&
    (kind === 'question' || kind === 'proposal') &&
    (waiting === 'owner' || waiting === 'team') &&
    isTime(createdAt) &&
    Array.isArray(messages) &&
    messages.every((one) => isObject(one) && typeof one.from === 'string' && typeof one.text === 'string' && isTime(one.at)) &&
    Array.isArray(options) &&
    options.every((one) => isObject(one) && typeof one.key === 'string' && typeof one.text === 'string') &&
    Array.isArray(blocks) &&
    blocks.every((one) => typeof one === 'string')
  )
}

/** Reads every request, newest first. Files that cannot be read, or whose name is not a request id, are skipped. */
export function readRequests(p: Paths): readonly OwnerRequest[] {
  const dir = requestsDir(p)
  let names: readonly string[]
  try {
    names = readdirSync(dir).filter((name) => name.endsWith('.json') && isRequestId(name.slice(0, -5)))
  } catch {
    return []
  }
  return names
    .flatMap((name) => {
      const value = readJson<unknown>(join(dir, name), null)
      return isRequest(value) ? [value] : []
    })
    .toSorted((a, b) => b.createdAt.localeCompare(a.createdAt))
}

export function readRequest(p: Paths, id: string): OwnerRequest | null {
  if (!isRequestId(id)) return null
  const value = readJson<unknown>(join(requestsDir(p), `${id}.json`), null)
  return isRequest(value) ? value : null
}

export function writeRequest(p: Paths, request: OwnerRequest): void {
  if (!isRequestId(request.id)) throw new Error(`not a request id: ${request.id}`)
  writeJson(join(requestsDir(p), `${request.id}.json`), request)
}

/** What a writer tells its caller when the request's lock could not be had in time: the caller runs it again (the node retries). */
export const REQUEST_BUSY = 'the request is being changed by another writer, try again'

/** How long a writer waits for the request's lock; a change takes a few milliseconds, so a longer wait means a holder that is stuck. */
const REQUEST_LOCK_WAIT_MS = 1000

/**
 * Runs `work` while holding the lock of one request. Every change of a request that is already stored (the owner's answer, a reply, a close) reads it, changes
 * it and writes it back, so two of them at once, in the harness's node and in a command, would each write a copy made from the same read, and the later one
 * would take away the earlier one's change. Under the lock the read happens after the other writer's write. Null when the lock could not be had in time; the
 * caller then asks to run it again (503 for the node, which retries). The lock file is `<id>.lock` beside the request, which `readRequests` does not read.
 */
export function withRequestLock<T>(p: Paths, id: string, work: () => T): { readonly value: T } | null {
  if (!isRequestId(id)) throw new Error(`not a request id: ${id}`)
  return withLock(join(requestsDir(p), `${id}.lock`), REQUEST_LOCK_WAIT_MS, work)
}

/** An id that no stored request has. A collision needs the same second and the same four characters, so a few tries are plenty. */
export function freshRequestId(p: Paths, now: Date): string {
  const ids = Array.from({ length: 5 }, () => newRequestId(now))
  return ids.find((id) => readRequest(p, id) === null) ?? ids[0] ?? newRequestId(now)
}
