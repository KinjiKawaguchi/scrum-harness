import { makeFinding, type Finding } from '../findings/types.ts'
import { isSameName } from '../config.ts'
import { isConfirmedSince, type OrgReading } from '../members/org-check.ts'
import { isOpen, isReservedName } from './model.ts'
import type { OwnerRequest } from './types.ts'

/**
 * R-AGENT-REMOVED: an open request is from, or addressed to, an agent that the org definition does not have. The node ends what it holds for an agent that is removed
 * from the definition, but the team's requests are the team's own, so one that the agent filed, or that is addressed to it, waits for someone who is gone. High, with the
 * request's id as the subject and the agent's id in the key. Only a request filed before the node last handed the definition over is judged by it: the node moves to a new version at once and the harness learns of it with the next hand-over. A request is closed (`scrum request close`) or, when it is addressed to the agent, addressed to another one.
 * Nothing is said when the definition is not read, or is written without agents (a definition in departments and teams): then there is nothing to say a name is missing from.
 * The names of the owner and the board are not agents.
 */
export function lintRemovedAgents(requests: readonly OwnerRequest[], reading: OrgReading): readonly Finding[] {
  if (reading.kind !== 'read' || reading.definition.agents.length === 0) return []
  const { agents, version } = reading.definition
  const isMissing = (name: string): boolean => !isReservedName(name) && !agents.some((agent) => isSameName(agent.id, name))
  // A request filed after the definition was last handed over may be from an agent a newer version added, so the definition does not speak for it yet.
  return requests.filter(isOpen).filter((request) => isConfirmedSince(reading, new Date(request.createdAt))).flatMap((request) => {
    const named = [{ name: request.from, role: 'filed by' }, ...(request.to === undefined ? [] : [{ name: request.to, role: 'addressed to' }])]
    return named
      .filter((one) => isMissing(one.name))
      .map((one) =>
        makeFinding({
          rule: 'R-AGENT-REMOVED',
          subject: request.id,
          severity: 'high',
          message: `The request ${request.id} (${request.title}) is ${one.role} ${one.name}, who is not an agent of the org definition (version ${version}), so it waits for someone who is gone`,
          fix: `Close it: scrum request close ${request.id} --note "${one.name} was removed from the org definition"${one.role === 'addressed to' ? `, or address it to another agent of the unit: scrum request address ${request.id} --to <name> --from <you> --reason "<reason>"` : ''}`,
          keySuffix: one.name.toLowerCase(),
        }),
      )
  })
}
