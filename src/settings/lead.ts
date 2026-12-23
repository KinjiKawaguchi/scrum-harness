import type { Definition } from '../talk/definition.ts'

/** The agent that leads the team's unit, as the definition names it: its id in the org and the label the definition gives it (what the harness runs it under). */
export type AppliedLead = { readonly id: string; readonly label: string | null; readonly isShared?: true }

/**
 * The lead of a unit: the agent that the unit itself names as its head. A unit that names none has no lead from the definition, and neither has a unit whose head is not an agent
 * (a person is no session) or is not listed: the configuration's `techlead` stands in each of these. A head whose label another agent has as well (without regard to case) is
 * kept with `isShared`, and is no lead, since the session of that name could be either. The head of a unit above is not the lead of this team's harness, which it most likely has no session in.
 */
export function leadOf(definition: Definition, unitId: string): AppliedLead | null {
  const head = definition.units.find((one) => one.id === unitId)?.head ?? null
  const agent = head === null ? undefined : definition.agents.find((one) => one.id === head)
  if (agent === undefined) return null
  const label = agent.label?.toLowerCase() ?? null
  const isShared = label !== null && definition.agents.some((other) => other.id !== agent.id && other.label?.toLowerCase() === label)
  return isShared ? { id: agent.id, label: agent.label, isShared: true } : { id: agent.id, label: agent.label }
}
