import { createHash } from 'node:crypto'
import { teamNamesOf, type Config } from '../config.ts'
import { isReservedName } from '../requests/model.ts'

/**
 * The agents of a team that a message can be written to, and the target (`talkWith`) a message to each names. A target is a letter or a digit and then up to
 * 119 letters, digits, `_` and `-` (no `.`, so that `..` can never be a path segment of a URL): the member's name when it fits, else `m-` and 12 hex characters of the SHA-256 of the name. The harness keeps no table of targets: they
 * are worked out from the configuration each time. A target two names would share is given to neither.
 */

const TARGET = /^[A-Za-z0-9][A-Za-z0-9_-]{0,119}$/

/** Whether a text has the shape of a target (`talkWith`). */
export const isTalkWith = (value: unknown): value is string => typeof value === 'string' && TARGET.test(value)

export const talkWithOf = (name: string): string => (TARGET.test(name) ? name : `m-${createHash('sha256').update(name).digest('hex').slice(0, 12)}`)

/** The names a message can go to: the TechLead and the configured members, never the owner, the board, or a person. */
export function talkTargets(config: Config): ReadonlyMap<string, string> {
  const names = teamNamesOf(config).filter((name) => !isReservedName(name))
  const targets = new Map<string, string>()
  const taken = new Set<string>()
  for (const name of names) {
    const target = talkWithOf(name)
    if (targets.has(target)) {
      taken.add(target)
      continue
    }
    targets.set(target, name)
  }
  taken.forEach((target) => targets.delete(target))
  return targets
}

/** The participant a target names, or null when it names none. */
export const participantOf = (config: Config, to: string): string | null => talkTargets(config).get(to) ?? null

/** The target of a team's agent, or null when messages are not on for it, or its target is not its alone. */
export function talkWithFor(config: Config, name: string): string | null {
  return [...talkTargets(config)].find(([, one]) => one === name)?.[0] ?? null
}
