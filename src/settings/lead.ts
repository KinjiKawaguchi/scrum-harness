import type { Definition } from '../talk/definition.ts'

/** The agent that leads the team's unit, as the definition names it: its id in the org and the label the definition gives it (what the harness runs it under). */
export type AppliedLead = { readonly id: string; readonly label: string | null }

/**
 * The lead of a unit: the head of the unit, or where the unit names none the head of the unit above it, and so on up to the org's head. A head that is not an agent (a person
 * is no session) or that the definition does not list leaves the unit without a lead from the definition: the configuration's `techlead` stands.
 */
export function leadOf(definition: Definition, unitId: string): AppliedLead | null {
  const seen = new Set<string>()
  let head: string | null = null
  for (let unit = definition.units.find((one) => one.id === unitId); unit !== undefined && !seen.has(unit.id); unit = definition.units.find((one) => one.id === unit?.parent)) {
    seen.add(unit.id)
    if (unit.head !== null) {
      head = unit.head
      break
    }
  }
  head ??= definition.head
  if (head === null) return null
  const agent = definition.agents.find((one) => one.id === head)
  return agent === undefined ? null : { id: agent.id, label: agent.label }
}
