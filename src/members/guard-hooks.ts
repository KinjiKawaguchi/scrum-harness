import { dirname } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { leadSilentOf } from '../alerts/config.ts'
import { ownerNotice } from '../alerts/text.ts'
import type { AlertState, Notice } from '../alerts/types.ts'
import { teamNamesOf, type Config } from '../config.ts'
import { makeFinding, type Finding } from '../findings/types.ts'
import { isGuardGone, isSwitchedOff } from '../hooks-standing.ts'
import type { HookFile } from '../ports/index.ts'
import type { TicketSession } from '../tickets/sessions.ts'

export type GuardHooksInput = {
  readonly hookFiles?: readonly HookFile[]
  readonly ticketSessions?: readonly TicketSession[]
  readonly otherHooks?: AlertState['otherHooks']
  readonly config: Config
  readonly now: Date
}

/** How long a hook or a plugin that came in is told as new. After that it is one of the file's own. */
const NEW_HOURS = 24
const NAMED = 5

/** The files that a live session of the team runs under, with those sessions. */
function filesInUse(input: GuardHooksInput): readonly { readonly file: HookFile; readonly names: readonly string[] }[] {
  const team = new Set([...teamNamesOf(input.config), ...(input.ticketSessions ?? []).map((session) => session.name)])
  return (input.hookFiles ?? []).flatMap((file) => {
    const names = [...new Set(file.sessions ?? [])].filter((name) => team.has(name)).toSorted()
    return names.length === 0 ? [] : [{ file, names }]
  })
}

const listText = (names: readonly string[]): string => `${names.slice(0, NAMED).join(', ')}${names.length > NAMED ? ` and ${names.length - NAMED} more` : ''}`

function gapFindings(file: HookFile, names: readonly string[]): readonly Finding[] {
  const whom = listText(names)
  const install = `Run \`scrum install --dir ${dirname(file.path)}\``
  const of = (kind: HookFile['gaps'][number]['kind']): readonly string[] => file.gaps.filter((gap) => gap.kind === kind).map((gap) => gap.what)
  const [gone, emptied] = [of('gone'), of('emptied')]
  const high = (rule: string, message: string, fix: string, keySuffix?: string): Finding => makeFinding({ rule, subject: file.path, severity: 'high', message, fix, ...(keySuffix === undefined ? {} : { keySuffix }) })
  const isUnguarded = file.gaps.some(isGuardGone)
  return [
    ...(of('unread').length === 0 ? [] : [high('M-GUARD-UNREAD', `The guard is not on for ${whom}: ${file.path} is missing or cannot be read, so none of the harness's hooks run there.`, `Put the file right, then run \`scrum install --dir ${dirname(file.path)}\``)]),
    ...(gone.length === 0 ? [] : [high('M-GUARD-GONE', `${isUnguarded ? 'The guard is not on' : "The harness's hooks are not all on"} for ${whom}: ${file.path} does not have, as an install writes it: ${listText(gone)}.`, file.gaps.some(isSwitchedOff) ? `Take \`disableAllHooks\` out of the file, then run \`scrum install --dir ${dirname(file.path)}\`` : install, isUnguarded ? 'guard' : undefined)]),
    ...(emptied.length === 0 ? [] : [high('M-GUARD-EMPTIED', `The guard may do nothing for ${whom}: the \`env\` of ${file.path} sets ${listText(emptied)}, which decides what the harness's hooks find and read.`, 'Take the name out of `env` in the file, and set it where the one program that needs it is started')]),
  ]
}

const elsewhereFindings = (file: HookFile, names: readonly string[]): readonly Finding[] =>
  file.elsewhere.map(({ bin, isThere }) =>
    makeFinding({
      rule: 'M-GUARD-ELSEWHERE',
      subject: `${file.path}:${bin}`,
      severity: isThere ? 'medium' : 'high',
      message: isThere
        ? `The hooks of ${listText(names)} run from another checkout than this one: ${file.path} names ${bin}.`
        : `The guard is not on for ${listText(names)}: ${file.path} names ${bin}, which is not there or cannot be run.`,
      fix: isThere ? `If another team installed its hooks there on purpose, acknowledge it; otherwise run \`scrum install --dir ${dirname(file.path)}\`` : `Run \`scrum install --dir ${dirname(file.path)}\``,
    }),
  )

function newHookFindings(file: HookFile, input: GuardHooksInput): readonly Finding[] {
  // One that stood there at the first look, or that no round has seen yet, has no time: it parses to NaN, which is below nothing, so it is never new.
  const seen = input.otherHooks?.[file.path]
  const fresh = file.others.filter(({ print }) => input.now.getTime() - Date.parse(seen?.[print] ?? '') < NEW_HOURS * 3_600_000)
  if (fresh.length === 0) return []
  return [
    makeFinding({
      rule: 'M-HOOKS-NEW',
      subject: file.path,
      keySuffix: fresh.map(({ print }) => print).toSorted().join('-'),
      severity: 'low',
      message: `Other hooks came into ${file.path} in the last ${NEW_HOURS} hours: ${listText(fresh.map(({ label }) => label))}.`,
      fix: 'Look at them in the file. If a person added them, acknowledge it or let it pass',
    }),
  ]
}

/**
 * Whether the harness's hooks stand, as an install writes them, in each settings file that a live session of the team runs under. The files are read and compared, and never repaired: a person may have
 * changed one on purpose, and two writers of one file lose each other's changes.
 */
export function lintGuardHooks(input: GuardHooksInput): readonly Finding[] {
  const unplaced = (input.hookFiles ?? []).filter((file) => file.sessions === null)
  const unchecked =
    unplaced.length === 0
      ? []
      : [
          makeFinding({
            rule: 'M-GUARD-UNCHECKED',
            subject: 'team',
            severity: 'low',
            message: "The harness's hooks are not checked: it is not known which Claude Code directory a session of the team runs under (the session folders and the settings files are not paired).",
            fix: 'Set `SCRUM_SESSIONS_DIR` and `SCRUM_SETTINGS` both or neither',
          }),
        ]
  return [...filesInUse(input).flatMap(({ file, names }) => [...gapFindings(file, names), ...elsewhereFindings(file, names), ...newHookFindings(file, input)]), ...unchecked]
}

/** The owner's notices of the findings of severity high: the lead has its findings by its own hooks, which may be the ones that are gone. */
export const guardNotices = (input: GuardHooksInput): readonly Notice[] =>
  lintGuardHooks(input)
    .filter((finding) => finding.severity === 'high')
    .map((finding) =>
      ownerNotice({
        key: finding.key,
        head: 'Guard not on',
        push: `${finding.message} ${finding.fix ?? ''}.`,
        waitingLabels: [],
        line: finding.message,
        throttle: { key: finding.key, minutes: leadSilentOf(input.config).pushMinutes, renews: true },
        config: input.config,
      }),
    )

/** For each file in use, the other hooks and plugins in it, each with when it was first seen: empty for those that stood there at the first look. The record that is given where nothing in it changes. */
export function advanceOtherHooks(previous: AlertState['otherHooks'], input: GuardHooksInput): AlertState['otherHooks'] {
  const looked = filesInUse(input)
    .filter(({ file }) => !file.gaps.some((gap) => gap.kind === 'unread'))
    .map(({ file }) => {
      const seen = previous?.[file.path]
      const first = seen === undefined ? '' : input.now.toISOString()
      return [file.path, Object.fromEntries(file.others.map(({ print }) => [print, seen?.[print] ?? first]))] as const
    })
  return looked.every(([path, prints]) => isDeepStrictEqual(previous?.[path], prints)) ? previous : { ...previous, ...Object.fromEntries(looked) }
}
