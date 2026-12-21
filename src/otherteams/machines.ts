import { mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Config } from '../config.ts'
import { makeFinding, type Finding, type Severity } from '../findings/types.ts'
import { writeJson, type Paths } from '../store.ts'
import { namedFor, type OfTeam } from './read.ts'

/** A finding of a team on another machine as that machine reports it: no more than the finding has, each text cut to a line of bounded length. */
export type MachineFinding = { readonly team: string; readonly rule: string; readonly key: string; readonly subject: string; readonly severity: 'high' | 'medium'; readonly message: string; readonly fix?: string }

type Kept = { readonly readAt: string; readonly findings: readonly MachineFinding[] }

/** What was read of a machine is shown for this long; after it, the machine is reported as one that is not read. */
export const MACHINE_KEPT_MS = 30 * 60_000
const MOST_FINDINGS = 200
const MOST_BYTES = 256 * 1024
const RULE = /^[A-Z][A-Z0-9]*-[A-Z0-9-]{1,60}$/
const TEAM = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/
const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,39}$/

/** The text on one line: no control character, at most `most` characters. What another machine tells goes into the lead's context, so it is bounded and plain. */
export const oneLine = (text: string, most: number): string => text.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, most)

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

function parseFinding(raw: unknown): MachineFinding | null {
  if (!isObject(raw)) return null
  const { team, rule, key, subject, severity, message, fix } = raw
  const isSound = typeof team === 'string' && TEAM.test(team) && typeof rule === 'string' && RULE.test(rule) && typeof key === 'string' && typeof subject === 'string' && typeof message === 'string'
  if (!isSound || (severity !== 'high' && severity !== 'medium') || (fix !== undefined && typeof fix !== 'string')) return null
  return { team, rule, key: oneLine(key, 200), subject: oneLine(subject, 120), severity, message: oneLine(message, 500), ...(fix === undefined ? {} : { fix: oneLine(fix, 300) }) }
}

/** The list as findings, or null when it is not a list of at most 200 sound findings. */
function parseFindingList(raw: unknown): readonly MachineFinding[] | null {
  if (!Array.isArray(raw) || raw.length > MOST_FINDINGS) return null
  const parsed = raw.map(parseFinding)
  return parsed.some((one) => one === null) ? null : (parsed as readonly MachineFinding[])
}

const fileOf = (p: Paths, machine: string): string => join(p.otherMachines, `${machine}.json`)

function keptOf(p: Paths, machine: string): Kept | null {
  try {
    const value: unknown = JSON.parse(readFileSync(fileOf(p, machine), 'utf8'))
    if (!isObject(value) || typeof value.readAt !== 'string' || !Array.isArray(value.findings)) return null
    const findings = value.findings.map(parseFinding)
    return findings.some((one) => one === null) ? null : { readAt: value.readAt, findings: findings as readonly MachineFinding[] }
  } catch {
    return null
  }
}

/**
 * What `scrum other-teams report` does with the text it was given: the report of a machine, `{"machine": ..., "findings": [...]}`. It keeps the findings, as of now by this
 * machine's clock, replacing the machine's last report whole; or says why not. A report with a finding that is not sound is not kept at all.
 */
export function receiveMachineReport(p: Paths, text: string, now: Date): { readonly isOk: boolean; readonly text: string } {
  let raw: unknown
  try {
    raw = text.length > MOST_BYTES ? null : JSON.parse(text)
  } catch {
    raw = null
  }
  const machine = isObject(raw) && Object.keys(raw).sort().join() === 'findings,machine' ? raw.machine : undefined
  const findings = isObject(raw) ? parseFindingList(raw.findings) : null
  if (typeof machine !== 'string' || !NAME.test(machine) || findings === null) return { isOk: false, text: 'the report is not one: it takes {"machine","findings":[{"team","rule","key","subject","severity","message"}]} as JSON on standard input' }
  mkdirSync(p.otherMachines, { recursive: true })
  writeJson(fileOf(p, machine), { readAt: now.toISOString(), findings })
  return { isOk: true, text: `kept the report of ${machine} (${findings.length} findings)` }
}

/** The findings of the teams on the other machines as the lead reads them, each with the machine and team; one finding for a machine that has not reported, or not lately (its last report is then not shown). */
export function readMachines(p: Paths, config: Config, now: Date): readonly Finding[] {
  if (config.otherTeams?.enabled !== true) return []
  return (config.otherTeams.machines ?? []).flatMap((name): readonly Finding[] => {
    const kept = keptOf(p, name)
    const age = kept === null ? Number.NaN : now.getTime() - Date.parse(kept.readAt)
    if (kept !== null && age >= 0 && age < MACHINE_KEPT_MS) {
      const shown: readonly OfTeam[] = kept.findings.map((one) => ({ team: `${name}:${one.team}`, finding: makeFinding({ rule: one.rule, subject: one.subject, severity: one.severity as Severity, message: one.message, ...(one.fix === undefined ? {} : { fix: one.fix }), keySuffix: one.key }) }))
      return namedFor(shown)
    }
    const why = kept === null ? 'it has not reported yet' : `its last report is ${Math.max(0, Math.floor(age / 60_000))} minutes old, too old to show`
    return [makeFinding({ rule: 'M-MACHINE-UNREAD', subject: name, severity: 'medium', message: `The teams on machine ${name} are not read: ${why}`, fix: `Check that the refresh of a team on ${name} runs and has \`otherTeams.reportTo\` set to this team, or take the machine out of \`otherTeams.machines\`` })]
  })
}
