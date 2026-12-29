import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, mkdirSync, mkdtempSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { readHookFiles } from '../src/adapters/claude-code/hook-files.ts'
import { claudeCodeSessions } from '../src/adapters/claude-code/sessions.ts'
import { leadSilentOf } from '../src/alerts/config.ts'
import { alertStep } from '../src/alerts/run.ts'
import { readAlertState } from '../src/alerts/state.ts'
import { saveSnapshot } from '../src/board/snapshot.ts'
import { teamNamesOf } from '../src/config.ts'
import type { Ack } from '../src/findings/acks.ts'
import { lintAll, loadContext } from '../src/findings/lint.ts'
import type { Finding } from '../src/findings/types.ts'
import { withHooks } from '../src/install.ts'
import { lintGuardHooks } from '../src/members/guard-hooks.ts'
import type { HookFile } from '../src/ports/index.ts'
import { paths, writeJson, type Paths } from '../src/store.ts'
import { child, enabled, epic, minutesLater } from './alerts-fixtures.ts'
import { NOW, snapshot } from './helpers.ts'

const BIN = fileURLToPath(new URL('../bin/scrum', import.meta.url))
const MEMBER = teamNamesOf(enabled)[0] as string
const temp = (): string => mkdtempSync(join(tmpdir(), 'scrum-guard-hooks-'))
type Directory = { readonly sessions: string; readonly settings: string }

/** A Claude Code directory with a settings file of this text (none when null) and a live session of each name. */
function directory(settings: string | null, names: readonly string[] = [MEMBER]): Directory {
  const root = temp()
  mkdirSync(join(root, 'sessions'))
  names.forEach((name, index) => writeFileSync(join(root, 'sessions', `${process.pid}-${index}.json`), JSON.stringify({ pid: process.pid, sessionId: `sid-${name}`, name, status: 'idle', statusUpdatedAt: Date.now() })))
  if (settings !== null) writeFileSync(join(root, 'settings.json'), settings)
  return { sessions: join(root, 'sessions'), settings: join(root, 'settings.json') }
}
const sessionsOf = (...dirs: readonly Directory[]) => claudeCodeSessions(dirs.map((dir) => dir.sessions), [], dirs.map((dir) => dir.settings))
const whole = (extra: object = {}): string => JSON.stringify({ ...withHooks({}, BIN), ...extra })
const without = (event: string): string => {
  const settings = JSON.parse(whole()) as { hooks: Record<string, unknown> }
  delete settings.hooks[event]
  return JSON.stringify(settings)
}
const state = (acks: readonly Ack[] = []): Paths => {
  const p = paths(temp())
  writeJson(p.acks, acks)
  return p
}
const ofGuard = (findings: readonly Finding[]): readonly Finding[] => findings.filter((one) => /^M-(?:GUARD|HOOKS)/.test(one.rule))
/** The findings through lint, of settings files whose directories have a live session of the member. */
const found = (settings: string | null, names?: readonly string[], p = state()): readonly Finding[] => ofGuard(lintAll(loadContext(p, enabled, NOW, sessionsOf(directory(settings, names)))).active)
const said = (findings: readonly Finding[]): readonly string[] => findings.map((one) => `${one.rule} ${one.severity}`)

describe('the harness\'s hooks in the settings files that the team runs under', () => {
  it('is silent for a file as an install writes it, and tells each way in which the guard is not on', () => {
    assert.deepEqual(said(found(whole())), [])
    assert.deepEqual(said(found(without('PreToolUse'))), ['M-GUARD-GONE high'])
    assert.deepEqual(said(found(whole({ disableAllHooks: true }))), ['M-GUARD-GONE high'])
    assert.deepEqual(said(found(whole({ env: { PATH: '/x' } }))), ['M-GUARD-EMPTIED high'])
    assert.deepEqual(said(found(null)), ['M-GUARD-UNREAD high'])
    assert.deepEqual(said(found('{ not json')), ['M-GUARD-UNREAD high'])
  })

  it('names the member, the file, the hook and the command that mends it', () => {
    const dir = directory(without('PreToolUse'))
    const [finding] = ofGuard(lintAll(loadContext(state(), enabled, NOW, sessionsOf(dir))).active)
    assert.equal(finding?.subject, dir.settings)
    assert.equal(finding?.message, `The guard is not on for ${MEMBER}: ${dir.settings} does not have, as an install writes it: the hook of PreToolUse.`)
    assert.equal(finding?.fix, `Run \`scrum install --dir ${dirname(dir.settings)}\``)
    assert.match(found(without('Stop'))[0]?.message ?? '', /^The harness's hooks are not all on for .*: the hook of Stop, the watch of Stop\.$/)
    assert.match(found(whole({ disableAllHooks: true }))[0]?.fix ?? '', /^Take `disableAllHooks` out of the file/)
    assert.match(found(whole({ disableAllHooks: true }))[0]?.message ?? '', /^The guard is not on for /)
  })

  it('names five of a longer list, and says how many more there are', () => {
    const names = (many: number): string => found(whole({ env: Object.fromEntries(Array.from({ length: many }, (_one, at) => [`SCRUM_${at}`, 'x'])) }))[0]?.message ?? ''
    assert.match(names(5), /sets SCRUM_0, SCRUM_1, SCRUM_2, SCRUM_3, SCRUM_4, which/)
    assert.match(names(7), /sets SCRUM_0, SCRUM_1, SCRUM_2, SCRUM_3, SCRUM_4 and 2 more, which/)
  })

  it('never tells a value of `env`', () => {
    const [finding] = found(whole({ env: { NODE_OPTIONS: '--import /secret/first.mjs' } }))
    assert.match(finding?.message ?? '', /sets NODE_OPTIONS,/)
    assert.doesNotMatch(JSON.stringify(finding), /secret/)
  })

  it('judges each directory that a live session of the team runs under, a ticket\'s among them', () => {
    assert.deepEqual(said(found('{}', ['Stranger'])), [])
    assert.deepEqual(said(found('{}', [])), [])
    const file: HookFile = { path: '/cfg/settings.json', sessions: ['app-42'], gaps: [{ kind: 'gone', what: 'the hook of Stop' }], elsewhere: [], others: [] }
    const ticket = { name: 'app-42' } as never
    assert.deepEqual(said(lintGuardHooks({ hookFiles: [file], config: enabled, now: NOW })), [])
    assert.deepEqual(said(lintGuardHooks({ hookFiles: [file], ticketSessions: [ticket], config: enabled, now: NOW })), ['M-GUARD-GONE high'])
  })

  it('asks a file for the tools that the team configured', () => {
    const config = { ...enabled, hookTools: ['mcp__tracker__.*'] }
    const judge = (tools: readonly string[]) => said(ofGuard(lintAll(loadContext(state(), config, NOW, sessionsOf(directory(JSON.stringify(withHooks({}, BIN, tools)))))).active))
    assert.deepEqual(judge(config.hookTools), [])
    assert.deepEqual(judge([]), ['M-GUARD-GONE high'])
  })

  it('says that nothing is checked when the session folder and the settings file are not of one directory', () => {
    const [a, b] = [directory('{}'), directory('{}')]
    const apart = claudeCodeSessions([a.sessions], [], [b.settings])
    assert.deepEqual(said(ofGuard(lintAll(loadContext(state(), enabled, NOW, apart)).active)), ['M-GUARD-UNCHECKED low'])
  })

  it('tells of hooks that run from another checkout, high when it is not there', () => {
    const other = join(temp(), 'bin')
    mkdirSync(other)
    writeFileSync(join(other, 'scrum'), '#!/bin/sh\n')
    const elsewhere = JSON.stringify(withHooks({}, join(other, 'scrum')))
    assert.deepEqual(said(found(elsewhere)), ['M-GUARD-ELSEWHERE high'])
    chmodSync(join(other, 'scrum'), 0o755)
    assert.deepEqual(said(found(elsewhere)), ['M-GUARD-ELSEWHERE medium'])
    // The same checkout by a link to it is no other one.
    const link = join(temp(), 'linked')
    symlinkSync(dirname(dirname(BIN)), link)
    assert.deepEqual(said(found(JSON.stringify(withHooks({}, join(link, 'bin/scrum'))))), [])
  })

  it('takes no acknowledgement for a guard that is not on, and one for the findings below high', () => {
    const dir = directory(without('PreToolUse'))
    const ack = (rule: string, subject: string): Ack => ({ rule, subject, until: minutesLater(60).toISOString(), reason: 'known', at: NOW.toISOString() })
    const judge = (settings: Directory, rule: string) => {
      const sessions = sessionsOf(settings)
      const subject = ofGuard(lintAll(loadContext(state(), enabled, NOW, sessions)).active)[0]?.subject ?? ''
      return said(ofGuard(lintAll(loadContext(state([ack(rule, subject)]), enabled, NOW, sessions)).active))
    }
    assert.deepEqual(judge(dir, 'M-GUARD-GONE'), ['M-GUARD-GONE high'])
    const other = join(temp(), 'bin')
    mkdirSync(other)
    writeFileSync(join(other, 'scrum'), '#!/bin/sh\n', { mode: 0o755 })
    assert.deepEqual(judge(directory(JSON.stringify(withHooks({}, join(other, 'scrum')))), 'M-GUARD-ELSEWHERE'), [])
  })

  it('reads the file and changes nothing in it', () => {
    const [read] = readHookFiles([directory('{ not json').settings], () => null, [])
    assert.deepEqual([read?.gaps, read?.elsewhere, read?.others], [[{ kind: 'unread', what: 'the file' }], [], []])
  })
})

describe('what a round of alerts does with them', () => {
  const round = (p: Paths, sessions: ReturnType<typeof sessionsOf>, now: Date, sent: string[]) => alertStep(p, enabled, now, { notify: (_title, body) => { sent.push(body) }, sessions, isLiaison: false })

  it('tells the owner at once that a guard is not on, not again within the interval, and again after it is right and wrong once more', () => {
    const p = state()
    saveSnapshot(p, snapshot([epic(), child(101, { status: 'In Progress', assignee: 'SWE1' })]))
    const dir = directory(without('PreToolUse'))
    const sent: string[] = []
    round(p, sessionsOf(dir), NOW, sent)
    assert.equal(sent.length, 1)
    assert.match(sent[0] ?? '', /The guard is not on for .*scrum install --dir/)
    round(p, sessionsOf(dir), minutesLater(5), sent)
    assert.equal(sent.length, 1)
    writeFileSync(dir.settings, whole())
    round(p, sessionsOf(dir), minutesLater(10), sent)
    assert.deepEqual(readAlertState(p).desktopSent, [])
    writeFileSync(dir.settings, without('PreToolUse'))
    round(p, sessionsOf(dir), minutesLater(300), sent)
    assert.equal(sent.length, 2)
  })

  it('tells the owner again after the interval while the guard stays off', () => {
    const p = state()
    const dir = directory(without('PreToolUse'))
    const interval = leadSilentOf(enabled).pushMinutes
    const sent: string[] = []
    const after = (minutes: number): number => {
      round(p, sessionsOf(dir), minutesLater(minutes), sent)
      return sent.length
    }
    assert.deepEqual([after(0), after(interval - 1), after(interval), after(interval + 1)], [1, 1, 2, 2])
  })

  it('leaves the findings below high to the lead', () => {
    const other = join(temp(), 'bin')
    mkdirSync(other)
    writeFileSync(join(other, 'scrum'), '#!/bin/sh\n', { mode: 0o755 })
    const [p, dir, sent] = [state(), directory(JSON.stringify(withHooks({}, join(other, 'scrum')))), [] as string[]]
    round(p, sessionsOf(dir), NOW, sent)
    assert.deepEqual(said(ofGuard(lintAll(loadContext(p, enabled, NOW, sessionsOf(dir))).active)), ['M-GUARD-ELSEWHERE medium'])
    assert.deepEqual(sent, [])
  })

  it('tells the owner at once that the guard is off where another hook was gone before', () => {
    const p = state()
    const dir = directory(without('Stop'))
    const sent: string[] = []
    round(p, sessionsOf(dir), NOW, sent)
    const settings = JSON.parse(without('Stop')) as { hooks: Record<string, unknown> }
    delete settings.hooks.PreToolUse
    writeFileSync(dir.settings, JSON.stringify(settings))
    round(p, sessionsOf(dir), minutesLater(5), sent)
    round(p, sessionsOf(dir), minutesLater(10), sent)
    assert.deepEqual(sent.map((body) => /The guard is not on for/.test(body)), [false, true])
  })

  it('writes nothing in a round with no board where nothing is new', () => {
    const p = state()
    const dir = directory(whole())
    round(p, sessionsOf(dir), NOW, [])
    const first = statSync(p.alertsState)
    round(p, sessionsOf(dir), minutesLater(5), [])
    assert.deepEqual([statSync(p.alertsState).ino, statSync(p.alertsState).mtimeMs], [first.ino, first.mtimeMs])
  })

  it('takes the hooks and plugins of the first look as known, however many', () => {
    const p = state()
    const others = Array.from({ length: 12 }, (_, at) => ({ hooks: [{ type: 'command', command: `~/mine-${at}.sh` }] }))
    const dirs = ['a', 'b'].map((name) => directory(JSON.stringify({ ...withHooks({ hooks: { PreCompact: others } }, BIN), enabledPlugins: { [`${name}@market`]: true } })))
    const sent: string[] = []
    for (const minutes of [0, 5, 10]) {
      round(p, sessionsOf(...dirs), minutesLater(minutes), sent)
      assert.deepEqual(said(ofGuard(lintAll(loadContext(p, enabled, minutesLater(minutes), sessionsOf(...dirs))).active)), [])
    }
    assert.deepEqual(sent, [])
    assert.equal(Object.values(readAlertState(p).otherHooks ?? {}).flatMap((seen) => Object.keys(seen)).length, 26)
  })

  it('tells the owner with no board too, and keeps what was kept of the findings that need one', () => {
    const p = state()
    const kept = { epics: { 'app#100': NOW.toISOString() }, empty: {}, desktopSent: ['a'], liaisonSent: ['b'], ownerPushedAt: {}, silent: { k: { since: NOW.toISOString(), label: 'T-IDLE a' } } }
    writeJson(p.alertsState, kept)
    rmSync(p.snapshot, { force: true })
    const sent: string[] = []
    const dir = directory(null)
    round(p, sessionsOf(dir), NOW, sent)
    assert.equal(sent.length, 1)
    const after = readAlertState(p)
    assert.deepEqual([after.epics, after.silent, after.liaisonSent, after.desktopSent], [kept.epics, kept.silent, ['b'], [`M-GUARD-UNREAD:${dir.settings}`, 'a'].toSorted()])
  })

  const mine = (...names: readonly string[]) => ({ PreCompact: [{ hooks: names.map((name) => ({ type: 'command', command: `~/secret/${name}.sh` })) }] })
  const withMine = (...names: readonly string[]): string => JSON.stringify(withHooks({ hooks: mine(...names) }, BIN))
  const newOnes = (p: Paths, at: Date, ...dirs: readonly Directory[]) => ofGuard(lintAll(loadContext(p, enabled, at, sessionsOf(...dirs))).active).filter((one) => one.rule === 'M-HOOKS-NEW')

  it('tells of a hook that came in with a board too, and by another key once one more came in', () => {
    const p = state()
    saveSnapshot(p, snapshot([epic(), child(101, { status: 'In Progress', assignee: 'SWE1' })]))
    const dir = directory(withMine('first'))
    round(p, sessionsOf(dir), NOW, [])
    writeFileSync(dir.settings, withMine('first', 'second'))
    round(p, sessionsOf(dir), minutesLater(5), [])
    const one = newOnes(p, minutesLater(6), dir)
    writeFileSync(dir.settings, withMine('first', 'second', 'third'))
    round(p, sessionsOf(dir), minutesLater(10), [])
    const two = newOnes(p, minutesLater(11), dir)
    assert.deepEqual([one.length, two.length], [1, 1])
    assert.match(two[0]?.message ?? '', /: a hook of PreCompact, a hook of PreCompact\.$/)
    assert.notEqual(one[0]?.key, two[0]?.key)
  })

  it('knows the hooks of a file again after it could not be read, and after no session ran under it for a while', () => {
    const p = state()
    const [a, b] = [directory(withMine('first')), directory(withMine('first'))]
    round(p, sessionsOf(a, b), NOW, [])
    writeFileSync(a.settings, '{ not json')
    round(p, sessionsOf(a, b), minutesLater(5), [])
    writeFileSync(a.settings, withMine('first'))
    round(p, sessionsOf(a, b), minutesLater(10), [])
    assert.deepEqual(newOnes(p, minutesLater(10), a, b), [])
    writeFileSync(b.settings, withMine('first', 'second'))
    round(p, sessionsOf(b), minutesLater(15), [])
    writeFileSync(a.settings, withMine('first', 'second'))
    round(p, sessionsOf(a, b), minutesLater(20), [])
    assert.deepEqual(newOnes(p, minutesLater(20), a, b).map((one) => one.subject).toSorted(), [a.settings, b.settings].toSorted())
  })

  it('looks at a file as for the first time where what was kept of it is not of the form', () => {
    const p = state()
    const dir = directory(withMine('first'))
    for (const kept of [7, null, ['a'], { print: 5 }]) {
      writeJson(p.alertsState, { otherHooks: { [dir.settings]: kept } })
      round(p, sessionsOf(dir), NOW, [])
      assert.deepEqual(newOnes(p, NOW, dir), [], JSON.stringify(kept))
      assert.deepEqual(Object.values(readAlertState(p).otherHooks?.[dir.settings] ?? {}), [''], JSON.stringify(kept))
    }
  })

  it('tells of a hook that came in after the first look, for a day', () => {
    const p = state()
    const dir = directory(withMine('first'))
    const now = (at: Date) => ofGuard(lintAll(loadContext(p, enabled, at, sessionsOf(dir))).active)
    round(p, sessionsOf(dir), NOW, [])
    assert.deepEqual(said(now(NOW)), [])
    writeFileSync(dir.settings, withMine('second'))
    round(p, sessionsOf(dir), minutesLater(5), [])
    assert.deepEqual(said(now(minutesLater(6))), ['M-HOOKS-NEW low'])
    assert.match(now(minutesLater(6))[0]?.message ?? '', /in the last 24 hours: a hook of PreCompact\.$/)
    assert.doesNotMatch(JSON.stringify([now(minutesLater(6)), readAlertState(p)]), /secret/)
    round(p, sessionsOf(dir), minutesLater(10), [])
    assert.deepEqual(said(now(minutesLater(5 + 24 * 60 - 1))), ['M-HOOKS-NEW low'])
    assert.deepEqual(said(now(minutesLater(5 + 24 * 60))), [])
  })
})
