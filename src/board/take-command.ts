import { SCRUM_CLI } from '../cli-path.ts'
import type { Config } from '../config.ts'
import type { Flags } from '../cli-commands.ts'
import type { Ports } from '../ports/index.ts'
import type { Paths } from '../store.ts'
import { parseRef } from './parse-ref.ts'
import { label } from './rules.ts'
import { loadSnapshot } from './snapshot.ts'
import { releaseItem, takeItem } from './take.ts'

/** The member who runs the command: `--as`, else the name the session was started under (`SCRUM_NAME`). */
function memberOf(flags: Flags): string | null {
  const named = typeof flags.as === 'string' ? flags.as.trim() : ''
  const fromEnvironment = process.env.SCRUM_NAME?.trim() ?? ''
  return named !== '' ? named : fromEnvironment !== '' ? fromEnvironment : null
}

/** `scrum board take|release <ref>`: writes the member's start of an item, or gives it back, by the rule that dispatch and `ticket start` follow. Returns the text to print. */
export function takeCommand(p: Paths, config: Config, ports: Ports, positional: readonly string[], flags: Flags, now: Date): string {
  const member = memberOf(flags)
  if (member === null) return 'say who you are: run it in a session started under a member name (SCRUM_NAME), or pass --as <member>'
  const ref = parseRef(positional[1] ?? '', config)
  if (ref === null) return 'pass an issue as <number> or <repo>#<number>'
  const snapshot = loadSnapshot(p)
  if (snapshot === null) return `the board has not been read yet; run ${SCRUM_CLI} refresh`
  const item = snapshot.items.find((one) => one.repo === ref.repo && one.number === ref.number)
  if (item === undefined) return `${ref.repo}#${ref.number} is not in this team's part of the board copy (run ${SCRUM_CLI} refresh if it was added just now)`
  const isTake = positional[0] === 'take'
  try {
    const problem = (isTake ? takeItem : releaseItem)({ p, config, writer: ports.writer, now }, snapshot, item, member)
    if (problem !== null) return `not ${isTake ? 'taken' : 'released'}: ${problem}`
  } catch (error) {
    return `could not write ${label(item)}: ${(error instanceof Error ? error.message : String(error)).slice(0, 200)}`
  }
  return isTake ? `${label(item)}: In Progress, assigned to ${member}` : `${label(item)}: given back (${config.statuses.next}, no assignee)`
}
