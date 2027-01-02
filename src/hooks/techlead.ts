import { rmSync } from 'node:fs'
import { SCRUM_CLI } from '../cli-path.ts'
import { mergeContext, type BoardCommand } from '../board/commands.ts'
import { isRefreshDue, loadSnapshot } from '../board/snapshot.ts'
import { observedStates, recordBoardWrite } from '../board/write-through.ts'
import { formatList, formatSummary } from '../findings/format.ts'
import { lintAll, loadContext, type LintResult } from '../findings/lint.ts'
import { decideStop, remember, unseen } from '../findings/notify.ts'
import type { Finding } from '../findings/types.ts'
import type { ToolCall } from '../ports/index.ts'
import { appendLine, readJson, writeJson } from '../store.ts'
import type { HookDeps } from './handlers.ts'

const INJECT_LIMIT = 6

function lintNow(deps: HookDeps): LintResult {
  return lintAll(loadContext(deps.p, deps.config, deps.now, deps.ports.sessions))
}

function markNotified(deps: HookDeps, current: readonly Finding[], added: readonly Finding[]): void {
  writeJson(deps.p.notified, remember(readJson<readonly string[]>(deps.p.notified, []), current, added))
}

function refreshIfStale(deps: HookDeps): void {
  if (isRefreshDue(deps.p, deps.config, deps.now)) deps.spawnRefresh()
}

export function recordEvent(deps: HookDeps, type: string, detail: Record<string, unknown>): void {
  appendLine(deps.p.events, JSON.stringify({ at: deps.now.toISOString(), type, ...detail }))
}

/** After a session starts, resumes, or is compacted, injects the overall summary. */
export function techleadSessionStart(deps: HookDeps): string {
  refreshIfStale(deps)
  const { active, acked } = lintNow(deps)
  const important = active.filter((finding) => finding.severity !== 'low')
  writeJson(deps.p.notified, remember([], active, important))
  const missing = loadSnapshot(deps.p) === null ? `\n(The board copy does not exist yet; it is being fetched. In a few tens of seconds, check with ${SCRUM_CLI} lint)` : ''
  return formatSummary(active, acked.length) + missing
}

/** Injects only medium-or-higher findings that appeared after the last notification. */
export function techleadDiff(deps: HookDeps): string {
  rmSync(deps.p.pending, { force: true })
  const { active } = lintNow(deps)
  const fresh = unseen(active, readJson<readonly string[]>(deps.p.notified, []), 'medium')
  if (fresh.length === 0) return ''
  markNotified(deps, active, fresh)
  return ['scrum-harness: new findings', ...formatList(fresh, INJECT_LIMIT)].join('\n')
}

function touchedLabels(commands: readonly BoardCommand[]): ReadonlySet<string> {
  return new Set(
    commands.flatMap((command) => {
      if (command.kind === 'bulk-status') return command.labels
      return command.kind === 'raw-mutation' ? [] : [command.label]
    }),
  )
}

function mergeNotes(deps: HookDeps, commands: readonly BoardCommand[]): readonly string[] {
  const snapshot = loadSnapshot(deps.p)
  if (snapshot === null) return []
  return commands.flatMap((command) => {
    if (command.kind !== 'merge-pr') return []
    const refs = deps.ports.code?.referencedIssues(command.label, command.repo) ?? null
    if (refs === null) return []
    const note = mergeContext(snapshot, command.label, refs, deps.config)
    return note === null ? [] : [note]
  })
}

/** After a tool call that touches the board (a Bash command, or an MCP tool): corrects the board copy and injects the findings for the touched issue and the merge guidance. */
export function techleadAfterTool(deps: HookDeps, call: ToolCall): string {
  const commands = deps.ports.actions.actionsOf(call)
  if (commands.length === 0) return techleadDiff(deps)
  const snapshot = loadSnapshot(deps.p)
  if (snapshot !== null) {
    const observed = deps.ports.issues === undefined ? [] : observedStates(deps.p, snapshot, commands, deps.config, deps.ports.issues)
    recordBoardWrite(deps.p, deps.ports.board, snapshot, [...commands, ...observed], deps.config, deps.now)
  }
  if (commands.some((one) => one.kind === 'raw-mutation')) deps.spawnRefresh()
  const touched = touchedLabels(commands)
  const { active } = lintNow(deps)
  const related = active.filter((finding) => touched.has(finding.subject) || finding.rule === 'B-WIP-OVER')
  const notes = mergeNotes(deps, commands)
  markNotified(deps, active, related)
  const relatedText = related.length > 0 ? ['scrum-harness: findings for the issue you just touched', ...formatList(related, INJECT_LIMIT)] : []
  const rest = techleadDiff(deps)
  return [...relatedText, ...notes, ...(rest === '' ? [] : [rest])].join('\n')
}

/** If a high finding that has never been stopped on remains, stops the end of the turn exactly once. */
export function techleadStop(deps: HookDeps, isStopHookActive: boolean): string | null {
  if (!deps.config.isStopBlockEnabled) return null
  const { active } = lintNow(deps)
  const high = active.filter((finding) => finding.severity === 'high')
  const decision = decideStop(high, readJson<readonly string[]>(deps.p.blocked, []), isStopHookActive)
  if (!isStopHookActive) writeJson(deps.p.blocked, decision.keys)
  if (!decision.shouldBlock) return null
  markNotified(deps, active, high)
  recordEvent(deps, 'stop-blocked', { keys: decision.keys })
  return [
    'scrum-harness: before you finish, deal with the next high findings, or record an acknowledgement if intended (the same combination does not stop you twice)',
    ...formatList(high, 10),
  ].join('\n')
}
