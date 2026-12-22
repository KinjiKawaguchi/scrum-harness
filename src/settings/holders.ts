import type { Config } from '../config.ts'
import { isSameName } from '../config.ts'
import { talkOf } from '../agency-runtime/config.ts'
import { verifiedDefinition } from '../talk/definition.ts'
import { readDefinitions, readLatestDefinition } from '../talk/store.ts'
import type { AppliedAgent } from './check.ts'

/** The agents that hold a delegation of the org's root in the newest verified definition the harness keeps, with the agents of that definition (their id and label). */
export type HeldDelegations = {
  readonly holders: readonly string[]
  readonly agents: readonly { readonly id: string; readonly label: string | null }[]
}

/**
 * Who holds a delegation, read from the newest verified definition the harness keeps (the one the node passed on a `view` call), and not from the settings applied
 * before: a version that only grants a delegation reaches the harness with `view` alone, and the applied settings are written only when the settings change. Null when
 * messages are off or no definition that verifies against the pinned root key is kept; the applied settings' own mark is then what there is.
 */
export function readHeldDelegations(talkDir: string, config: Config): HeldDelegations | null {
  const talk = talkOf(config)
  const kept = talk === null ? null : readLatestDefinition(talkDir)
  if (talk === null || kept === null) return null
  const definition = verifiedDefinition(kept, talk.rootKey, 0, readDefinitions(talkDir))
  if (definition === null || definition.org !== talk.org) return null
  return { holders: definition.delegatedAgents, agents: definition.agents.map((agent) => ({ id: agent.id, label: agent.label })) }
}

const isOneOf = (name: string | null, names: ReadonlySet<string>): boolean => name !== null && [...names].some((one) => isSameName(one, name))
const namesOfApplied = (agent: AppliedAgent): readonly string[] => [agent.participant, agent.id, ...(agent.label === null ? [] : [agent.label])]

/**
 * Every name the holders go by: the name the delegation gives, the id and the label the definition gives the agent, and the participant name, the id and the label of
 * the applied agent that is the same one. A member the harness runs is known by one of them (its label, or the id or participant name the file's member name is
 * written from), so a rule about the agents that hold a delegation must know them all. Without a kept definition (`held` null) the holders are the applied agents marked as such.
 */
export function namesOfHolders(held: HeldDelegations | null, applied: readonly AppliedAgent[]): readonly string[] {
  const names = new Set<string>(held === null ? applied.filter((agent) => agent.holdsDelegation === true).flatMap(namesOfApplied) : held.holders)
  for (const agent of held?.agents ?? []) {
    if (isOneOf(agent.id, names) || isOneOf(agent.label, names)) for (const one of [agent.id, ...(agent.label === null ? [] : [agent.label])]) names.add(one)
  }
  for (const agent of applied) {
    if (namesOfApplied(agent).some((one) => isOneOf(one, names))) for (const one of namesOfApplied(agent)) names.add(one)
  }
  return [...names]
}
