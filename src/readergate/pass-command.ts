import type { Flags } from '../cli-commands.ts'
import { parseRef } from '../board/parse-ref.ts'
import type { Config } from '../config.ts'
import type { Ports } from '../ports/index.ts'
import type { Paths } from '../store.ts'
import { postPass } from './post.ts'

const USAGE = 'usage: scrum pass post <repo>#<number> --file <verdict file>'

/** `scrum pass post <repo#N> --file <verdict>`: returns the text to print. */
export function passCommand(p: Paths, config: Config, ports: Ports, positional: readonly string[], flags: Flags, now: Date): string {
  const file = flags.file
  if (positional[0] !== 'post' || typeof file !== 'string' || file === '') return USAGE
  const ref = parseRef(positional[1] ?? '', config)
  if (ref === null) return `pass a pull request as <repo>#<number>, where the repository is one of the team's repositories\n${USAGE}`
  return postPass(p, config, ports, ref, file, now)
}
