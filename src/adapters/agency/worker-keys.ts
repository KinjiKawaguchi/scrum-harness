import { lstatSync, rmSync } from 'node:fs'
import { dirname } from 'node:path'
import { asUserArgv } from '../as-user.ts'
import { realRun, type Run } from '../run.ts'
import { quoted } from '../ssh/remote.ts'
import type { WorkerKeys } from '../../ports/index.ts'

/** The public half that `agency agent-key new` printed. */
export const publicKeyOf = (output: string): string | null => /Its public key: (\S+)/.exec(output)?.[1] ?? null

/** Why a key file is not taken as removed, with the command that takes it away by hand. */
const notRemoved = (file: string, why: string, command: string): string => `the key file ${file} is not taken as removed: ${why}. To remove it by hand, someone with sudo on that machine runs: ${command}`

const codeOf = (error: unknown): string => (error as NodeJS.ErrnoException).code ?? (error as Error).message

/**
 * Removes a key file of the harness's own user; null only when the file is known to be gone, that is when looking at it answers that there is no such file.
 * A folder that this account cannot look into answers something else, so it is not taken for a folder without the file.
 */
function removeOwnFile(file: string): string | null {
  const failed = (why: string): string => notRemoved(file, why, `sudo rm -- ${quoted(file)}`)
  let refused: string | null = null
  try {
    rmSync(file, { force: true })
  } catch (error) {
    refused = codeOf(error)
  }
  try {
    lstatSync(file)
  } catch (error) {
    return codeOf(error) === 'ENOENT' ? null : failed(`its folder cannot be looked into (${codeOf(error)})`)
  }
  return failed(refused === null ? 'it is still there' : `it could not be removed (${refused})`)
}

/**
 * Removes a key file that belongs to another user, as that user. Only a look that succeeds says it is gone: a `sudo` that is refused and a folder that is closed
 * to the user end with the same failure as a file that is still there.
 */
function removeUsersFile(run: Run, user: string, file: string): string | null {
  const [program = 'sudo', ...removeArgs] = asUserArgv(user, ['rm', '-f', file])
  const [, ...lookArgs] = asUserArgv(user, ['sh', '-c', '[ -x "$1" ] && [ ! -e "$2" ]', 'sh', dirname(file), file])
  run(program, removeArgs)
  if (run(program, lookArgs).status === 0) return null
  return notRemoved(file, `it could not be seen, as ${user}, that it is gone`, `sudo -u ${quoted(user)} rm -- ${quoted(file)}`)
}

/** Worker keys made with `agency agent-key new` on this machine. */
export function agencyWorkerKeys(run: Run = realRun): WorkerKeys {
  return {
    make: (plan) => {
      const words = ['agent-key', 'new', ...(plan.nodeDir === undefined ? [] : ['--dir', plan.nodeDir]), '--org', plan.org, '--team', plan.team, '--as', plan.worker, '--out', plan.file]
      const [program = plan.agency, ...args] = plan.user === undefined ? [plan.agency, ...words] : asUserArgv(plan.user, [plan.agency, ...words])
      const result = run(program, args)
      const publicKey = result.status === 0 ? publicKeyOf(result.stdout) : null
      if (publicKey === null) throw new Error((result.stderr || result.stdout || 'agent-key new said nothing').trim().slice(0, 300))
      return publicKey
    },
    remove: (plan) => (plan.user === undefined ? removeOwnFile(plan.file) : removeUsersFile(run, plan.user, plan.file)),
  }
}
