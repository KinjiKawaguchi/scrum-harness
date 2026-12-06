import { existsSync, rmSync } from 'node:fs'
import { realRun, type Run } from '../run.ts'
import type { WorkerKeys } from '../../ports/index.ts'

/** The public half that `agency agent-key new` printed. */
export const publicKeyOf = (output: string): string | null => /Its public key: (\S+)/.exec(output)?.[1] ?? null

/** Worker keys made with `agency agent-key new` on this machine. */
export function agencyWorkerKeys(run: Run = realRun): WorkerKeys {
  return {
    make: (plan) => {
      const result = run(plan.agency, ['agent-key', 'new', '--org', plan.org, '--team', plan.team, '--as', plan.worker, '--out', plan.file])
      const publicKey = result.status === 0 ? publicKeyOf(result.stdout) : null
      if (publicKey === null) throw new Error((result.stderr || result.stdout || 'agent-key new said nothing').trim().slice(0, 300))
      return publicKey
    },
    remove: (plan) => {
      if (existsSync(plan.file)) rmSync(plan.file)
      return !existsSync(plan.file)
    },
  }
}
