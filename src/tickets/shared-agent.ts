import type { Config } from '../config.ts'

/**
 * The assignee that all ticket sessions of the team share on its board: the worker of `launch.ticket` when the team starts the sessions itself, else the name
 * `launch.ticketAgent` gives for sessions that another team's node starts. Those sessions each work on their own item, so the rules that count what a person holds
 * leave this assignee out (one session at a time is judged by M-TICKET-STATE).
 */
export const sharedTicketAgentOf = (config: Config): string | undefined => config.launch?.ticket?.agent ?? config.launch?.ticketAgent
