import type { WorkerKeyPlan } from './tickets.ts'

/** One agent message the harness writes as its team's Worker, with the Worker's key file on this machine: to the agent `to` of the org's team `toTeam`. */
export type AgentMessageSend = { readonly key: WorkerKeyPlan; readonly toTeam: string; readonly to: string; readonly text: string }

/**
 * What became of it: the node took it (`state` as the node tells it: delivered or queued), refused it (and why), or could not be reached (or the program could not
 * be run). Only a message that was taken is not sent again.
 */
export type AgentMessageOutcome =
  | { readonly kind: 'taken'; readonly id: string; readonly state: string }
  | { readonly kind: 'refused'; readonly reason: string }
  | { readonly kind: 'unreachable'; readonly reason: string }

/** Writes agent messages for the harness itself, not for a session: the key is read by the node's program from its file and never passes through the harness. Never throws. */
export type AgentMessenger = { readonly send: (message: AgentMessageSend) => AgentMessageOutcome }
