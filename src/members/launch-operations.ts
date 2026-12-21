import type { LaunchConfig, MemberSpec } from './config.ts'
import { isObject, specProblems } from './config.ts'
import type { TeamContext } from '../config-operations.ts'
import type { TicketConfig } from '../tickets/config.ts'
import { isDispatchAs, isStallMinutes, type TicketDispatch } from '../tickets/dispatch-config.ts'
import { isBranchPrefix, isHandoffLabel, isMaxSessions, isReportMinutes } from '../tickets/config.ts'

/**
 * The part of `launch` the org's definition may give: how the members' sessions are chosen, how many ticket sessions run, and (`ticket.dispatch`) whom their items are taken for
 * and when a stall is told, as plain values. `warningModel` is not one
 * of them: it is what holds the cost down while the budget is at its warning, and a model the definition names there could not be told from a dearer one. It is laid over the
 * configuration file's own `launch`, one key at a time, and does not replace it: where a program, a folder, a file or an identity is, what a session is allowed to do,
 * and what is typed into a window stay the file's. A section that holds any key outside the ones below is refused whole, so that nothing a person did not read is
 * taken (undefined).
 */
const SECTION_KEYS = ['defaults', 'members', 'ticket'] as const
const SPEC_KEYS = ['product', 'model', 'effort', 'startupSeconds', 'startupRetries'] as const
const TICKET_RULES: Readonly<Record<'maxSessions' | 'branchPrefix' | 'handoffLabel' | 'remoteReportMinutes', (value: unknown) => boolean>> = {
  // Each is called through a function: the ticket section and the members section import each other, so a rule is not yet defined when this table is made.
  maxSessions: (value) => isMaxSessions(value),
  branchPrefix: (value) => isBranchPrefix(value),
  handoffLabel: (value) => isHandoffLabel(value),
  remoteReportMinutes: (value) => isReportMinutes(value),
}

/** The most characters of a name the definition gives: it is put on a command line and typed into a window, so it is kept short as well as plain. */
const MOST_NAME = 100
const isShort = (value: unknown): boolean => typeof value !== 'string' || value.length <= MOST_NAME

const onlyKeys = (raw: Record<string, unknown>, allowed: readonly string[]): boolean => Object.keys(raw).every((key) => allowed.includes(key))

/** One member's settings (or the defaults) with the definition's keys laid over them; undefined when a key is not one it may give or the result is not a valid entry. */
function overlaySpec(base: MemberSpec, raw: unknown): MemberSpec | undefined {
  if (!isObject(raw) || !onlyKeys(raw, SPEC_KEYS) || !isShort(raw.model) || !isShort(raw.effort)) return undefined
  const merged = { ...base, ...raw }
  return specProblems(merged, '').length === 0 ? (merged as MemberSpec) : undefined
}

function overlayMembers(base: Readonly<Record<string, MemberSpec>>, raw: unknown): Readonly<Record<string, MemberSpec>> | undefined {
  if (!isObject(raw)) return undefined
  const merged: Record<string, MemberSpec> = { ...base }
  for (const [name, spec] of Object.entries(raw)) {
    const own = Object.hasOwn(base, name) ? base[name] : undefined
    const overlaid = own === undefined ? undefined : overlaySpec(own, spec)
    if (overlaid === undefined) return undefined
    merged[name] = overlaid
  }
  return merged
}

const DISPATCH_RULES: Readonly<Record<'as' | 'stallLeadMinutes' | 'stallOwnerMinutes', (value: unknown) => boolean>> = {
  as: (value) => isDispatchAs(value),
  stallLeadMinutes: (value) => isStallMinutes(value),
  stallOwnerMinutes: (value) => isStallMinutes(value),
}

/**
 * The file's automatic start of ticket sessions with the definition's keys laid over it. The definition cannot turn it on (the file has none) or off, and gives neither the
 * machine nor the limits of its memory, disk and load: only whom the board item is taken for (a member of the team) and when the lead and the owner are told of a stall.
 */
function overlayDispatch(base: TicketDispatch | undefined, raw: unknown, members: readonly string[]): TicketDispatch | undefined {
  if (base === undefined || !isObject(raw) || !onlyKeys(raw, Object.keys(DISPATCH_RULES))) return undefined
  if (!Object.entries(raw).every(([key, value]) => DISPATCH_RULES[key as keyof typeof DISPATCH_RULES](value))) return undefined
  const merged = { ...base, ...raw } as TicketDispatch
  return members.includes(merged.as) && merged.stallOwnerMinutes >= merged.stallLeadMinutes ? merged : undefined
}

function overlayTicket(base: TicketConfig | undefined, raw: unknown, members: readonly string[]): TicketConfig | undefined {
  if (base === undefined || !isObject(raw)) return undefined
  const { dispatch, ...policy } = raw
  if (!onlyKeys(policy, Object.keys(TICKET_RULES))) return undefined
  const isValid = isShort(policy.branchPrefix) && Object.entries(policy).every(([key, value]) => TICKET_RULES[key as keyof typeof TICKET_RULES](value))
  const overlaid = dispatch === undefined ? base.dispatch : overlayDispatch(base.dispatch, dispatch, members)
  if (!isValid || (dispatch !== undefined && overlaid === undefined)) return undefined
  return { ...base, ...policy, ...(overlaid === undefined ? {} : { dispatch: overlaid }) }
}

/** The file's `launch` with the definition's keys laid over it, or undefined (the file's stays) when there is no `launch` in the file to lay them over or a key is refused. */
export function launchFromDefinition(raw: unknown, own: unknown, team: TeamContext): LaunchConfig | undefined {
  if (!isObject(raw) || !isObject(own) || Object.keys(raw).length === 0 || !onlyKeys(raw, SECTION_KEYS)) return undefined
  const base = own as unknown as LaunchConfig
  const defaults = raw.defaults === undefined ? base.defaults : overlaySpec(base.defaults, raw.defaults)
  const members = raw.members === undefined ? base.members : overlayMembers(base.members, raw.members)
  const ticket = raw.ticket === undefined ? base.ticket : overlayTicket(base.ticket, raw.ticket, team.members)
  if (defaults === undefined || members === undefined || (raw.ticket !== undefined && ticket === undefined)) return undefined
  return { ...base, defaults, members, ...(ticket === undefined ? {} : { ticket }) }
}
