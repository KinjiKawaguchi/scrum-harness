import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readdirSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { lintAll, loadContext } from '../src/findings/lint.ts'
import type { MemberHost, Ports } from '../src/ports/index.ts'
import type { TicketDeps } from '../src/tickets/launch.ts'
import { endTicketSessions } from '../src/tickets/refresh.ts'
import { saveTicketSessions } from '../src/tickets/sessions.ts'
import { writeViewFile } from '../src/view/files.ts'
import { lintView, viewHealth } from '../src/view/health.ts'
import { STALE_LOCK_MS, withViewLock } from '../src/view/lock.ts'
import { withCopyFirst } from '../src/view/members.ts'
import { publishAfter, publishView } from '../src/view/publish.ts'
import { addStarting, dropAbandoned, readStarting, removeStartingAndLog } from '../src/view/starting.ts'
import { fakePorts } from './fake-ports.ts'
import { NOW } from './helpers.ts'
import { machine, publish, reasonOf, type Machine } from './view-fixture.ts'

const later = (milliseconds: number): Date => new Date(NOW.getTime() + milliseconds)

const findingsAt = (m: Machine, milliseconds = 0) => lintView(viewHealth(m.p), later(milliseconds)).map(({ key, severity }) => [key, severity])

const lockOf = (m: Machine): string => join(m.p.dir, 'view.lock')

/** A lock that a process which runs holds, taken this long ago. */
function heldLock(m: Machine, age: number): void {
  writeFileSync(lockOf(m), String(process.ppid))
  const then = new Date(Date.now() - age)
  utimesSync(lockOf(m), then, then)
}

describe('M-VIEW', () => {
  it('says nothing, and nothing is noted, on a machine that judges from no copy', () => {
    const m = machine(() => ({}), false)
    publish(m)
    assert.deepEqual([viewHealth(m.p), existsSync(m.p.viewWritten), existsSync(m.p.viewFailed), findingsAt(m)], [null, false, false, []])
  })

  it('says of a copy that was never written, or not for more than three turns of the timer', () => {
    const m = machine()
    assert.deepEqual(findingsAt(m), [['M-VIEW:copy:stale', 'medium']])
    publish(m)
    assert.deepEqual([findingsAt(m), findingsAt(m, 900_000)], [[], []])
    assert.deepEqual(findingsAt(m, 900_001), [['M-VIEW:copy:stale', 'medium']])
  })

  it('says why the last writing failed until one succeeds', () => {
    const m = machine()
    publish(m)
    writeFileSync(m.p.ticketSessions, '[{')
    publish(m, fakePorts())
    assert.deepEqual(findingsAt(m), [['M-VIEW:copy:failed', 'high']])
    assert.match(lintView(viewHealth(m.p), NOW)[0]?.message ?? '', /could not be written at .*ticket-sessions\.json/)
    rmSync(m.p.ticketSessions)
    publish(m)
    assert.deepEqual(findingsAt(m), [])
  })

  it('is not held up or kept quiet by a clock that was set back or ahead', () => {
    const m = machine()
    publish(m)
    writeFileSync(m.p.ticketSessions, '[{')
    publish(m, fakePorts())
    rmSync(m.p.ticketSessions)
    // The clock was set back an hour before this writing, which succeeds.
    publishView({ p: m.p, ports: fakePorts(), now: later(-3_600_000) })
    assert.deepEqual(findingsAt(m, -3_600_000), [])
    publishView({ p: m.p, ports: fakePorts(), now: later(86_400_000) })
    assert.deepEqual(findingsAt(m), [['M-VIEW:copy:stale', 'medium']])
    assert.match(lintView(viewHealth(m.p), NOW)[0]?.message ?? '', /later than now/)
    assert.deepEqual([findingsAt(m, 86_400_000 - 60_000), findingsAt(m, 86_400_000 - 60_001).length], [[], 1])
  })

  it('is not told of a writing that another writer\'s lock kept out or took over', () => {
    const m = machine()
    publish(m)
    heldLock(m, 0)
    assert.match(reasonOf(publish(m)), /holds its lock/)
    rmSync(lockOf(m))
    const overtaking = new Proxy(fakePorts(), { get: (ports, key) => (writeFileSync(lockOf(m), String(process.ppid)), ports[key as keyof Ports]) })
    // Of a later moment, so that the settings are to be put down again.
    assert.match(reasonOf(publishView({ p: m.p, ports: overtaking, now: later(1) })), /took its lock over/)
    assert.deepEqual([existsSync(m.p.viewFailed), findingsAt(m)], [false, []])
  })

  it('says the kind of an error it did not word, and nothing of what the message quotes', () => {
    const m = machine()
    const quoting = new Proxy(fakePorts(), { get: () => { throw new SyntaxError('Unexpected token in "held-in-the-file"') } })
    assert.match(reasonOf(publish(m, quoting)), /held-in-the-file/)
    const [found] = lintView(viewHealth(m.p), NOW)
    assert.match(found?.message ?? '', /an unexpected SyntaxError, which the errors log tells of/)
    assert.doesNotMatch(found?.message ?? '', /held-in-the-file/)
  })

  it('is among the findings of the lint', () => {
    const m = machine()
    const found = lintAll(loadContext(m.p, m.config, NOW, fakePorts().sessions)).active.filter((one) => one.rule === 'M-VIEW')
    assert.equal(found.length, 1)
  })
})

describe('the lock of the copy', () => {
  it('is taken from a process that has held it for longer than a writing can take, and not before', () => {
    const m = machine()
    heldLock(m, STALE_LOCK_MS / 2)
    assert.match(reasonOf(publish(m)), /holds its lock/)
    heldLock(m, STALE_LOCK_MS + 1000)
    assert.equal(publish(m).kind, 'published')
    assert.equal(existsSync(lockOf(m)), false)
  })

  it('that was taken over is known as another\'s, and is left', () => {
    const m = machine()
    const held = withViewLock(m.p.dir, (isStillOurs) => {
      const before = isStillOurs()
      writeFileSync(lockOf(m), String(process.ppid))
      return [before, isStillOurs()]
    })
    assert.deepEqual([held?.value, existsSync(lockOf(m))], [[true, false], true])
  })

  it('keeps a writer that lost it from putting anything down', () => {
    const m = machine()
    assert.equal(writeViewFile(m.top, 'board', {}, () => false), 'overtaken')
    assert.deepEqual(readdirSync(m.top).filter((name) => name.startsWith('board')), [])
    const overtaking = new Proxy(fakePorts(), { get: (ports, key) => (writeFileSync(lockOf(m), String(process.ppid)), ports[key as keyof Ports]) })
    assert.match(reasonOf(publish(m, overtaking)), /took its lock over/)
    assert.deepEqual(readdirSync(m.viewDir).map((name) => name.split('-')[0]), ['board'], 'the settings are read after the take-over, and are not put down')
  })
})

describe('what a start that died left on the list', () => {
  const entry = (name: string, startedAt: Date) => ({ name, ticket: { repo: 'app', number: 42 }, branch: 'b', base: 'main', worktree: '/w', startedAt: startedAt.toISOString() })
  const names = (m: Machine) => readStarting(m.p).map((one) => one.name)

  it('is taken off when it is over an hour old and no window or record has its name', () => {
    const m = machine()
    for (const [name, age] of [['old', 3_600_001], ['young', 3_600_000], ['open', 7_200_000], ['recorded', 7_200_000]] as const) addStarting(m.p, entry(name, later(-age)))
    saveTicketSessions(m.p.ticketSessions, [entry('recorded', NOW)])
    let windows: readonly string[] | null = null
    const host: MemberHost = { windows: () => windows, start: () => undefined, stop: () => undefined, screen: () => null, say: () => undefined, press: () => undefined }
    const deps: TicketDeps = { startFailuresPath: m.p.startFailures, paths: m.p, now: () => NOW, sleep: () => undefined, signals: () => [], machine: 'here' }
    const refreshed = () => endTicketSessions(m.config, fakePorts({ members: host }), deps).filter((line) => /start left|not cleaned/.test(line))
    assert.deepEqual([refreshed(), names(m)], [[], ['old', 'young', 'open', 'recorded']], 'windows that cannot be listed are not gone')
    windows = ['open']
    assert.deepEqual(refreshed(), ['old: its start left no window and no record, so it is no longer counted as a ticket session'])
    assert.deepEqual(names(m), ['young', 'open', 'recorded'])
  })

  it('is left as it is on a machine that judges from no copy', () => {
    const m = machine()
    addStarting(m.p, entry('old', later(-7_200_000)))
    const without = { ...m.p, viewMarker: { path: join(m.top, 'none.json'), owners: [] } }
    assert.deepEqual(dropAbandoned(without, () => assert.fail('no window is to be listed'), NOW), { names: [], problem: null })
    assert.deepEqual(names(m), ['old'])
  })
})

describe('a program that another has taken the place of', () => {
  it('starts no session, while one placed in no such way goes on', () => {
    const m = machine()
    const programs = join(m.top, 'programs')
    const [first, second] = [join(programs, 'a'.repeat(40)), join(programs, 'b'.repeat(40))]
    for (const folder of [first, second, join(programs, 'checkout')]) mkdirSync(folder, { recursive: true })
    symlinkSync(first, join(programs, 'current'))
    const opened: string[] = []
    const host: MemberHost = { windows: () => [], start: (_session, plan) => void opened.push(plan.name), stop: () => undefined, screen: () => null, say: () => undefined, press: () => undefined }
    const startedBy = (programDir: string): string => {
      const wrapped = withCopyFirst(host, () => publish(m), programDir)
      try {
        wrapped.start('team', { name: 'Alice', dir: m.top, env: { SCRUM_NAME: 'Alice' }, argv: [] })
        return 'started'
      } catch (error) {
        return (error as Error).message
      }
    }

    assert.equal(startedBy(first), 'started')
    rmSync(join(programs, 'current'))
    symlinkSync(second, join(programs, 'current'))
    assert.match(startedBy(first), /another has taken the place of/)
    assert.deepEqual([startedBy(second), startedBy(join(programs, 'checkout')), opened.length], ['started', 'started', 3])
  })
})

describe('a team that is gone', () => {
  it('has nothing written for it, and no state folder made again', () => {
    const m = machine()
    rmSync(m.p.dir, { recursive: true })
    assert.deepEqual(publish(m), { kind: 'gone' })
    publishAfter(m.p, () => assert.fail('nothing is to be asked of the outside'), NOW)
    assert.deepEqual([existsSync(m.p.dir), existsSync(m.viewDir)], [false, false])
  })

  it('has no session started for it, neither a member\'s nor a ticket\'s', () => {
    const m = machine()
    rmSync(m.p.dir, { recursive: true })
    const opened: string[] = []
    const host: MemberHost = { windows: () => [], start: (_session, plan) => void opened.push(plan.name), stop: () => undefined, screen: () => null, say: () => undefined, press: () => undefined }
    const wrapped = withCopyFirst(host, () => publish(m))
    assert.throws(() => wrapped.start('team', { name: 'Alice', dir: m.top, env: { SCRUM_NAME: 'Alice' }, argv: [] }), /state folder is gone/)
    assert.match(wrapped.startProblem?.('Alice') ?? '', /state folder is gone/)
    assert.match(addStarting(m.p, { name: 'app-42', ticket: { repo: 'app', number: 42 }, branch: 'b', base: 'main', worktree: '/w', startedAt: NOW.toISOString() }) ?? '', /is gone/)
    removeStartingAndLog(m.p, 'app-42')
    assert.deepEqual([opened, existsSync(m.p.dir)], [[], false])
  })
})
