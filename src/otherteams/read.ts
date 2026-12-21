import { readFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { parseConfig, type Config } from '../config.ts'
import { lintAll, loadContext, type LintContext } from '../findings/lint.ts'
import { atLeast, makeFinding, type Finding } from '../findings/types.ts'
import type { SessionDirectory } from '../ports/index.ts'
import { paths, readJson, writeJson, type Paths } from '../store.ts'
import { orgLaunchRefusal } from '../tickets/org-launch.ts'
import { siblingStateDirs } from '../tickets/epic-sharing.ts'

/** A board copy older than this says nothing of the team now, so what its findings show is not taken for its state. */
const STALE_BOARD_MS = 24 * 60 * 60_000

/** How long what was read of the other teams is kept: a lint, a hook and the watch ask many times in a minute, and a finding that is two minutes late is not late. */
export const OTHER_TEAMS_KEPT_MS = 2 * 60_000

type Kept = { readonly at: string; readonly findings: readonly Finding[] }

export type OfTeam = { readonly team: string; readonly finding: Finding }

/**
 * The findings as the lead reads them, each named with its team: the team in the subject, the key (so that it is told once) and the message. Teams that share a board
 * raise the same finding of it; one that reads the same in several teams is shown once, with all their names.
 */
export function namedFor(found: readonly OfTeam[]): readonly Finding[] {
  const groups = Map.groupBy(found, ({ finding }) => `${finding.key}\n${finding.message}`)
  return [...groups.values()].map((group) => {
    const teams = group.map(({ team }) => team).toSorted()
    const { finding } = group[0] as OfTeam
    return { ...finding, subject: `${teams.join('+')}/${finding.subject}`, key: `${teams[0]}/${finding.key}`, message: `[${teams.join(', ')}] ${finding.message}` }
  })
}

const hoursSince = (at: string, now: Date): number => Math.floor((now.getTime() - Date.parse(at)) / 3_600_000)

/** Why what a team's folder holds cannot be taken for its state, or null: its board copy is old or missing, or the node does not serve it (it starts no ticket). */
function unreadReason(ctx: LintContext, p: Paths, config: Config, now: Date): string | null {
  const fetchedAt = ctx.snapshot?.fetchedAt
  if (fetchedAt === undefined) return 'its board copy was never read, so no refresh job reads it'
  if (now.getTime() - Date.parse(fetchedAt) > STALE_BOARD_MS) return `its board copy was last read ${hoursSince(fetchedAt, now)} hours ago, so no refresh job reads it`
  const refusal = config.launch?.ticket === undefined ? null : orgLaunchRefusal(config, p.talk, [])
  return refusal === null ? null : `the node does not serve it, so it starts no ticket: ${refusal}`
}

/** A team's high and medium findings, read without writing anything into its folder; one finding for the team when its folder is not read. */
export function findingsOfTeam(dir: string, now: Date, sessions: SessionDirectory): readonly OfTeam[] {
  const team = basename(dir)
  let parsed: Config | null
  try {
    parsed = parseConfig(JSON.parse(readFileSync(join(dir, 'config.json'), 'utf8')))
  } catch {
    return []
  }
  if (parsed === null) return []
  // A team that reads other teams itself is read as a team, so the reading does not go round.
  const { otherTeams: _unused, ...config } = parsed
  const p = paths(dir)
  const ctx = loadContext(p, config as Config, now, sessions, undefined, undefined, true)
  const reason = unreadReason(ctx, p, config as Config, now)
  if (reason !== null) {
    const unread = makeFinding({ rule: 'M-TEAM-UNREAD', subject: team, severity: 'medium', message: `Team ${team}'s own findings are not read: ${reason}`, fix: `Start a refresh job or a watch for ${team}, or acknowledge this if the team is not in use` })
    return [{ team, finding: unread }]
  }
  return lintAll(ctx).active.filter(atLeast('medium')).map((finding) => ({ team, finding }))
}

/** The sessions' signals are the machine's, not a team's: read them once for all the teams. */
export const onceOnly = (sessions: SessionDirectory): SessionDirectory => {
  let signals: ReturnType<SessionDirectory['signals']> | undefined
  return { ...sessions, signals: () => (signals ??= sessions.signals()) }
}

/**
 * The high and medium findings of the other teams on this machine, each named with its team: the folders next to this team's state directory that have a
 * configuration. The teams of an Epic have no lead running, so no session reads what their folders hold; the lead of the team does, as its own. What is read is kept
 * for two minutes. Nothing when the team does not lead others (`otherTeams.enabled`).
 */
export function readOtherTeams(p: Paths, config: Config, now: Date, sessions: SessionDirectory): readonly Finding[] {
  if (config.otherTeams?.enabled !== true) return []
  const kept = readJson<Kept | null>(p.otherTeams, null)
  const age = kept === null ? Number.NaN : now.getTime() - Date.parse(kept.at)
  if (kept !== null && age >= 0 && age < OTHER_TEAMS_KEPT_MS) return kept.findings
  const shared = onceOnly(sessions)
  const findings = namedFor(siblingStateDirs(p.dir).flatMap((dir) => findingsOfTeam(dir, now, shared)))
  try {
    writeJson(p.otherTeams, { at: now.toISOString(), findings })
  } catch {
    // The next read makes it again.
  }
  return findings
}
