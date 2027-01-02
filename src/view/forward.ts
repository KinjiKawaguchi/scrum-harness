/**
 * The session's side of a command on the records of a team that is judged from a copy. The account of the sessions cannot open that team's state, so the command
 * goes to the entry point of the service account. One that makes a record goes under the name the session was started with and under no other: one that is typed
 * does not make a caller, and with no name nothing is asked, because an empty name stands for a person at a terminal. One that only reads takes no name.
 * Arguments are names, rules, times and switches; what is written in words goes by standard input.
 */
import { basename } from 'node:path'
import type { ServiceEntry } from '../ports/service-entry.ts'
import { locateReading } from './location.ts'
import type { ViewMarker } from './marker.ts'

export type Flags = Readonly<Record<string, string | boolean>>

/** How a command of the command line is said to the entry point. */
export type Request = { readonly words: readonly string[]; readonly input: Readonly<Record<string, string>> | null }

export type Said = { readonly status: number; readonly out: string; readonly err: string }

/** `ack <rule> <subject> (--for <duration> | --until <time>) --reason "<reason>"` */
function ackRequest(positional: readonly string[], flags: Flags): Request | { readonly usage: string } {
  const [rule, subject] = positional
  const text = (name: string): string | null => (typeof flags[name] === 'string' ? (flags[name] as string) : null)
  const reason = text('reason')
  const times = ['for', 'until'].flatMap((name) => {
    const value = text(name)
    return value === null ? [] : [`--${name}`, value]
  })
  if (!rule || !subject || reason === null || times.length === 0) return { usage: 'Usage: scrum ack <rule> <subject> (--for 2h | --until 2026-10-09T22:00+09:00) --reason "<reason>"' }
  return { words: ['ack', rule, subject, ...times], input: { reason } }
}

type Sent = {
  /** Whether the command makes a record, which is made under a name */
  readonly records: boolean
  readonly requestOf: (positional: readonly string[], flags: Flags) => Request | { readonly usage: string }
}

const SENT: Readonly<Record<string, Sent>> = {
  ack: { records: true, requestOf: ackRequest },
  acks: { records: false, requestOf: () => ({ words: ['acks'], input: null }) },
}

const NO_NAME =
  'Nothing is done: the records of this team are written by the service account, which a session calls under the name it was started with (SCRUM_NAME), and none is set. A person runs the command as the service account, with sudo and the password of an administrator.'

const UNKNOWN = 'scrum: whether the command was carried out is unknown. Look at what is recorded before it is run again.'

const NO_ANSWER = 'scrum: the service account did not answer.'

const ofAnswer = (answer: ReturnType<ServiceEntry['call']>, records: boolean): Said => {
  if (answer.kind === 'cut') return { status: 1, out: '', err: `${records ? UNKNOWN : NO_ANSWER}\n` }
  const { status, stdout, stderr } = answer
  // The entry point answers 2 for what it refused before it ran anything. Any other failure may have come after a part of the writing.
  return { status, out: stdout, err: !records || status === 0 || status === 2 ? stderr : `${stderr}${UNKNOWN}\n` }
}

export type Forwarding = {
  readonly marker: ViewMarker
  readonly stateDir: string
  /** The number of the account this process runs as */
  readonly uid: number
  readonly name: string | undefined
  readonly entryOf: (serviceUid: number) => ServiceEntry
}

/** What is said for a command that is the service account's to carry out, or null where this process carries it out itself. */
export function forwarded(command: string, positional: readonly string[], flags: Flags, { marker, stateDir, uid, name, entryOf }: Forwarding): Said | null {
  const sent = Object.hasOwn(SENT, command) ? SENT[command] : undefined
  if (sent === undefined) return null
  const place = locateReading(marker, stateDir)
  if (place === null) return null
  if ('problem' in place) return { status: 1, out: '', err: `Nothing is done: ${place.problem}\n` }
  if (uid === place.owner) return null
  const caller = sent.records ? (name ?? '') : null
  if (caller === '') return { status: 1, out: '', err: `${NO_NAME}\n` }
  const request = sent.requestOf(positional, flags)
  if ('usage' in request) return { status: 2, out: '', err: `${request.usage}\n` }
  const [verb = '', ...rest] = request.words
  const words = [verb, '--team', basename(place.viewDir), ...(caller === null ? [] : ['--caller', caller]), ...rest]
  const input = request.input === null ? '' : JSON.stringify(request.input)
  return ofAnswer(entryOf(place.owner).call(words, input), sent.records)
}
