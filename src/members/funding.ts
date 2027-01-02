import type { Config } from '../config.ts'
import { type HookGap, wayToMend } from '../hooks-standing.ts'
import { DEFAULT_CLAUDE_CONFIG_DIR, expandHome } from '../paths.ts'
import type { FundingPick, FundingTool, Ports } from '../ports/index.ts'
import { shortError } from '../error-text.ts'
import { readJson, readRecords, writeJson } from '../store.ts'
import type { MemberSpec } from './config.ts'

/** Which account a member started on, kept so `member list` can show it. */
export type MemberSource = {
  readonly name: string
  /** Empty when the member was refused */
  readonly source: string
  /** `refused`: the member was not started (every source at its limit, or the picked login has no harness hooks) */
  readonly state: FundingPick['state'] | 'refused'
  readonly at: string
  readonly reason?: string
  /** The session the member was running when it was adopted, so that `start --resume` can find it after it exits */
  readonly sessionId?: string
}

export const readMemberSources = (path: string): readonly MemberSource[] => readJson<readonly MemberSource[]>(path, [])

export function recordMemberSource(path: string, entry: MemberSource): void {
  writeJson(path, [...readRecords<MemberSource>(path).filter((one) => one.name !== entry.name), entry])
}

export function forgetMemberSource(path: string, name: string): void {
  const held = readRecords<MemberSource>(path)
  const rest = held.filter((one) => one.name !== name)
  if (rest.length !== held.length) writeJson(path, rest)
}

/** Why a change of the record of where members run could not be made, or null. A start and a move go on without the record, and say that it was not kept. */
export function unrecordedSource(change: () => void): string | null {
  try {
    change()
    return null
  } catch (error) {
    return shortError(error)
  }
}

/** The tool a member's product draws on, as the node's funding sources name it. */
export const toolOf = (spec: MemberSpec): FundingTool => (spec.product === 'codex' ? 'codex' : 'claude')

/** A Claude Code member with its own `configDir` is pinned to that login, and the pick is skipped for it. */
export const isPinned = (spec: MemberSpec): boolean => spec.product !== 'codex' && spec.configDir !== undefined

export type FundingOutcome =
  | { readonly kind: 'skipped' }
  | { readonly kind: 'picked'; readonly pick: FundingPick }
  | { readonly kind: 'none'; readonly reason: string }
  | { readonly kind: 'failed'; readonly reason: string }
  | { readonly kind: 'unguarded'; readonly reason: string }

/**
 * Asks the node which account the member's session should run under. Skipped without a funding command or for a pinned member. `none` (every source is at
 * its real limit) means the member is not started. A pick that cannot be asked or answered is `failed`: the member then starts on its own settings, because a
 * node that is down must not stop the team.
 */
export function pickFor(ports: Ports, spec: MemberSpec): FundingOutcome {
  if (ports.funding === null || isPinned(spec)) return { kind: 'skipped' }
  try {
    const pick = ports.funding(toolOf(spec))
    if (pick.state === 'none') return { kind: 'none', reason: pick.reason ?? 'every funding source is at its limit' }
    // The owner's rule: no member runs on a subscription past its threshold. The node picks the source with most room when every one is past it; a member is not started there.
    if (pick.state === 'overThreshold') return { kind: 'none', reason: `every funding source is past its weekly threshold${pick.source === undefined ? '' : ` (the one with most room is ${pick.source})`}${pick.reason === undefined ? '' : `: ${pick.reason}`}; no member is started on one` }
    const unguarded = missingHooksReason(ports, spec, pick)
    return unguarded === null ? { kind: 'picked', pick } : { kind: 'unguarded', reason: unguarded }
  } catch (error) {
    return { kind: 'failed', reason: (error instanceof Error ? error.message : String(error)).slice(0, 300) }
  }
}

/**
 * Why a Claude Code member must not start under the picked login, or null. A session under the login runs only the hooks of that directory's settings, and a login the
 * node names with no `CLAUDE_CONFIG_DIR` is the default one (`~/.claude`), whose settings count the same. Without the harness's hooks the write guard and the heartbeat
 * do not see the member: it is not started, and a member moved there would show no sign of life and be started again where it was. The harness does not install the
 * hooks, since that edits another account's settings.
 */
export function missingHooksReason(ports: Ports, spec: MemberSpec, pick: FundingPick): string | null {
  if (spec.product === 'codex') return null
  const dir = pick.env.CLAUDE_CONFIG_DIR ?? DEFAULT_CLAUDE_CONFIG_DIR
  const gaps = ports.hookGapsIn(expandHome(dir))
  if (gaps.length === 0) return null
  const place = pick.env.CLAUDE_CONFIG_DIR === undefined ? `the default directory ${dir}` : dir
  return `source ${pick.source ?? 'picked'} (${place}) does not have all of the harness's hooks as an install writes them (${listed(gaps)}), so a member there would run unguarded and unwatched; ${wayToMend(gaps, dir)}, and start it again`
}

/** The most gaps that a reason names: a file with no hook of the harness has one for each. */
const MOST_NAMED = 3
const listed = (gaps: readonly HookGap[]): string => `${gaps.slice(0, MOST_NAMED).map(({ kind, what }) => (kind === 'emptied' ? `\`${what}\` in \`env\`` : what)).join(', ')}${gaps.length > MOST_NAMED ? ` and ${gaps.length - MOST_NAMED} more` : ''}`

/** The words that say which source a member runs on, for the line a start prints. */
export function describePick(pick: FundingPick): string {
  const label = pick.state === 'unknown' ? 'usage unknown' : 'under its threshold'
  return `on source ${pick.source ?? 'the default'} (${label}${pick.reason === undefined ? '' : `: ${pick.reason}`})`
}

export const hasFunding = (config: Config): boolean => config.launch?.funding !== undefined
