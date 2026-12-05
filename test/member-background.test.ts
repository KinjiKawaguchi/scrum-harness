import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { collectSignals } from '../src/findings/lint.ts'
import { BACKGROUND_LOOK_MINUTES, BACKGROUND_WORK_MINUTES, isWorkingInBackground, updatedBackgrounds, withBackgroundWork } from '../src/members/background.ts'
import { paths, writeJson, type Paths } from '../src/store.ts'
import type { SessionSignal } from '../src/team/types.ts'
import { config, NOW } from './helpers.ts'

const stateOf = (signals: readonly SessionSignal[]): string | undefined => signals.find((one) => one.sessionId === 's-SWE1')?.state
const minutesAfter = (start: Date, minutes: number): Date => new Date(start.getTime() + minutes * 60_000)
const signal = (name: string, state: SessionSignal['state']): SessionSignal => ({ sessionId: `s-${name}`, name, state, since: minutesAfter(NOW, -50).toISOString(), updatedAt: NOW.toISOString(), isAlive: true, nameSince: null })

describe('a member that waits on a command it started', () => {
  it('is kept from the first look at a window that shows one, with the time of that look and not of a later one', () => {
    const first = updatedBackgrounds({}, { SWE1: true, SWE2: false }, NOW)
    assert.deepEqual(first, { SWE1: { since: NOW.toISOString(), seenAt: NOW.toISOString() } })
    const later = updatedBackgrounds(first, { SWE1: true }, minutesAfter(NOW, 10))
    assert.deepEqual(later.SWE1, { since: NOW.toISOString(), seenAt: minutesAfter(NOW, 10).toISOString() })
  })

  it('is dropped when the window shows none, and kept when the window was not read', () => {
    const known = updatedBackgrounds({}, { SWE1: true, SWE2: true }, NOW)
    const next = updatedBackgrounds(known, { SWE1: false }, minutesAfter(NOW, 5))
    assert.deepEqual(Object.keys(next), ['SWE2'])
    assert.equal(next.SWE2?.seenAt, NOW.toISOString())
  })

  it('counts as working while it was seen lately and for less than the bound', () => {
    const work = { since: NOW.toISOString(), seenAt: NOW.toISOString() }
    assert.equal(isWorkingInBackground(work, minutesAfter(NOW, BACKGROUND_LOOK_MINUTES)), true)
    assert.equal(isWorkingInBackground(work, minutesAfter(NOW, BACKGROUND_LOOK_MINUTES + 1)), false)
    const long = { since: NOW.toISOString(), seenAt: minutesAfter(NOW, BACKGROUND_WORK_MINUTES).toISOString() }
    assert.equal(isWorkingInBackground(long, minutesAfter(NOW, BACKGROUND_WORK_MINUTES - 1)), true)
    assert.equal(isWorkingInBackground(long, minutesAfter(NOW, BACKGROUND_WORK_MINUTES)), false)
    assert.equal(isWorkingInBackground(undefined, NOW), false)
  })

  it('shows an idle member as busy, and no other state or member', () => {
    const work = { SWE1: { since: NOW.toISOString(), seenAt: NOW.toISOString() } }
    const shown = withBackgroundWork([signal('SWE1', 'idle'), signal('SWE1-2', 'idle'), signal('SWE2', 'idle'), signal('SWE1', 'waiting')], work, NOW)
    assert.deepEqual(shown.map((one) => one.state), ['busy', 'idle', 'idle', 'waiting'])
  })

  it('is counted from the same record by the signals the findings and the hand-over read', () => {
    const p: Paths = paths(mkdtempSync(join(tmpdir(), 'scrum-background-')))
    const sessions = { find: () => ({ name: null, pid: null }), signals: () => [signal('SWE1', 'idle')] }
    assert.equal(stateOf(collectSignals(p, config, NOW, sessions)), 'idle')
    writeJson(p.memberBackground, { SWE1: { since: minutesAfter(NOW, -30).toISOString(), seenAt: minutesAfter(NOW, -1).toISOString() } })
    assert.equal(stateOf(collectSignals(p, config, NOW, sessions)), 'busy')
    assert.equal(stateOf(collectSignals(p, config, minutesAfter(NOW, BACKGROUND_WORK_MINUTES), sessions)), 'idle')
  })
})
