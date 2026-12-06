import { realRun, type Run } from '../run.ts'
import type { RemoteHost } from '../../ports/index.ts'

/** Starting a session on another machine makes a worktree and a window there, which takes longer than reading something. */
const REMOTE_TIMEOUT_MS = 120_000
const CONNECT_TIMEOUT_SECONDS = 10

/** A word as the remote shell reads it back: in single quotes, a quote inside one closed, escaped and opened again. */
export const quoted = (word: string): string => `'${word.replaceAll("'", "'\\''")}'`

/**
 * The standard error of the other machine without the `tput:` lines at its start: a login shell that calls `tput` with no terminal says so before anything else, on every
 * run, and those lines are no part of why the program failed.
 */
export const withoutTputLines = (stderr: string): string => stderr.replace(/^(?:tput:[^\n]*\n)+/, '')

/**
 * Runs a program on another machine with the `ssh` program. `ssh` hands one line to the other machine's shell, so each word is quoted to arrive as it is. It never asks for a
 * password or a host key (`BatchMode`): a machine that needs one is unreachable here, with the reason.
 */
export function sshRemote(run: Run = realRun): RemoteHost {
  return {
    run: (destination, command, input) => {
      const options = ['-o', 'BatchMode=yes', '-o', `ConnectTimeout=${CONNECT_TIMEOUT_SECONDS}`]
      const result = run('ssh', [...options, '--', destination, command.map(quoted).join(' ')], REMOTE_TIMEOUT_MS, input)
      const output = `${result.stdout}${withoutTputLines(result.stderr)}`.trim()
      return { isOk: result.status === 0, output: result.status === 0 ? result.stdout.trim() : output }
    },
  }
}
