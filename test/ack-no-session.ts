import { writeJson, type Paths } from '../src/store.ts'
import type { Ack } from '../src/findings/acks.ts'

/** Acknowledges T-NO-SESSION for the members, for a test whose members run no session and which is not about that. */
export function ackNoSession(p: Paths, members: readonly string[]): void {
  const at = new Date()
  const acks: readonly Ack[] = members.map((subject) => ({ rule: 'T-NO-SESSION', subject, until: new Date(at.getTime() + 24 * 3_600_000).toISOString(), reason: 'the test runs no session', at: at.toISOString() }))
  writeJson(p.acks, acks)
}
