import type { Config } from '../config.ts'
import type { Ports } from '../ports/index.ts'
import { createTicketOf } from './config.ts'

/** The ports that decide which ops of the runtime change the team's work. */
export type WorkPorts = Partial<Pick<Ports, 'writer' | 'ticketMaker'>>

/** `prioritize` is offered when the board can take a priority, `moveTicket` when it can write Status, `createTicket` when the runtime is set to make tickets and the tracker can. */
export const canPrioritize = (ports: WorkPorts): boolean => ports.writer?.setPriority !== undefined
export const canMoveTicket = (ports: WorkPorts): boolean => ports.writer?.canSetStatus === true
export const canCreateTicket = (config: Config, ports: WorkPorts): boolean => createTicketOf(config) !== null && ports.ticketMaker !== undefined && ports.ticketMaker !== null

/** Whether the runtime offers an op that changes the team's work (a priority, a Status, a new ticket): then no agent of the team may call it by hand. */
export const offersWorkOps = (config: Config, ports: WorkPorts): boolean => canPrioritize(ports) || canMoveTicket(ports) || canCreateTicket(config, ports)
