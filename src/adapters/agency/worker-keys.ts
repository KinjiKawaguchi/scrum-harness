import { existsSync, rmSync } from 'node:fs'
import { asUserArgv } from '../as-user.ts'
import { realRun, type Run } from '../run.ts'
import type { WorkerKeys } from '../../ports/index.ts'

/** The public half that `agency agent-key new` printed. */
export const publicKeyOf = (output: string): string | null => /Its public key: (\S+)/.exec(output)?.[1] ?? null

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
    remove: (plan) => {
      if (plan.user !== undefined) {
        // The file is the user's, in a folder only the user opens: the user removes it, and says whether it is still there.
        const [program = 'sudo', ...removeArgs] = asUserArgv(plan.user, ['rm', '-f', plan.file])
        const [, ...testArgs] = asUserArgv(plan.user, ['test', '-e', plan.file])
        run(program, removeArgs)
        return run(program, testArgs).status !== 0
      }
      if (existsSync(plan.file)) rmSync(plan.file)
      return !existsSync(plan.file)
    },
  }
}
