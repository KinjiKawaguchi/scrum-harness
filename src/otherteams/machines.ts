import { mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Config } from '../config.ts'
import { makeFinding, type Finding, type Severity } from '../findings/types.ts'
import type { Ports } from '../ports/index.ts'
import { writeJson, type Paths } from '../store.ts'
import { namedFor, type OfTeam } from './read.ts'

/** A finding of a team on another machine as that machine tells it: no more than the finding has, each text cut to a line of bounded length. */
export type MachineFinding = { readonly team: string; readonly rule: string; readonly key: string; readonly subject: string; readonly severity: 'high' | 'medium'; readonly message: string; readonly fix?: string }

type Kept = { readonly readAt: string; readonly findings: readonly MachineFinding[]; readonly problem?: string }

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

/** The findings a machine printed (`scrum other-teams`), or null when it is not a list of them. One that is not sound makes the whole answer unsound: a machine that sends junk is not read. */
export function parseMachineFindings(text: string): readonly MachineFinding[] | null {
  if (text.length > MOST_BYTES) return null
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    return null
  }
  if (!Array.isArray(raw) || raw.length > MOST_FINDINGS) return null
  const parsed = raw.map(parseFinding)
  return parsed.some((one) => one === null) ? null : (parsed as readonly MachineFinding[])
}

const fileOf = (p: Paths, machine: string): string => join(p.otherMachines, `${machine}.json`)

const keptOf = (p: Paths, machine: string): Kept | null => {
  try {
    const value: unknown = JSON.parse(readFileSync(fileOf(p, machine), 'utf8'))
    if (!isObject(value) || typeof value.readAt !== 'string' || !Array.isArray(value.findings)) return null
    const findings = value.findings.map(parseFinding)
    if (findings.some((one) => one === null)) return null
    return { readAt: value.readAt, findings: findings as readonly MachineFinding[], ...(typeof value.problem === 'string' ? { problem: value.problem } : {}) }
  } catch {
    return null
  }
}

/**
 * Asks each machine of `otherTeams.machines` for the findings of its teams (`scrum other-teams` there, over ssh) and keeps the answer. It is the scheduler's step
 * (`scrum alerts`, every 5 minutes), so that a lint never waits for another machine. A machine that cannot be asked keeps its last answer and the reason. The lines to
 * print: one for each machine that could not be read.
 */
export function pullMachines(p: Paths, config: Config, now: Date, ports: Pick<Ports, 'remote'>): readonly string[] {
  const machines = config.otherTeams?.machines
  if (config.otherTeams?.enabled !== true || machines === undefined) return []
  return Object.entries(machines).flatMap(([name, machine]): readonly string[] => {
    if (machine.ssh === undefined) return []
    const before = keptOf(p, name)
    const result = ports.remote.run(machine.ssh, [...(machine.command ?? ['scrum']), 'other-teams'])
    const parsed = result.isOk ? parseMachineFindings(result.output) : null
    const problem = result.isOk ? (parsed === null ? 'its answer is not a list of findings' : undefined) : oneLine(result.output, 200)
    const kept: Kept = parsed === null ? { readAt: before?.readAt ?? '', findings: before?.findings ?? [], problem: problem ?? 'unknown' } : { readAt: now.toISOString(), findings: parsed }
    mkdirSync(p.otherMachines, { recursive: true })
    writeJson(fileOf(p, name), kept)
    return parsed === null ? [`${name}: its teams could not be read: ${problem ?? 'unknown'}`] : []
  })
}

/** The findings of the teams on the other machines as the lead reads them, each with the machine and team; one finding for a machine that is not read (not asked, not answering, or answered too long ago). */
export function readMachines(p: Paths, config: Config, now: Date): readonly Finding[] {
  const machines = config.otherTeams?.machines
  if (config.otherTeams?.enabled !== true || machines === undefined) return []
  return Object.entries(machines).flatMap(([name, machine]): readonly Finding[] => {
    if (machine.ssh === undefined || !NAME.test(name)) return []
    const kept = keptOf(p, name)
    const age = kept === null || kept.readAt === '' ? Number.NaN : now.getTime() - Date.parse(kept.readAt)
    const isFresh = age >= 0 && age < MACHINE_KEPT_MS
    const shown: readonly OfTeam[] = !isFresh || kept === null ? [] : kept.findings.map((one) => ({ team: `${name}:${one.team}`, finding: makeFinding({ rule: one.rule, subject: one.subject, severity: one.severity as Severity, message: one.message, ...(one.fix === undefined ? {} : { fix: one.fix }), keySuffix: one.key }) }))
    const unread = isFresh && kept?.problem === undefined ? [] : [makeFinding({ rule: 'M-MACHINE-UNREAD', subject: name, severity: 'medium', message: `The teams on machine ${name} are not read: ${kept?.problem ?? 'they were never asked (scrum alerts asks them)'}${isFresh ? '' : ' (the last answer is too old to show)'}`, fix: `Check that \`scrum other-teams\` runs there over ssh (\`otherTeams.machines.${name}\`), or take the machine out of the setting` })]
    return [...namedFor(shown), ...unread]
  })
}
