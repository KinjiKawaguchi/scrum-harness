import { ackNoSession } from './ack-no-session.ts'
import { beforeEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readAlertState } from '../src/alerts/state.ts'
import { runLiaisonWatch } from '../src/alerts/liaison.ts'
import { saveSnapshot } from '../src/board/snapshot.ts'
import { configPath, parseConfig, type Config } from '../src/config.ts'
import { followConfig } from '../src/config-follow.ts'
import { runMemberWatch } from '../src/dispatch/run.ts'
import { paths, type Paths } from '../src/store.ts'
import { writeHeartbeat } from '../src/team/heartbeat.ts'
import { runWatch } from '../src/watch.ts'
import { dispatchPorts, fakePorts } from './fake-ports.ts'
import { snapshot } from './helpers.ts'
import { alerts, child, enabled, epic } from './alerts-fixtures.ts'

let p: Paths
let later = 1

/** Writes the file and gives it a later time than the last write, whatever the clock of the filesystem says. */
function writeConfig(value: unknown): void {
  writeFileSync(configPath(p.dir), typeof value === 'string' ? value : JSON.stringify(value))
  later += 5000
  const at = new Date(Date.now() + later)
  utimesSync(configPath(p.dir), at, at)
}

const alertsOff: Config = { ...enabled, alerts: { ...alerts, enabled: false } }
const dispatchOff: Config = { ...enabled, dispatch: { ...enabled.dispatch!, enabled: false } }

beforeEach(() => {
  p = paths(mkdtempSync(join(tmpdir(), 'scrum-follow-')))
  later = 1
  ackNoSession(p, enabled.members)
  saveSnapshot(p, { ...snapshot([epic(), child(101, { status: 'Next' })]), fetchedAt: new Date().toISOString() })
  writeHeartbeat(p, { sessionId: 'session-SWE2', name: 'SWE2', pid: null }, 'idle', new Date(Date.now() - 20 * 60_000))
})

describe('followConfig', () => {
  it('gives the configuration it was started with until the file is written, then the file\'s, and the last good one while the file is not valid', () => {
    writeConfig(enabled)
    const current = followConfig(p.dir, alertsOff)
    assert.equal(current(), alertsOff)
    writeConfig(enabled)
    assert.equal(current().alerts?.enabled, true)
    const good = current()
    writeConfig('{ not json')
    assert.equal(current(), good)
    writeConfig(alertsOff)
    assert.equal(current().alerts?.enabled, false)
  })

  it('keeps the configuration when the file is not there', () => {
    const current = followConfig(p.dir, enabled)
    assert.equal(current(), enabled)
  })

  it('reads the file written for these tests as the configuration it stands for', () => {
    writeConfig(enabled)
    assert.equal(parseConfig(JSON.parse(JSON.stringify(enabled)))?.alerts?.enabled, true)
  })
})

describe('the loops of a watch', () => {
  it('the liaison watch gives notices once alerts is turned on in the file while it runs', async () => {
    writeConfig(alertsOff)
    setTimeout(() => writeConfig(enabled), 150)
    const message = await runLiaisonWatch(p, alertsOff, 'Liaison', { maxMs: 4000, intervalMs: 20 }, fakePorts())
    assert.match(message ?? '', /^scrum-harness: notice for the liaison/)
  })

  it('the watch of a member hands over work once dispatch is turned on in the file while it runs', async () => {
    writeConfig(dispatchOff)
    setTimeout(() => writeConfig(enabled), 150)
    const message = await runMemberWatch(p, dispatchOff, 'SWE2', { maxMs: 4000, intervalMs: 20 }, dispatchPorts(enabled, () => undefined))
    assert.match(message ?? '', /handed the next work to SWE2/)
  })

  it('the TechLead watch advances stall detection once alerts is turned on in the file while it runs', async () => {
    // Busy, so that no finding ends the watch before the file changes.
    writeHeartbeat(p, { sessionId: 'session-SWE2', name: 'SWE2', pid: null }, 'busy', new Date())
    writeConfig(alertsOff)
    setTimeout(() => writeConfig(enabled), 150)
    await runWatch(p, alertsOff, { maxMs: 600, intervalMs: 20 }, fakePorts())
    assert.deepEqual(Object.keys(readAlertState(p).epics), ['app#100'])
  })
})
