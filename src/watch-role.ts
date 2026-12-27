import { alertsOf } from './alerts/config.ts'
import { runLiaisonWatch } from './alerts/liaison.ts'
import { dispatchOf, type Config } from './config.ts'
import { runMemberWatch } from './dispatch/run.ts'
import type { Ports } from './ports/index.ts'
import type { Paths } from './store.ts'
import { roleOf } from './team/identity.ts'
import { runWatch } from './watch.ts'
import { runMessageWatch } from './talk/watch.ts'
import { answeredInbox } from './requests/wake.ts'
import { takeNotices } from './notices/mailbox.ts'
import { takeTaken, takenDirOf } from './notices/task-taken.ts'
import { inboxFor, type Inbox } from './talk/wait.ts'

/** The first of the inboxes that has something to say; either may be absent. */
const either = (first: Inbox | undefined, second: Inbox | undefined): Inbox | undefined => (second === undefined ? first : first === undefined ? second : () => first() ?? second())

export type RoleWatchOptions = { readonly maxMs: number; readonly intervalMs: number; /** The session the watch belongs to; a message is delivered to it */ readonly sessionId?: string }

/**
 * The watch process's entry point. What it waits for differs by the session's role. When it wakes, it returns that text.
 * The TechLead waits for findings. A member waits for the moment the next work is handed over, only when dispatch is enabled. The TechLead and a member that takes
 * the owner's messages also look at their inbox every 2 seconds, and wake with a message that arrives (a member that takes messages but is not a hand-over target waits for that alone).
 * The liaison waits for the notification text that stall detection decided, only when alerts is enabled. Someone outside the team waits for nothing.
 */
export async function watchFor(p: Paths, config: Config, name: string, options: RoleWatchOptions, ports: Ports): Promise<string | null> {
  const role = roleOf(name, config)
  // A member is also woken when the owner answers a request it filed; the lead is woken by R-ANSWERED.
  const noticeInbox: Inbox | undefined = config.members.includes(name) && config.mergeNotice !== undefined ? () => takeNotices(p.notices, name, new Date()) : undefined
  const takenInbox: Inbox | undefined = role === 'member' ? () => takeTaken(takenDirOf(p.dir), name, new Date()) : undefined
  const inbox = either(either(either(inboxFor(p, config, name, options.sessionId, ports.agentRecords), role === 'member' ? answeredInbox(p, config, name) : undefined), noticeInbox), takenInbox)
  const timing = { maxMs: options.maxMs, intervalMs: options.intervalMs, ...(inbox === undefined ? {} : { inbox }) }
  if (role === 'techlead') return runWatch(p, config, timing, ports)
  if (role === 'liaison') return alertsOf(config).enabled ? runLiaisonWatch(p, config, name, options, ports) : null
  const isTarget = role === 'member' && dispatchOf(config).enabled && (dispatchOf(config).members ?? config.members).includes(name)
  if (isTarget) return runMemberWatch(p, config, name, timing, ports)
  return role === 'member' && inbox !== undefined ? runMessageWatch(p, name, { ...timing, inbox }) : null
}
