import type { Config } from '../config.ts'
import { makeFinding, type Finding } from '../findings/types.ts'
import type { GrantRead, Ports } from '../ports/index.ts'
import { readJson, writeJson } from '../store.ts'

/** What the node last listed of the grants of agent keys, and when. */
export type GrantRecord = { readonly at: string; readonly grants: readonly GrantRead[] }

/** A Worker whose key stops working within this many days is told about while there is time to have a new one granted. */
export const WARN_DAYS = 14

const isGrant = (value: unknown): value is GrantRead =>
  typeof value === 'object' && value !== null && ['team', 'agent', 'state', 'expiresAt'].every((key) => typeof (value as Record<string, unknown>)[key] === 'string')

export function readGrantRecord(path: string): GrantRecord | null {
  const stored = readJson<unknown>(path, null) as { at?: unknown; grants?: unknown } | null
  return stored !== null && typeof stored.at === 'string' && Array.isArray(stored.grants) && stored.grants.every(isGrant) ? { at: stored.at, grants: stored.grants } : null
}

/** Asks the node for its grants and keeps the answer. Returns why it could not, and then keeps what it had. Null when the team has no `launch.ticket.grants`, or it worked. */
export function refreshGrants(ports: Ports, path: string, now: Date): string | null {
  if (ports.grants === null) return null
  try {
    writeJson(path, { at: now.toISOString(), grants: ports.grants.list() } satisfies GrantRecord)
    return null
  } catch (error) {
    return (error instanceof Error ? error.message : String(error)).slice(0, 300)
  }
}

const DAY_MS = 86_400_000

/**
 * M-WORKER-KEY-EXPIRES: the team's ticket Worker has a key that works and stops working within `WARN_DAYS` days, and no other key of it works for longer. Medium: the
 * sessions of the team can no longer reach the node's tools the day it stops, and a grant takes a person to make (a key, a check, the node owner's command).
 */
export function lintWorkerKeys(record: GrantRecord | null, config: Config, now: Date): readonly Finding[] {
  const worker = config.launch?.ticket?.agent
  if (record === null || worker === undefined) return []
  const working = record.grants.filter((grant) => grant.agent.toLowerCase() === worker.toLowerCase() && grant.state === 'active' && Date.parse(grant.expiresAt) > now.getTime())
  if (working.length === 0) return []
  const last = Math.max(...working.map((grant) => Date.parse(grant.expiresAt)))
  const days = (last - now.getTime()) / DAY_MS
  if (days > WARN_DAYS) return []
  return [
    makeFinding({
      rule: 'M-WORKER-KEY-EXPIRES',
      subject: worker,
      severity: 'medium',
      message: `The key of ${worker} stops working at ${new Date(last).toISOString()} (in ${Math.max(0, Math.floor(days))} days), and no other key of it is granted for longer`,
      fix: `Make a new key with \`agency agent-key new\` on each machine its sessions run on and have the node's owner grant it with \`agency agent-key add\``,
    }),
  ]
}
