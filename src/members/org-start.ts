import type { Config } from '../config.ts'
import type { Flags } from '../cli-commands.ts'
import { recordAck } from '../findings/record-ack.ts'
import type { WatchdogDeps } from './lifecycle.ts'
import { readOrg, whyNotInOrg } from './org-check.ts'

/** How long the finding of a member started although it is not in the org definition stays acknowledged. */
const OVERRIDE_MS = 60 * 60_000

/** The rule of the finding the override acknowledges (org-check.ts). */
const RULE = 'M-ORG-MEMBER-MISSING'

/**
 * The check `scrum member start` makes of each member before it starts it: a member the org definition does not have as an agent of the team's unit is not started,
 * and the line says what the definition lacks. `--not-in-org "<reason>"` starts one named member anyway, and acknowledges its finding for an hour with that reason,
 * as `scrum ack` would. It is never read for `--all`, which would pass every member at once. The check says nothing when the definition is not read or does not have
 * the unit (those are findings, and they do not stop a whole team from starting), and when there is no state directory to read it from.
 */
export function orgStartCheck(config: Config, flags: Flags, deps: WatchdogDeps | undefined): (name: string) => string | null {
  const paths = deps?.paths
  if (deps === undefined || paths === undefined) return () => null
  const reading = readOrg(paths.talk, config)
  const override = flags['not-in-org']
  return (name) => {
    const why = whyNotInOrg(reading, name)
    if (why === null) return null
    if (override === undefined) return `${name}: not started: ${why}. To start it anyway for an hour, with a reason: scrum member start ${name} --not-in-org "<reason>"`
    if (typeof override !== 'string' || override.trim() === '') return `${name}: not started: --not-in-org needs a reason: scrum member start ${name} --not-in-org "<reason>"`
    if (flags.all === true) return `${name}: not started: --not-in-org is for one named member, not for --all: ${why}`
    if (flags['dry-run'] !== true) {
      const now = deps.now()
      recordAck(paths, { rule: RULE, subject: name, until: new Date(now.getTime() + OVERRIDE_MS).toISOString(), reason: override.trim(), at: now.toISOString() }, now)
    }
    return null
  }
}
