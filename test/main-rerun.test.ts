import { beforeEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseAlerts } from '../src/alerts/config.ts'
import type { Config } from '../src/config.ts'
import { evaluateMainRed } from '../src/mainwatch/evaluate.ts'
import { parseMainWatch } from '../src/mainwatch/config.ts'
import { readMainRecord } from '../src/mainwatch/record.ts'
import { refreshMainWatch } from '../src/mainwatch/refresh.ts'
import type { MainCheck, MainRead, Ports } from '../src/ports/index.ts'
import { config as baseConfig } from './agency-runtime-board.ts'
import { fakePorts } from './fake-ports.ts'
import { NOW } from './helpers.ts'

const iso = (minutesAgo: number): string => new Date(NOW.getTime() - minutesAgo * 60_000).toISOString()
const watch = { repos: ['acme/app'], requiredChecks: ['test (node 24)', 'test (node 26)'], installSteps: ['Install dependencies', 'Download tools'] }
const withAlerts = (mainWatch: object = watch): Config => ({ ...baseConfig, alerts: parseAlerts({ enabled: true, mainWatch }) }) as Config
const failed = (name: string, step: string | null, runId: number | null = 700): MainCheck => ({ name, result: 'failure', completedAt: iso(40), runId, failedStep: step, url: 'https://example.test/job' })
const green = (name: string): MainCheck => ({ name, result: 'success', completedAt: iso(40), runId: 700, failedStep: null, url: null })
const read = (checks: readonly MainCheck[], sha = 'a'.repeat(40)): MainRead => ({ branch: 'main', sha, checks })

describe('alerts.mainWatch.installSteps', () => {
  it('is kept when it is a list of names, and refused when it is anything else', () => {
    assert.deepEqual(parseMainWatch({ repos: ['acme/app'], installSteps: ['Install dependencies'] })?.installSteps, ['Install dependencies'])
    assert.equal(parseMainWatch({ repos: ['acme/app'] })?.installSteps, undefined)
    for (const bad of ['Install dependencies', [1], ['bad\nname'], Array.from({ length: 21 }, (_, index) => `step ${index}`)]) {
      assert.equal(parseMainWatch({ repos: ['acme/app'], installSteps: bad }), null, JSON.stringify(bad))
    }
  })
})

describe('running a failed install again', () => {
  let path: string
  let asked: Array<readonly [string, number]>
  let isTaken: boolean
  beforeEach(() => {
    path = join(mkdtempSync(join(tmpdir(), 'scrum-main-rerun-')), 'main-checks.json')
    asked = []
    isTaken = true
  })
  const portsOf = (reads: () => MainRead): Ports => ({
    ...fakePorts(),
    mainChecks: { read: () => reads(), rerunFailed: (repo, runId) => { asked.push([repo, runId]); return isTaken } },
  })

  it('runs the failed jobs of the run once when a check that counts failed at an install step', () => {
    const ports = portsOf(() => read([failed('test (node 24)', 'Install dependencies'), failed('test (node 26)', 'Install dependencies'), green('lint')]))
    refreshMainWatch(withAlerts(), ports, path, NOW)
    assert.deepEqual(asked, [['acme/app', 700]])
    assert.deepEqual(readMainRecord(path)?.repos['acme/app']?.rerun, [700])
  })
  it('does not run a run again that it has run again, however long the check stays red', () => {
    const ports = portsOf(() => read([failed('test (node 24)', 'Install dependencies')]))
    refreshMainWatch(withAlerts(), ports, path, NOW)
    refreshMainWatch(withAlerts(), ports, path, new Date(NOW.getTime() + 5 * 60_000))
    refreshMainWatch(withAlerts(), ports, path, new Date(NOW.getTime() + 10 * 60_000))
    assert.equal(asked.length, 1)
  })
  it('runs a run of a newer commit once more', () => {
    refreshMainWatch(withAlerts(), portsOf(() => read([failed('test (node 24)', 'Install dependencies', 700)])), path, NOW)
    refreshMainWatch(withAlerts(), portsOf(() => read([failed('test (node 24)', 'Download tools', 701)], 'b'.repeat(40))), path, NOW)
    assert.deepEqual(asked, [['acme/app', 700], ['acme/app', 701]])
  })
  it('leaves a failure at any other step, one without a step or a run, and a check that does not count', () => {
    for (const one of [failed('test (node 24)', 'Run tests'), failed('test (node 24)', null), failed('test (node 24)', 'Install dependencies', null), failed('e2e', 'Install dependencies')]) {
      refreshMainWatch(withAlerts(), portsOf(() => read([one])), path, NOW)
    }
    assert.deepEqual(asked, [])
  })
  it('runs nothing again without installSteps', () => {
    const { installSteps: _unused, ...plain } = watch
    refreshMainWatch(withAlerts(plain), portsOf(() => read([failed('test (node 24)', 'Install dependencies')])), path, NOW)
    assert.deepEqual(asked, [])
  })
  it('tries a run again at the next read when the code host did not take it', () => {
    isTaken = false
    const ports = portsOf(() => read([failed('test (node 24)', 'Install dependencies')]))
    refreshMainWatch(withAlerts(), ports, path, NOW)
    assert.equal(readMainRecord(path)?.repos['acme/app']?.rerun, undefined)
    isTaken = true
    refreshMainWatch(withAlerts(), ports, path, NOW)
    assert.equal(asked.length, 2)
    assert.deepEqual(readMainRecord(path)?.repos['acme/app']?.rerun, [700])
  })
  it('forgets the runs once main is green, and the lead is told when the second try fails too', () => {
    let current = read([failed('test (node 24)', 'Install dependencies')])
    const ports = portsOf(() => current)
    refreshMainWatch(withAlerts(), ports, path, NOW)
    refreshMainWatch(withAlerts(), ports, path, NOW)
    const red = readMainRecord(path)
    const result = evaluateMainRed(red, withAlerts(), new Date(NOW.getTime() + 60 * 60_000))
    assert.match(result.findings[0]?.message ?? '', /test \(node 24\) \(step "Install dependencies"\)/)
    assert.match(result.findings[0]?.fix ?? '', /already ran the failed jobs again once/)
    current = read([green('test (node 24)')], 'c'.repeat(40))
    refreshMainWatch(withAlerts(), ports, path, NOW)
    assert.equal(readMainRecord(path)?.repos['acme/app']?.rerun, undefined)
  })
})
