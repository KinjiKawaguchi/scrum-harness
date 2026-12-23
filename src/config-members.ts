import type { AppliedAgent } from './settings/check.ts'

/**
 * The members the harness runs, as the org's definition names them: the agents among the team's participants (`units[].team.participants`), each under the label the
 * definition gives it. The label is text for people to read, so it is taken only when it can be a member's name (it is the name of a session, a branch and a worktree
 * folder): letters, digits, `_` and `-`, at most 40, and not starting with a symbol. A label that cannot be one, or that another agent has as well (without regard to
 * case), leaves the agent out; `taken` are labels that an agent outside the list has (the label of a head that is no lead for that reason), counted as one of the agents that have it. The roles the configuration names (`techlead`, the liaison, the ticket worker) are not members.
 */
export type SkippedAgent = { readonly id: string; readonly why: 'name' | 'duplicate' }

export const MEMBER_NAME = /^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$/

export function membersFromAgents(agents: readonly AppliedAgent[], roles: readonly (string | undefined)[], taken: readonly string[] = []): { readonly names: readonly string[]; readonly skipped: readonly SkippedAgent[] } {
  const lower = (text: string): string => text.toLowerCase()
  const roleNames = new Set(roles.flatMap((role) => (role === undefined ? [] : [lower(role)])))
  const isRole = (agent: AppliedAgent): boolean => [agent.participant, agent.id, agent.label ?? ''].some((name) => roleNames.has(lower(name)))
  const members = agents.filter((agent) => !isRole(agent))
  const named = members.filter((agent): agent is AppliedAgent & { readonly label: string } => agent.label !== null && MEMBER_NAME.test(agent.label))
  const counts = new Map<string, number>(taken.map((label) => [lower(label), 1]))
  for (const agent of named) counts.set(lower(agent.label), (counts.get(lower(agent.label)) ?? 0) + 1)
  const isUnique = (agent: { readonly label: string }): boolean => counts.get(lower(agent.label)) === 1
  const names = named.filter(isUnique).map((agent) => agent.label)
  const skipped: readonly SkippedAgent[] = [
    ...members.filter((agent) => !named.includes(agent as never)).map((agent): SkippedAgent => ({ id: agent.id, why: 'name' })),
    ...named.filter((agent) => !isUnique(agent)).map((agent): SkippedAgent => ({ id: agent.id, why: 'duplicate' })),
  ]
  return { names, skipped }
}
