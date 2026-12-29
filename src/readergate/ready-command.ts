import type { Flags } from '../cli-commands.ts'
import type { Config } from '../config.ts'
import type { Ports } from '../ports/index.ts'
import { DEFAULT_HANDOFF_LABEL, type PassCheck } from './check.ts'
import { readHandoff } from './ready.ts'

/** One pull request that may go on a lead train: the whole head, and since when it has carried the handoff label. */
export type ReadyEntry = { readonly repo: string; readonly number: number; readonly head: string; readonly labelledAt: string; readonly title: string; readonly url: string }

/** Every pull request the check lets through, or what could not be read. */
export type ReadyList = { readonly entries: readonly ReadyEntry[] } | { readonly unknown: string }

/** The open pull requests of every repository of the reader gate that `scrum pass check` answers 0 for, ordered by repository and number. */
export function readyList(config: Config, ports: Ports, label: string): ReadyList {
  const gate = config.readerGate
  if (gate === undefined) return { unknown: 'this team has no readerGate section (it names the repositories)' }
  const entries: ReadyEntry[] = []
  for (const repo of gate.repos) {
    const pulls = ports.readerGate.openPulls(repo)
    const read = pulls === null ? null : readHandoff(pulls, repo, config, ports, label)
    if (read === null) return { unknown: `the pull requests of ${repo} cannot be read` }
    for (const [number, pull] of Object.entries(read.ready)) {
      entries.push({ repo, number: Number(number), head: pull.head, labelledAt: pull.since, title: pull.title, url: pull.url })
    }
  }
  // The numbers of one repository are already ascending: the keys of its record are whole numbers, which an object lists in that order.
  return { entries: entries.toSorted((a, b) => a.repo.localeCompare(b.repo)) }
}

const lineOf = (entry: ReadyEntry): string => `ready: ${entry.repo}#${entry.number} at ${entry.head.slice(0, 8)}`

/**
 * `scrum pass ready [--label <handoff label>] [--json]`: the pull requests that may go on a lead train, from the code host's state alone. Exit 0 when every read was answered
 * (the list may be empty), 2 when one was not; nothing is printed as a list then, so that a partial list is never taken for the whole one.
 */
export function passReadyCommand(config: Config, ports: Ports, flags: Flags): PassCheck {
  const label = flags.label === undefined ? DEFAULT_HANDOFF_LABEL : flags.label
  if (typeof label !== 'string' || label === '') return { code: 2, line: 'not known: --label needs a label' }
  const list = readyList(config, ports, label)
  if ('unknown' in list) return { code: 2, line: `not known: ${list.unknown}` }
  const line = flags.json === true ? JSON.stringify({ ready: list.entries }) : list.entries.map(lineOf).join('\n')
  return { code: 0, line }
}
