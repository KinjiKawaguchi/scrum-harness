import type { Config } from '../config.ts'
import { makeFinding, type Finding } from '../findings/types.ts'
import { failingText } from '../mainwatch/evaluate.ts'
import type { MainRecord } from '../mainwatch/record.ts'
import { titleLine } from '../title-line.ts'
import type { ReaderRecord } from './record.ts'
import type { MisorderedPull } from './ready.ts'

export const STUCK_RULE = 'M-MERGE-READY-STUCK'
export const ORDER_RULE = 'M-MERGE-READY-ORDER'

const minutesSince = (from: string, now: Date): number => Math.max(0, Math.floor((now.getTime() - Date.parse(from)) / 60_000))

/** The time as the finding says it: the day and the minute, in UTC. */
const timeText = (iso: string): string => `${iso.slice(0, 16).replace('T', ' ')}Z`

/**
 * What holds a pull request that passes the check for a lead train, as far as the harness can read it: a red main branch of its repository (a train merges only a fix then), with
 * the check that fails. What it cannot read (a pause, a held train, a train of one that is not allowed) is named as what to look at when main is green.
 */
export function holdText(repo: string, main: MainRecord | null | undefined): string {
  const state = main?.repos[repo]
  if (state?.redSince != null) return `Main of ${repo} is red since ${timeText(state.redSince)} (${failingText(state.failing)}), and a train merges only a fix meanwhile.`
  return state === undefined ? 'Whether main is red is not known here.' : 'Main is green, so look at a pause, a held train, and whether a train of one is allowed.'
}

/**
 * M-MERGE-READY-STUCK: a pull request (`readerGate.repos`) is open, not a draft, carries the handoff label, and passes the check for a lead train (so no other rule says what
 * stops it), and has carried the label for `readerGate.stuckMinutes` minutes: no train has taken it, and nothing says so. For the lead. The key holds the head, so that a new head
 * is a new finding.
 */
export function lintMergeStuck(record: ReaderRecord | null, config: Config, now: Date, main?: MainRecord | null): readonly Finding[] {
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
          message: `${subject} (head ${pull.head.slice(0, 12)}) has carried the handoff label since ${timeText(pull.since)} (${minutes} minutes) and passes the check for a lead train, but no train has taken it: ${titleLine(pull.title)}. ${holdText(repo, main)}`,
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
        message: `${subject} (head ${pull.head.slice(0, 12)}) has carried the handoff label since ${timeText(pull.labelAt)}, but its go does not stand: ${orderText(pull)}: ${titleLine(pull.title)}`,
        fix: `Take the label off and put it on again once the go that names the head is written (the go comes first, then the label); ${pull.url}`,
      })
    }),
  )
}
