import { readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Config } from '../config.ts'
import { isSameName } from '../config.ts'
import { talkOf } from '../agency-runtime/config.ts'
import { verifiedDefinition } from '../talk/definition.ts'
import { definitionsStamp, readDefinitions, readLatestDefinition } from '../talk/store.ts'
import type { AppliedAgent } from './check.ts'
import { leadOf, type AppliedLead } from './lead.ts'

/**
 * The agents that hold a delegation of the org's root in the newest verified definition the harness keeps, with the agents of that definition (their id and label), and the lead of
 * the team's unit in it (`lead`: null when the unit names none that can be one), so that a version that only changes who heads the unit is seen without the settings being handed again.
 */
export type HeldDelegations = {
  readonly holders: readonly string[]
  readonly agents: readonly { readonly id: string; readonly label: string | null }[]
  readonly lead?: AppliedLead | null
  /** Definitions are kept but none of them verifies (the chain does not reach the pinned root key, or it is another org's): who holds a delegation is not known, and holders is empty */
  readonly isUnverified?: true
}

/**
 * Who holds a delegation, read from the newest verified definition the harness keeps (the one the node passed on a `view` call), and not from the settings applied
 * before: a version that only grants a delegation reaches the harness with `view` alone, and the applied settings are written only when the settings change. Null when
 * messages are off or no definition is kept; the applied settings' own mark is then what there is. When definitions are kept and none verifies against the pinned root key, the answer says so (`isUnverified`): a rule about the holders then has nothing it can trust, and whoever holds one must be taken as unknown.
 */
export function readHeldDelegations(talkDir: string, config: Config): HeldDelegations | null {
  const talk = talkOf(config)
  const stamp = talk === null ? null : definitionsStamp(talkDir)
  if (talk === null || stamp === null) return null
  const key = JSON.stringify([talk.rootKey, talk.org, talk.team, stamp])
  const remembered = readRemembered(talkDir, key)
  if (remembered !== undefined) return remembered
  const held = verifiedHeld(talkDir, talk.rootKey, talk.org, talk.team)
  remember(talkDir, key, held)
  return held
}

/** The check itself: the newest kept version against the pinned root key, through the chain of versions kept before it. */
function verifiedHeld(talkDir: string, rootKey: string, org: string, team: string): HeldDelegations | null {
  const kept = readLatestDefinition(talkDir)
  if (kept === null) return null
  const definition = verifiedDefinition(kept, rootKey, 0, readDefinitions(talkDir))
  if (definition === null || definition.org !== org) return { holders: [], agents: [], lead: null, isUnverified: true }
  return { holders: definition.delegatedAgents, agents: definition.agents.map((agent) => ({ id: agent.id, label: agent.label })), lead: leadOf(definition, team) }
}

/**
 * What the last check found is kept beside the definitions, under the key of what it checked (the pinned key, the org, and what the kept files are), so that a process that
 * starts for one tool call does not verify the whole chain again when nothing was written. A record that is not shaped as one, or of another key, is not used.
 */
const REMEMBERED_FILE = 'held-delegations.json'

function readRemembered(talkDir: string, key: string): HeldDelegations | null | undefined {
  try {
    const record: unknown = JSON.parse(readFileSync(join(talkDir, REMEMBERED_FILE), 'utf8'))
    if (typeof record !== 'object' || record === null || (record as { key?: unknown }).key !== key) return undefined
    const held = (record as { held?: unknown }).held
    if (held === null) return null
    return isHeld(held) ? held : undefined
  } catch {
    return undefined
  }
}

const isText = (value: unknown): value is string => typeof value === 'string'
const isLead = (value: unknown): boolean =>
  value === undefined || value === null || (typeof value === 'object' && isText((value as { id?: unknown }).id) && ((value as { label?: unknown }).label === null || isText((value as { label?: unknown }).label)) && ((value as { isShared?: unknown }).isShared === undefined || (value as { isShared?: unknown }).isShared === true))
const isHeld = (value: unknown): value is HeldDelegations => {
  if (typeof value !== 'object' || value === null) return false
  const { holders, agents, lead } = value as { holders?: unknown; agents?: unknown; lead?: unknown }
  return isLead(lead) && Array.isArray(holders) && holders.every(isText) && Array.isArray(agents) && agents.every((agent) => typeof agent === 'object' && agent !== null && isText((agent as { id?: unknown }).id) && ((agent as { label?: unknown }).label === null || isText((agent as { label?: unknown }).label)))
}

function remember(talkDir: string, key: string, held: HeldDelegations | null): void {
  try {
    const path = join(talkDir, REMEMBERED_FILE)
    writeFileSync(`${path}.tmp`, `${JSON.stringify({ key, held })}\n`, { mode: 0o600 })
    renameSync(`${path}.tmp`, path)
  } catch {
    // A folder that cannot be written to is read again the next time.
  }
}

const isOneOf = (name: string | null, names: ReadonlySet<string>): boolean => name !== null && [...names].some((one) => isSameName(one, name))
const namesOfApplied = (agent: AppliedAgent): readonly string[] => [agent.participant, agent.id, ...(agent.label === null ? [] : [agent.label])]

/**
 * Every name the holders go by: the name the delegation gives, the id and the label the definition gives the agent, and the participant name, the id and the label of
 * the applied agent that is the same one. A member the harness runs is known by one of them (its label, or the id or participant name the file's member name is
 * written from), so a rule about the agents that hold a delegation must know them all. Only the team's own count: an agent the definition holds a delegation for that is none of
 * the applied agents, nor one of `team` (the names of the lead, the members, the members `launch` names, and the ticket agent), is of another team, and a rule about this team's sessions does not look at it.
 * Without a kept definition (`held` null) the holders are the applied agents marked as such.
 */
export function namesOfHolders(held: HeldDelegations | null, applied: readonly AppliedAgent[], team: readonly string[]): readonly string[] {
  const names = new Set<string>(held === null ? applied.filter((agent) => agent.holdsDelegation === true).flatMap(namesOfApplied) : held.holders)
  for (const agent of held?.agents ?? []) {
    if (isOneOf(agent.id, names) || isOneOf(agent.label, names)) for (const one of [agent.id, ...(agent.label === null ? [] : [agent.label])]) names.add(one)
  }
  for (const agent of applied) {
    if (namesOfApplied(agent).some((one) => isOneOf(one, names))) for (const one of namesOfApplied(agent)) names.add(one)
  }
  const own = new Set<string>([...team, ...applied.flatMap(namesOfApplied)])
  return [...names].filter((name) => isOneOf(name, own))
}
