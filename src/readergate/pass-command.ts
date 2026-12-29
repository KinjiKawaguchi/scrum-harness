import type { Flags } from '../cli-commands.ts'
import { parseRef } from '../board/parse-ref.ts'
import type { Config } from '../config.ts'
import type { Ports } from '../ports/index.ts'
import type { Paths } from '../store.ts'
import { checkPass, DEFAULT_HANDOFF_LABEL, type PassCheck } from './check.ts'
import { postPass } from './post.ts'

const USAGE = 'usage: scrum pass post <repo>#<number> --file <verdict file>\n       scrum pass check <repo>#<number> [--label <handoff label>]   (exit 0 ready, 1 not ready, 2 not known)\n       scrum pass ready [--label <handoff label>] [--json]   (the pull requests that pass the check; exit 0, or 2 when a read failed)'

/** `scrum pass post <repo#N> --file <verdict>`: returns the text to print. */
export function passCommand(p: Paths, config: Config, ports: Ports, positional: readonly string[], flags: Flags, now: Date): string {
  const file = flags.file
  if (positional[0] !== 'post' || typeof file !== 'string' || file === '') return USAGE
  const ref = parseRef(positional[1] ?? '', config)
  if (ref === null) return `pass a pull request as <repo>#<number>, where the repository is one of the team's repositories\n${USAGE}`
  return postPass(p, config, ports, ref, file, now)
}

/** `scrum pass check <repo#N> [--label <label>]`: whether the pull request may go on a lead train, from the code host's state alone; the code is the exit code to give. */
export function passCheckCommand(config: Config, ports: Ports, positional: readonly string[], flags: Flags): PassCheck {
  const ref = parseRef(positional[1] ?? '', config)
  const label = flags.label === undefined ? DEFAULT_HANDOFF_LABEL : flags.label
  if (ref === null || typeof label !== 'string' || label === '') return { code: 2, line: `not known: pass a pull request as <repo>#<number>, where the repository is one of the team's repositories\n${USAGE}` }
  return checkPass(config, ports.passCheck, ref, label)
}
