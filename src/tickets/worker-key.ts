import { join } from 'node:path'
import type { Config } from '../config.ts'
import type { WorkerKeyPlan } from '../ports/index.ts'
import { talkOf } from '../agency-runtime/config.ts'
import { orgUnitOf } from '../members/org-check.ts'

/** Between the parts of a key file's name: a character no name has, so that two triples of names cannot make one file name (`a-b` + `c` and `a` + `b-c`). */
export const KEY_NAME_SEPARATOR = '@'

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
  const user = config.launch?.ticket?.machines?.[machine]?.user
  return { agency: keys.agency, ...(keys.nodeDir === undefined ? {} : { nodeDir: keys.nodeDir }), file: join(keys.dir, `${org}${KEY_NAME_SEPARATOR}${team}${KEY_NAME_SEPARATOR}${worker}.key`), org, team, worker, ...(user === undefined ? {} : { user }) }
}

/** How long a grant of a Worker's key lasts, in days: the node's own default is longer than a Worker needs between renewals. */
export const GRANT_DAYS = 30

/** What the node's owner runs to grant the key (the public half only). */
export const grantCommandOf = (plan: WorkerKeyPlan, publicKey: string): string => `agency agent-key add --org ${plan.org} --team ${plan.team} --as ${plan.worker} --key ${publicKey} --days ${GRANT_DAYS}`
