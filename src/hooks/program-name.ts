import { basename } from 'node:path'
import { looksSecret } from '../talk/secrets.ts'
import { effective, SHELLS } from './command-reach.ts'
import { simpleCommands } from './shell-words.ts'

/** What stands for a command that has no name worth keeping. */
export const A_SHELL_COMMAND = 'a shell command'

const NAME = /^[A-Za-z0-9._+-]{1,40}$/
/** Commands that only set the scene for the one after them (`cd app && cargo test`), so the program that does the work is the next one. */
const SCENE = new Set(['cd', 'pushd', 'popd', 'export', 'set', 'unset', 'source', '.', 'true', 'ulimit', 'umask'])
const MOST_DEPTH = 3

function programIn(source: string, depth: number): string | null {
  const named = simpleCommands(source).flatMap((command) => {
    const words = effective(command.words)
    const first = basename(words[0] ?? '')
    if (SHELLS.has(first)) {
      const flag = words.findIndex((word) => /^-[a-z]*c$/.test(word))
      const inner = flag === -1 || depth >= MOST_DEPTH ? null : programIn(words[flag + 1] ?? '', depth + 1)
      return [inner ?? first]
    }
    return first === '' ? [] : [first]
  })
  return named.find((one) => !SCENE.has(one)) ?? named[0] ?? null
}

/**
 * The name of the program a shell command runs, and nothing of its arguments, its assignments in front of it or its redirections: a command line is free text
 * that the agent writes, and a password or a token can stand anywhere in it, so no check can tell which words are safe. The assignments (`NAME=value`) and the
 * wrappers (`env`, `sudo`, `timeout`, `nohup`, ...) are skipped, a shell given `-c` is read through, and the name is the basename of the program. It is kept only when
 * it is a plain name of at most 40 characters that does not look like a secret; else it is `a shell command`.
 *
 * A limit: a word that is written where the program's name goes and has the shape of a name (a password given as the program) is kept as the name, since nothing tells
 * it from a program. Such a call fails at once, and the note goes with the call.
 */
export function programNameOf(command: string): string {
  const name = programIn(command, 0)
  return name !== null && NAME.test(name) && !looksSecret(name) ? name : A_SHELL_COMMAND
}
