/** `agency timeline send`: the batch on its standard input, and its answer read from how it ends. */
import { spawnSync } from 'node:child_process'
import { expandHome } from '../../paths.ts'
import type { TimelineOutcome, TimelineSender } from '../../ports/timeline.ts'
import { assertTrustedFile } from '../module/load.ts'

const TIMEOUT_MS = 30_000

/** A program that does not know the command says so as its command line is read. */
const NO_COMMAND = /unrecognized subcommand '(?:timeline|send)'/
/** The node's answers that the same batch will get again: it is not a batch the node can read, or one too many agents for the team. */
const NEVER = /did not take the changes \((?:400|409)\)|is not a JSON batch|a batch is at most/

export function outcomeOf(status: number | null, stderr: string): TimelineOutcome {
  if (status === 0) return 'taken'
  if (status === 2 && NO_COMMAND.test(stderr)) return 'unsupported'
  return status !== null && NEVER.test(stderr) ? 'refused' : 'later'
}

export type TimelineProgram = { readonly command: string; readonly org: string; readonly team: string }

export function agencyTimeline(program: TimelineProgram, timeoutMs: number = TIMEOUT_MS): TimelineSender {
  return (name, batch) => {
    // A bare name is found on the PATH, as it is for the node's MCP server; a path must be a file of this user that others cannot write.
    const file = program.command.includes('/') ? assertTrustedFile(expandHome(program.command), 'node program') : program.command
    const args = ['timeline', 'send', '--org', program.org, '--team', program.team, '--as', name]
    const run = spawnSync(file, args, { input: JSON.stringify(batch), encoding: 'utf8', timeout: timeoutMs, maxBuffer: 1024 * 1024 })
    // A run that could not be made or was cut off has no status, and is for later.
    return outcomeOf(run.status, run.stderr)
  }
}
