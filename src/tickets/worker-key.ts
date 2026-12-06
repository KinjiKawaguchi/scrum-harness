import { existsSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { realRun, type Run } from '../adapters/run.ts'
import type { Config } from '../config.ts'
import { talkOf } from '../agency-runtime/config.ts'
import { orgUnitOf } from '../members/org-check.ts'

/** What it takes to make the key of a team's ticket Worker on one machine. */
export type WorkerKeyPlan = { readonly agency: string; readonly file: string; readonly org: string; readonly team: string; readonly worker: string }

const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/

/**
 * Where the key of the team's Worker is made on the machine named `machine`: from the machine's `keys` in `launch.ticket.machines`, the org of `runtime.talk` and the team's unit.
 * A problem says what is missing. The file is named for the org, the team and the Worker, as the MCP command that reads it names it.
 */
export function keyPlanOf(config: Config, machine: string): WorkerKeyPlan | { readonly problem: string } {
  const worker = config.launch?.ticket?.agent
  const keys = config.launch?.ticket?.machines?.[machine]?.keys
  const org = talkOf(config)?.org
  const team = orgUnitOf(config)
  if (worker === undefined || keys === undefined) return { problem: `launch.ticket.machines.${machine}.keys is not set: it says where the key of the Worker is made on that machine` }
  if (org === undefined || team === null || ![org, team, worker].every((name) => NAME.test(name))) return { problem: 'the org of runtime.talk, the team and the Worker must each be a name of letters, digits and . _ -' }
  return { agency: keys.agency, file: join(keys.dir, `${org}-${team}-${worker}.key`), org, team, worker }
}

/** The public half that `agency agent-key new` printed. */
export const publicKeyOf = (output: string): string | null => /Its public key: (\S+)/.exec(output)?.[1] ?? null

/** Makes the key: the private half in the file, which must not exist, and the public half returned. Throws with the program's own words when it cannot. */
export function makeWorkerKey(plan: WorkerKeyPlan, run: Run = realRun): string {
  const result = run(plan.agency, ['agent-key', 'new', '--org', plan.org, '--team', plan.team, '--as', plan.worker, '--out', plan.file])
  const publicKey = result.status === 0 ? publicKeyOf(result.stdout) : null
  if (publicKey === null) throw new Error((result.stderr || result.stdout || 'agent-key new said nothing').trim().slice(0, 300))
  return publicKey
}

/** Takes the private half away. Only for a key this run made: a key that was there before is somebody's. */
export function removeWorkerKey(plan: WorkerKeyPlan): boolean {
  if (existsSync(plan.file)) rmSync(plan.file)
  return !existsSync(plan.file)
}

/** What the node's owner runs to grant the key (the public half only), for the default 90 days. */
export const grantCommandOf = (plan: WorkerKeyPlan, publicKey: string): string => `agency agent-key add --org ${plan.org} --team ${plan.team} --as ${plan.worker} --key ${publicKey}`
