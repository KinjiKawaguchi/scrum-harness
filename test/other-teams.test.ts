import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { alertsCommand } from '../src/alerts/command.ts'
import { saveSnapshot } from '../src/board/snapshot.ts'
import { parseConfig, type Config } from '../src/config.ts'
import { lintAll, loadContext } from '../src/findings/lint.ts'
import { OTHER_TEAMS_KEPT_MS } from '../src/otherteams/read.ts'
import { wakeIdleLead } from '../src/otherteams/wake.ts'
import type { SessionSignal } from '../src/team/types.ts'
import { decideWake } from '../src/watch.ts'
import { paths, writeJson } from '../src/store.ts'
import { config as base, NOW, snapshot } from './helpers.ts'
import { fakePorts } from './fake-ports.ts'

const minutes = (count: number): Date => new Date(NOW.getTime() + count * 60_000)
const signal = (name: string, state: SessionSignal['state'], since: number): SessionSignal => ({ sessionId: `sess-${name}`, name, state, since: minutes(since).toISOString(), updatedAt: NOW.toISOString(), isAlive: true, nameSince: null })
const sessionsOf = (signals: readonly SessionSignal[]) => ({ find: () => ({ name: null, pid: null }), signals: () => signals })
const leadConfig = (extra: object = {}): Config => parseConfig({ ...base, techlead: 'Lead', members: ['Alice'], otherTeams: { enabled: true }, ...extra }) as Config
const epicJson = JSON.stringify({ ...base, techlead: 'Worker', members: ['Bob'] })

/** The state folders of the teams on one machine, side by side: the lead's, and the Epic teams' with a board copy read at `readMinutes` (or none). */
function machine(epics: Readonly<Record<string, number | null>>): string {
  const root = mkdtempSync(join(tmpdir(), 'scrum-other-teams-'))
  mkdirSync(join(root, 'lead'), { recursive: true })
  for (const [name, readAt] of Object.entries(epics)) {
    mkdirSync(join(root, name), { recursive: true })
    writeFileSync(join(root, name, 'config.json'), epicJson)
    if (readAt !== null) saveSnapshot(paths(join(root, name)), { ...snapshot([]), fetchedAt: minutes(readAt).toISOString() })
  }
  return join(root, 'lead')
}

const ofOthers = (dir: string, signals: readonly SessionSignal[], config: Config = leadConfig(), now: Date = NOW) => {
  const p = paths(dir)
  const ctx = loadContext(p, config, now, sessionsOf(signals))
  return { p, ctx, active: lintAll(ctx).active }
}

describe('the lead reads the findings of the other teams on the machine', () => {
  it('shows an Epic team\'s idle member in the lead\'s lint, named with its team', () => {
    const { active } = ofOthers(machine({ 'epic-1': 0 }), [signal('Bob', 'idle', -600)])
    const found = active.filter((one) => one.rule === 'T-IDLE')
    assert.equal(found.length, 1)
    assert.match(found[0]?.message ?? '', /^\[epic-1\] Bob has been idle for 600 minutes/)
    assert.equal(found[0]?.severity, 'high')
    assert.equal(found[0]?.subject, 'epic-1/Bob')
  })

  it('shows nothing of other teams unless the lead\'s configuration turns it on', () => {
    const off = parseConfig({ ...base, techlead: 'Lead', members: ['Alice'] }) as Config
    assert.deepEqual(ofOthers(machine({ 'epic-1': 0 }), [signal('Bob', 'idle', -600)], off).active.filter((one) => one.rule === 'T-IDLE'), [])
  })

  it('leaves the low findings of other teams out', () => {
    const { ctx } = ofOthers(machine({ 'epic-1': 0 }), [signal('Bob', 'idle', -600)])
    assert.ok((ctx.otherTeams ?? []).length > 0)
    assert.ok((ctx.otherTeams ?? []).every((one) => one.severity !== 'low'))
  })

  it('writes nothing into the folder of another team', () => {
    const dir = machine({ 'epic-1': 0 })
    const epicDir = join(dir, '..', 'epic-1')
    const before = readdirSync(epicDir, { recursive: true }).toSorted()
    ofOthers(dir, [signal('Bob', 'idle', -600)])
    assert.deepEqual(readdirSync(epicDir, { recursive: true }).toSorted(), before)
  })

  it('reports a team whose board copy is older than a day once, and not its findings', () => {
    const { active } = ofOthers(machine({ 'epic-1': -30 * 60 }), [signal('Bob', 'idle', -600)])
    const named = active.filter((one) => one.message.includes('epic-1'))
    assert.deepEqual(named.map((one) => one.rule), ['M-TEAM-UNREAD'])
    assert.match(named[0]?.message ?? '', /board copy was last read 30 hours ago/)
  })

  it('reports a team that has no board copy at all as one that is not read', () => {
    const { active } = ofOthers(machine({ 'epic-1': null }), [])
    assert.deepEqual(active.filter((one) => one.message.includes('epic-1')).map((one) => one.rule), ['M-TEAM-UNREAD'])
  })

  it('shows a finding that several teams raise alike once, with all their names', () => {
    const { active } = ofOthers(machine({ 'epic-1': 0, 'epic-2': 0 }), [signal('Bob', 'idle', -600)])
    const found = active.filter((one) => one.rule === 'T-IDLE')
    assert.equal(found.length, 1)
    assert.match(found[0]?.message ?? '', /^\[epic-1, epic-2\] Bob has been idle/)
  })

  it('keeps what it read for two minutes and reads again after', () => {
    const dir = machine({ 'epic-1': 0 })
    const idle = [signal('Bob', 'idle', -600)]
    assert.equal(ofOthers(dir, idle).active.filter((one) => one.rule === 'T-IDLE').length, 1)
    assert.equal(ofOthers(dir, [], leadConfig(), minutes(1)).active.filter((one) => one.rule === 'T-IDLE').length, 1, 'inside the time it is kept, the same is shown')
    const later = new Date(NOW.getTime() + OTHER_TEAMS_KEPT_MS + 1000)
    assert.equal(ofOthers(dir, [], leadConfig(), later).active.filter((one) => one.rule === 'T-IDLE').length, 0, 'after it, it is read again')
  })
})

describe('the lead is woken by a new finding of another team', () => {
  it('the watch wakes the lead by the finding once, and not again', () => {
    const { ctx } = ofOthers(machine({ 'epic-1': 0 }), [signal('Bob', 'idle', -600)])
    const woke = decideWake(ctx, [])
    assert.equal(woke.some((one) => one.message.startsWith('[epic-1] ')), true)
    assert.deepEqual(decideWake(ctx, woke.map((one) => one.key)), [])
  })

  const waking = (dir: string, signals: readonly SessionSignal[], said: string[], windows: readonly string[] | null = ['Lead']) => {
    const { p } = ofOthers(dir, signals)
    const config = { ...leadConfig(), launch: { tmuxSession: 'lead-session', members: {} } } as unknown as Config
    const ports = fakePorts({ members: { ...fakePorts().members, windows: () => windows, say: (_session: string, _name: string, text: string) => said.push(text) }, sessions: sessionsOf(signals) })
    return { p, config, ports }
  }

  it('types one line into the window of an idle lead when no watch runs, once for each finding', () => {
    const said: string[] = []
    const { p, config, ports } = waking(machine({ 'epic-1': 0 }), [signal('Lead', 'idle', -10), signal('Bob', 'idle', -600)], said)
    const line = wakeIdleLead(p, config, NOW, ports)
    assert.match(line ?? '', /new findings? of other teams \(T-IDLE epic-1\/Bob/)
    assert.equal(said.length, 1)
    assert.equal(said[0]?.includes('\n'), false)
    assert.equal(wakeIdleLead(p, config, NOW, ports), null, 'a finding that was told is not told again')
    assert.equal(said.length, 1)
  })

  it('types nothing while a watch of the team runs, the lead is busy, or the lead has no window', () => {
    const idle = [signal('Lead', 'idle', -10), signal('Bob', 'idle', -600)]
    const watching = waking(machine({ 'epic-1': 0 }), idle, [])
    writeFileSync(watching.p.watchLock, String(process.pid))
    assert.equal(wakeIdleLead(watching.p, watching.config, NOW, watching.ports), null)
    const busy = waking(machine({ 'epic-1': 0 }), [signal('Lead', 'busy', -10), signal('Bob', 'idle', -600)], [])
    assert.equal(wakeIdleLead(busy.p, busy.config, NOW, busy.ports), null)
    const windowless = waking(machine({ 'epic-1': 0 }), idle, [], [])
    assert.equal(wakeIdleLead(windowless.p, windowless.config, NOW, windowless.ports), null)
  })

  it('does not wake the lead of a finding of its own team, only of another team\'s', () => {
    const said: string[] = []
    const { p, config, ports } = waking(machine({}), [signal('Lead', 'idle', -10), signal('Alice', 'idle', -600)], said)
    assert.equal(wakeIdleLead(p, config, NOW, ports), null)
    assert.equal(said.length, 0)
  })

  it('is told by `scrum alerts`', () => {
    const said: string[] = []
    const { p, config, ports } = waking(machine({ 'epic-1': 0 }), [signal('Lead', 'idle', -10), signal('Bob', 'idle', -600)], said)
    writeJson(p.notified, [])
    assert.match(alertsCommand(p, config, NOW, ports), /Told the idle lead of findings of other teams/)
    assert.equal(said.length, 1)
  })
})
