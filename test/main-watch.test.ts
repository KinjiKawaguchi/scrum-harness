import { beforeEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseAlerts } from '../src/alerts/config.ts'
import { githubMainChecks, runIdOf } from '../src/adapters/github/main-checks.ts'
import type { Config } from '../src/config.ts'
import { evaluateMainRed } from '../src/mainwatch/evaluate.ts'
import { parseMainWatch } from '../src/mainwatch/config.ts'
import { readMainRecord, type MainRecord } from '../src/mainwatch/record.ts'
import { mainStateOf, refreshMainWatch } from '../src/mainwatch/refresh.ts'
import type { MainCheck, MainRead, Ports } from '../src/ports/index.ts'
import { config as baseConfig } from './agency-runtime-board.ts'
import { fakePorts } from './fake-ports.ts'
import { NOW } from './helpers.ts'

const iso = (minutesAgo: number): string => new Date(NOW.getTime() - minutesAgo * 60_000).toISOString()
const watch = { repos: ['acme/app'], requiredChecks: [], leadMinutes: 30, ownerMinutes: 120 }
const withAlerts = (mainWatch: object = watch): Config => ({ ...baseConfig, alerts: parseAlerts({ enabled: true, mainWatch }) }) as Config
const check = (name: string, result: MainCheck['result'], minutesAgo: number | null = 5, extra: Partial<MainCheck> = {}): MainCheck => ({ name, result, completedAt: minutesAgo === null ? null : iso(minutesAgo), runId: 900, failedStep: null, url: `https://example.test/${name}`, ...extra })
const read = (checks: readonly MainCheck[], sha = 'a'.repeat(40)): MainRead => ({ branch: 'main', sha, checks })

describe('parseMainWatch', () => {
  it('takes the repositories and fills the times', () => {
    assert.deepEqual(parseMainWatch({ repos: ['acme/app'] }), watch)
    assert.deepEqual(parseMainWatch({ repos: ['acme/app'], requiredChecks: ['test (node 24)'], leadMinutes: 10, ownerMinutes: 60 }), { repos: ['acme/app'], requiredChecks: ['test (node 24)'], leadMinutes: 10, ownerMinutes: 60 })
  })
  it('refuses a key it does not know, no repository, a bad name, a time of the wrong kind, or an owner time before the lead time', () => {
    for (const bad of [{ repos: ['acme/app'], extra: 1 }, { repos: [] }, { repos: ['app'] }, { repos: ['acme/app'], leadMinutes: 0 }, { repos: ['acme/app'], leadMinutes: 1.5 }, { repos: ['acme/app'], leadMinutes: 60, ownerMinutes: 30 }, 'acme/app', null]) {
      assert.equal(parseMainWatch(bad), null, JSON.stringify(bad))
    }
  })
  it('leaves the alerts without the section off, and stops the alerts config that has a bad one', () => {
    assert.equal(parseAlerts({ enabled: true })?.mainWatch, undefined)
    assert.deepEqual(parseAlerts({ enabled: true, mainWatch: { repos: ['acme/app'] } })?.mainWatch, watch)
    assert.equal(parseAlerts({ enabled: true, mainWatch: { repos: [] } }), undefined)
  })
})

describe('mainStateOf', () => {
  it('is green when nothing that counts fails', () => {
    assert.deepEqual(mainStateOf(read([check('test', 'success'), check('lint', 'pending', null)]), watch, undefined, NOW), { sha: 'a'.repeat(40), redSince: null, failing: [] })
  })
  it('is red since the failing check finished, naming the job and the step', () => {
    const state = mainStateOf(read([check('e2e', 'failure', 50, { failedStep: 'Install tools' }), check('test', 'success')]), watch, undefined, NOW)
    assert.equal(state.redSince, iso(50))
    assert.deepEqual(state.failing.map((one) => [one.name, one.failedStep]), [['e2e', 'Install tools']])
  })
  it('counts only the checks that are named when some are', () => {
    const only = { ...watch, requiredChecks: ['test'] }
    assert.equal(mainStateOf(read([check('e2e', 'failure'), check('test', 'success')]), only, undefined, NOW).redSince, null)
    assert.notEqual(mainStateOf(read([check('e2e', 'success'), check('test', 'failure')]), only, undefined, NOW).redSince, null)
  })
  it('keeps the first time while it stays red, and through a newer commit whose checks are still running', () => {
    const first = mainStateOf(read([check('e2e', 'failure', 90)]), watch, undefined, NOW)
    const again = mainStateOf(read([check('e2e', 'failure', 5)], 'b'.repeat(40)), watch, first, NOW)
    assert.equal(again.redSince, iso(90))
    const running = mainStateOf(read([check('e2e', 'pending', null)], 'c'.repeat(40)), watch, first, NOW)
    assert.equal(running.redSince, iso(90))
    assert.equal(running.sha, 'c'.repeat(40))
  })
  it('ends when every check that counts is green, and begins again with a new time', () => {
    const red = mainStateOf(read([check('e2e', 'failure', 90)]), watch, undefined, NOW)
    const green = mainStateOf(read([check('e2e', 'success', 1)]), watch, red, NOW)
    assert.equal(green.redSince, null)
    assert.equal(mainStateOf(read([check('e2e', 'failure', 3)]), watch, green, NOW).redSince, iso(3))
  })
  it('is red since this refresh when the failing check names no finish time', () => {
    assert.equal(mainStateOf(read([check('e2e', 'failure', null)]), watch, undefined, NOW).redSince, NOW.toISOString())
  })
})

describe('refreshMainWatch', () => {
  let path: string
  beforeEach(() => {
    path = join(mkdtempSync(join(tmpdir(), 'scrum-main-watch-')), 'main-checks.json')
  })
  const portsOf = (answers: Record<string, MainRead | null>): Ports => ({ ...fakePorts(), mainChecks: { read: (repo) => answers[repo] ?? null, rerunFailed: () => false } })

  it('keeps what it found of each repository', () => {
    const config = withAlerts({ ...watch, repos: ['acme/app', 'acme/web'] })
    const problem = refreshMainWatch(config, portsOf({ 'acme/app': read([check('e2e', 'failure', 40)]), 'acme/web': read([check('test', 'success')]) }), path, NOW)
    assert.equal(problem, null)
    const record = readMainRecord(path)
    assert.equal(record?.repos['acme/app']?.redSince, iso(40))
    assert.equal(record?.repos['acme/web']?.redSince, null)
  })
  it('keeps the last state of a repository that cannot be read, and says so', () => {
    const config = withAlerts()
    refreshMainWatch(config, portsOf({ 'acme/app': read([check('e2e', 'failure', 40)]) }), path, NOW)
    const problem = refreshMainWatch(config, portsOf({}), path, NOW)
    assert.match(problem ?? '', /acme\/app/)
    assert.equal(readMainRecord(path)?.repos['acme/app']?.redSince, iso(40))
  })
  it('does nothing without the section, or with the alerts off', () => {
    assert.equal(refreshMainWatch({ ...baseConfig, alerts: parseAlerts({ enabled: true }) } as Config, portsOf({}), path, NOW), null)
    assert.equal(refreshMainWatch({ ...baseConfig, alerts: parseAlerts({ enabled: false, mainWatch: watch }) } as Config, portsOf({}), path, NOW), null)
    assert.equal(readMainRecord(path), null)
  })
})

describe('evaluateMainRed', () => {
  const record = (redMinutes: number | null): MainRecord => ({ at: NOW.toISOString(), repos: { 'acme/app': { sha: 'a'.repeat(40), redSince: redMinutes === null ? null : iso(redMinutes), failing: [{ name: 'e2e', failedStep: 'Install tools', url: 'https://example.test/e2e', runId: 900 }] } } })

  it('says nothing for a green main, before the lead time, or without a section', () => {
    assert.deepEqual(evaluateMainRed(record(null), withAlerts(), NOW), { findings: [], owner: [] })
    assert.deepEqual(evaluateMainRed(record(29), withAlerts(), NOW), { findings: [], owner: [] })
    assert.deepEqual(evaluateMainRed(record(500), baseConfig, NOW), { findings: [], owner: [] })
    assert.deepEqual(evaluateMainRed(null, withAlerts(), NOW), { findings: [], owner: [] })
  })
  it('tells the lead after the lead time, naming the job and its step, and not yet the owner', () => {
    const result = evaluateMainRed(record(31), withAlerts(), NOW)
    assert.equal(result.findings.length, 1)
    assert.equal(result.findings[0]?.rule, 'M-MAIN-RED')
    assert.equal(result.findings[0]?.severity, 'high')
    assert.match(result.findings[0]?.message ?? '', /acme\/app.*e2e \(step "Install tools"\)/)
    assert.deepEqual(result.owner, [])
  })
  it('tells the owner too after the owner time, in one line with the failing job', () => {
    const result = evaluateMainRed(record(120), withAlerts(), NOW)
    assert.equal(result.owner.length, 1)
    assert.match(result.owner[0]?.desktop?.body ?? '', /acme\/app.*2 h.*e2e/)
  })
  it('does not tell for a repository that is no longer watched', () => {
    assert.deepEqual(evaluateMainRed(record(500), withAlerts({ ...watch, repos: ['acme/web'] }), NOW), { findings: [], owner: [] })
  })
})

describe('the main checks through gh', () => {
  const sha = 'a'.repeat(40)
  const run = (calls: string[]) => (args: readonly string[]): string => {
    calls.push(args.join(' '))
    const line = args.join(' ')
    if (line === 'api repos/acme/app --jq .default_branch') return 'main\n'
    if (line.startsWith('api repos/acme/app/commits/main')) return `${sha}\n`
    if (line.includes('/check-runs')) {
      return [
        JSON.stringify({ id: 11, name: 'test', status: 'completed', conclusion: 'success', completed_at: '2026-12-11T10:00:00Z', html_url: 'https://example.test/11', details_url: 'https://example.test/acme/app/actions/runs/700/job/11' }),
        JSON.stringify({ id: 12, name: 'e2e', status: 'completed', conclusion: 'failure', completed_at: '2026-12-11T10:05:00Z', html_url: 'https://example.test/12', details_url: 'https://example.test/acme/app/actions/runs/700/job/12' }),
        JSON.stringify({ id: 13, name: 'lint', status: 'in_progress', conclusion: null, completed_at: null, html_url: 'https://example.test/13' }),
      ].join('\n')
    }
    if (line.includes('/actions/jobs/12')) return JSON.stringify({ steps: [{ name: 'Set up job', conclusion: 'success' }, { name: 'Install tools', conclusion: 'failure' }, { name: 'Run', conclusion: 'skipped' }] })
    if (line.startsWith('run rerun')) return ''
    throw new Error(`unexpected ${line}`)
  }

  it('reads the newest commit of the default branch and each check, with the failed step of a failed job only', () => {
    const calls: string[] = []
    const found = githubMainChecks(run(calls)).read('acme/app')
    assert.equal(found?.sha, sha)
    assert.deepEqual(found?.checks.map((one) => [one.name, one.result, one.runId, one.failedStep]), [['test', 'success', 700, null], ['e2e', 'failure', 700, 'Install tools'], ['lint', 'pending', null, null]])
    assert.equal(calls.filter((call) => call.includes('/actions/jobs/')).length, 1)
  })
  it('reads null when the code host does not answer', () => {
    assert.equal(githubMainChecks(() => { throw new Error('offline') }).read('acme/app'), null)
  })
  it('runs the failed jobs of a run again, and says false when it cannot', () => {
    const calls: string[] = []
    assert.equal(githubMainChecks(run(calls)).rerunFailed('acme/app', 700), true)
    assert.ok(calls.some((call) => call === 'run rerun 700 -R acme/app --failed'))
    assert.equal(githubMainChecks(() => { throw new Error('forbidden') }).rerunFailed('acme/app', 700), false)
  })
  it('takes the run of a job from the address of its details', () => {
    assert.equal(runIdOf('https://example.test/acme/app/actions/runs/700/job/12'), 700)
    assert.equal(runIdOf('https://example.test/acme/app/runs/12'), null)
    assert.equal(runIdOf(undefined), null)
  })
})
