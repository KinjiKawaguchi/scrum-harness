import type { Config } from '../config.ts'
import { toolOf, type MemberSource } from './funding.ts'
import type { MemberReport } from './list.ts'
import { specOf } from './plan.ts'
import type { Standby } from './standby.ts'

/** One member of `scrum member list --json`: what the text list says of it, as data for a program (the node's funding forecast counts the running members per source). */
export type MemberEntry = {
  readonly name: string
  readonly role: 'lead' | 'member' | 'liaison'
  /** Whether it runs: a window of its own in the tmux session, or a live session record */
  readonly running: boolean
  /** `busy`, `idle` or `waiting` (at a permission prompt) as its session says; `unknown` when it runs and nothing was heard from it; `not running` */
  readonly state: 'busy' | 'idle' | 'waiting' | 'unknown' | 'not running'
  /** The funding source it started on, or null when none is recorded (it does not run, its start was refused, or it runs on its own login) */
  readonly source: string | null
  readonly tool: 'claude' | 'codex'
  /** Set while the lead keeps it idle on purpose */
  readonly standby: { readonly reason: string; readonly since: string } | null
  /** Whether the session was started with the node's MCP entry, when its command line can be read; null when it cannot, or the team has no entry */
  readonly agencyMcp: boolean | null
}

/** The entries of `member list --json`, in the order of the text list. Pure. */
export function memberEntries(config: Config, report: MemberReport, sources: readonly MemberSource[], standby: readonly Standby[], mcp: ReadonlyMap<string, boolean>): readonly MemberEntry[] {
  return report.rows.map((row): MemberEntry => {
    const recorded = sources.find((one) => one.name === row.name)
    const mark = standby.find((one) => one.name === row.name)
    return {
      name: row.name,
      role: row.role,
      running: row.isRunning,
      state: row.isRunning ? row.state : 'not running',
      source: row.isRunning && recorded !== undefined && recorded.source !== '' ? recorded.source : null,
      tool: toolOf(specOf(config, row.name)),
      standby: mark === undefined ? null : { reason: mark.reason, since: mark.since },
      agencyMcp: mcp.get(row.name) ?? null,
    }
  })
}
