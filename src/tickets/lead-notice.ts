import type { Config } from '../config.ts'
import type { AgentMessageOutcome, Ports, WorkerKeyPlan } from '../ports/index.ts'
import { orgUnitOf } from '../members/org-check.ts'
import { livenessOf, type PromptLead } from './liveness-config.ts'
import { isHere, placementOf } from './machines.ts'
import { labelOf } from './ref.ts'
import type { SessionWait, TicketSession } from './sessions.ts'
import { keyPlanOf } from './worker-key.ts'

/** The Worker's key on this machine: the entry of `launch.ticket.machines` that is this machine (by its name or hostname), else the hostname's label as a name. */
export function localKeyPlanOf(config: Config, local: string): WorkerKeyPlan | { readonly problem: string } {
  const machines = config.launch?.ticket?.machines ?? {}
  const name = Object.keys(machines).find((one) => isHere(placementOf(one, machines), local)) ?? local
  return keyPlanOf(config, name)
}

/** What the lead reads: the session, its task, how long, and the two ways out. It asks, as an agent message does; the owner's step is named so that the lead knows the time. */
export function leadText(config: Config, session: TicketSession, minutes: number, machine: string): string {
  const team = orgUnitOf(config) ?? 'this team'
  const { ownerMinutes } = livenessOf(config.launch?.ticket?.liveness)
  return [
    `The ticket session ${session.name} of team ${team} (${labelOf(session.ticket)}, on ${machine}) has shown a question for ${minutes} minutes, and nothing answers it.`,
    `Could you answer it in its tmux window (${config.launch?.tmuxSession ?? '?'}:${session.name}), or set an answer for such a question in launch.ticket.liveness.answers?`,
    `The owner is told once it has stood for ${ownerMinutes} minutes.`,
  ].join(' ')
}

const problemOf = (outcome: AgentMessageOutcome): string | null =>
  outcome.kind === 'taken' ? null : outcome.kind === 'refused' ? `the node refused it: ${outcome.reason}` : `the node could not be reached: ${outcome.reason}`

/** The wait with the outcome of a try, and the line to tell: the message taken, or a reason that differs from the last one. */
function settled(wait: SessionWait, label: string, lead: PromptLead, problem: string | null): { readonly wait: SessionWait; readonly line: string | null } {
  const { leadProblem: before, ...rest } = wait
  if (problem === null) return { wait: { ...rest, isLeadTold: true }, line: `${label}: ${lead.name} of ${lead.team} is told of the question by agent message` }
  const line = problem === before ? null : `${label}: ${lead.name} of ${lead.team} could not be told of the question by agent message (tried again at the next refresh): ${problem}`
  return { wait: { ...rest, leadProblem: problem }, line }
}

/**
 * A question nothing answers, once it has been reported: the agent `launch.ticket.liveness.lead` names is told, once for the question, by an agent message written
 * as the team's Worker with its key on this machine. A message that is not taken is tried again at the next refresh. Nothing is done when no lead is set or the
 * lead was told already.
 */
export function tellLead(config: Config, ports: Ports, session: TicketSession, wait: SessionWait, minutes: number, machine: string): { readonly wait: SessionWait; readonly line: string | null } {
  const lead = config.launch?.ticket?.liveness?.lead
  if (lead === undefined || wait.isLeadTold === true) return { wait, line: null }
  const label = `${session.name}: ${labelOf(session.ticket)}`
  const key = localKeyPlanOf(config, machine)
  if ('problem' in key) return settled(wait, label, lead, key.problem)
  const outcome = ports.agentMessages.send({ key, toTeam: lead.team, to: lead.name, text: leadText(config, session, minutes, machine) })
  return settled(wait, label, lead, problemOf(outcome))
}
