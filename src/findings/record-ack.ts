import { addAck, type Ack } from './acks.ts'
import { appendLine, readJson, writeJson, type Paths } from '../store.ts'

/** Records an acknowledgement in the list of the state directory and in the event log. */
export function recordAck(p: Paths, ack: Ack, now: Date): void {
  writeJson(p.acks, addAck(readJson<readonly Ack[]>(p.acks, []), ack, now))
  appendLine(p.events, JSON.stringify({ at: ack.at, type: 'acked', rule: ack.rule, subject: ack.subject, until: ack.until, reason: ack.reason }))
}
