import { SCRUM_CLI } from '../cli-path.ts'
import type { Config } from '../config.ts'
import { makeFinding, type Finding } from '../findings/types.ts'
import { titleLine } from '../title-line.ts'
import type { ReaderRecord } from './record.ts'

export const READER_RULE = 'M-READER-WAITS'
/** The longest an acknowledgement of the rule lasts, in milliseconds. */
export const READER_ACK_MAX_MS = 2 * 3_600_000

const minutesSince = (from: string, now: Date): number => Math.max(0, Math.floor((now.getTime() - Date.parse(from)) / 60_000))

/** The reason an acknowledgement of the rule has to give, for the pull request it names. */
export const readerAckReason = (subject: string): string => `reader is reading ${subject}`

/**
 * M-READER-WAITS: a pull request is green, closes an issue that needs the reader's PASS, and has had none for its head for `readerGate.minutes` minutes: the readers may
 * not know of it. For the lead, who sends it to the reader. The key holds the head, so that a new head is a new finding.
 */
export function lintReaderWaits(record: ReaderRecord | null, config: Config, now: Date): readonly Finding[] {
  const gate = config.readerGate
  if (gate === undefined || record === null) return []
  const readers = gate.readers.join(' or ')
  return Object.entries(record.repos).flatMap(([repo, waiting]) =>
    Object.entries(waiting).flatMap(([number, pull]) => {
      const minutes = minutesSince(pull.since, now)
      if (Number.isNaN(Date.parse(pull.since)) || minutes < gate.minutes) return []
      const subject = `${repo}#${number}`
      return [
        makeFinding({
          rule: READER_RULE,
          subject,
          keySuffix: pull.head,
          severity: 'medium',
          minutes,
          message: `${subject} (head ${pull.head.slice(0, 12)}) is green and has waited ${minutes} minutes for the PASS of ${readers}: ${titleLine(pull.title)}`,
          fix: `Send ${readers} the pull request and its head (SendMessage). If one of them is reading it, run ${SCRUM_CLI} ack ${READER_RULE} ${subject} --for 2h --reason "${readerAckReason(subject)}"`,
        }),
      ]
    }),
  )
}

/** Whether `name` is one of the configured readers (the names are written in the issue body and the PASS line, in any case). */
export const isReader = (config: Config, name: string): boolean => config.readerGate?.readers.some((one) => one.toLowerCase() === name.toLowerCase()) === true

/** The pull requests that wait for a reader's PASS at their head, as `<repository>#<number>` with the title, oldest first; none when no read has been made. */
export function readerWork(record: ReaderRecord | null): readonly string[] {
  if (record === null) return []
  return Object.entries(record.repos)
    .flatMap(([repo, waiting]) => Object.entries(waiting).map(([number, pull]) => ({ subject: `${repo}#${number}`, pull })))
    .sort((a, b) => Date.parse(a.pull.since) - Date.parse(b.pull.since))
    .map(({ subject, pull }) => `${subject} (${titleLine(pull.title)})`)
}

/** Why an acknowledgement of the rule is refused, or null: the reason is the fixed phrase for the pull request, and it lasts at most two hours. */
export function readerAckRefusal(subject: string, reason: string, forMs: number): string | null {
  if (reason !== readerAckReason(subject)) return `The reason of a ${READER_RULE} acknowledgement must be "${readerAckReason(subject)}"`
  if (forMs > READER_ACK_MAX_MS) return `A ${READER_RULE} acknowledgement lasts at most 2 hours`
  return null
}
