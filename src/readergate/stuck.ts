import type { Config } from '../config.ts'
import { makeFinding, type Finding } from '../findings/types.ts'
import type { ReaderRecord } from './record.ts'
import type { MisorderedPull } from './ready.ts'

export const STUCK_RULE = 'M-MERGE-READY-STUCK'
export const ORDER_RULE = 'M-MERGE-READY-ORDER'

const minutesSince = (from: string, now: Date): number => Math.max(0, Math.floor((now.getTime() - Date.parse(from)) / 60_000))

/** The time as the finding says it: the day and the minute, in UTC. */
const timeText = (iso: string): string => `${iso.slice(0, 16).replace('T', ' ')}Z`

/**
 * M-MERGE-READY-STUCK: a pull request (`readerGate.repos`) is open, not a draft, carries the handoff label, and passes the check for a lead train (so no other rule says what
 * stops it), and has carried the label for `readerGate.stuckMinutes` minutes: no train has taken it, and nothing says so. For the lead. The key holds the head, so that a new head
 * is a new finding.
 */
export function lintMergeStuck(record: ReaderRecord | null, config: Config, now: Date): readonly Finding[] {
  const gate = config.readerGate
  if (gate === undefined || record?.ready === undefined) return []
  return Object.entries(record.ready).flatMap(([repo, pulls]) =>
    Object.entries(pulls).flatMap(([number, pull]) => {
      const minutes = minutesSince(pull.since, now)
      if (Number.isNaN(Date.parse(pull.since)) || minutes < gate.stuckMinutes) return []
      const subject = `${repo}#${number}`
      return [
        makeFinding({
          rule: STUCK_RULE,
          subject,
          keySuffix: pull.head,
          severity: 'medium',
          minutes,
          message: `${subject} (head ${pull.head.slice(0, 12)}) has carried the handoff label since ${timeText(pull.since)} (${minutes} minutes) and passes the check for a lead train, but no train has taken it: ${pull.title}`,
          fix: `Tell the lead, who looks at why the train left it (the label was put on before the go, or the train has not looked again); ${pull.url}`,
        }),
      ]
    }),
  )
}

/** What is wrong with the order, as the finding says it. */
function orderText(order: MisorderedPull): string {
  if (order.kind === 'after-label') return `the go was written at ${timeText(order.goAt ?? order.labelAt)}, after the label`
  return order.goAt === null ? 'the branch was force-pushed after the label' : `the head moved after the go (written at ${timeText(order.goAt)})`
}

/**
 * M-MERGE-READY-ORDER: a pull request (`readerGate.repos`) is open, not a draft, and carries the handoff label, but its go does not stand because of the order: the go that names its
 * head was written after the label was put on, or the head moved (or the branch was force-pushed) after the go. A lead train turns such a pull request away once, and nothing says so.
 * For the lead, at once (no waiting time). The key holds the head, so that a new head is a new finding.
 */
export function lintMergeOrder(record: ReaderRecord | null, config: Config): readonly Finding[] {
  if (config.readerGate === undefined || record?.misordered === undefined) return []
  return Object.entries(record.misordered).flatMap(([repo, pulls]) =>
    Object.entries(pulls).map(([number, pull]) => {
      const subject = `${repo}#${number}`
      return makeFinding({
        rule: ORDER_RULE,
        subject,
        keySuffix: pull.head,
        severity: 'medium',
        message: `${subject} (head ${pull.head.slice(0, 12)}) has carried the handoff label since ${timeText(pull.labelAt)}, but its go does not stand: ${orderText(pull)}: ${pull.title}`,
        fix: `Take the label off and put it on again once the go that names the head is written (the go comes first, then the label); ${pull.url}`,
      })
    }),
  )
}
