import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ScheduledJob, Scheduler, ScheduleSetup } from '../src/ports/index.ts'
import { scheduleOfTeam } from '../src/schedule/team.ts'
import { config as base } from './helpers.ts'

/** A PATH with no gh in it, whatever the machine that runs the test has in /usr/bin. */
const machine = { home: '/home/alice', scrumDir: '/opt/scrum', defaultStateDir: '/home/alice/.claude/scrum', nodePath: process.execPath, shellPath: '/nonexistent' }
const withoutGh = mkdtempSync(join(tmpdir(), 'scrum-schedule-team-nogh-'))
const withGh = mkdtempSync(join(tmpdir(), 'scrum-schedule-team-gh-'))
writeFileSync(join(withGh, 'gh'), '#!/bin/sh\n', { mode: 0o755 })

function fakeScheduler() {
  const done: string[] = []
  const scheduler: Scheduler = {
    kind: 'systemd',
    files: () => [],
    install: (job: ScheduledJob, setup: ScheduleSetup) => (done.push(`install ${job.name} ${setup.instance} ${setup.stateDir}`), 'installed'),
    uninstall: (job: ScheduledJob, setup: ScheduleSetup) => (done.push(`uninstall ${job.name} ${setup.instance}`), 'removed'),
    status: () => '',
  }
  return { scheduler, done }
}

const teamFolder = (extra: object = {}): string => {
  const dir = join(mkdtempSync(join(tmpdir(), 'scrum-schedule-team-')), 'epic-808')
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'config.json'), JSON.stringify({ ...base, techlead: 'Lead', members: [], ...extra }))
  return dir
}
const withTicket = { launch: { tmuxSession: 'team', defaults: {}, members: {}, ticket: { worktrees: '/w', repos: { app: '/a' }, agent: 'Epic808Worker' } } }

describe('the schedule of a team', () => {
  it('installs the alerts and the refresh of a team that starts tickets, named for the team and reading its state directory', () => {
    const { scheduler, done } = fakeScheduler()
    const dir = teamFolder(withTicket)
    assert.equal(scheduleOfTeam(scheduler, { ...machine, shellPath: withGh })('install', dir, 'epic-808'), null)
    assert.deepEqual(done, [`install alerts epic-808 ${dir}`, `install refresh epic-808 ${dir}`])
  })

  it('installs only the alerts for a team that starts no ticket', () => {
    const { scheduler, done } = fakeScheduler()
    scheduleOfTeam(scheduler, { ...machine, shellPath: withGh })('install', teamFolder(), 'epic-808')
    assert.deepEqual(done.map((line) => line.split(' ')[1]), ['alerts'])
  })

  it('takes both jobs away, whatever the configuration says', () => {
    const { scheduler, done } = fakeScheduler()
    assert.equal(scheduleOfTeam(scheduler, machine)('uninstall', '/nowhere/epic-808', 'epic-808'), null)
    assert.deepEqual(done, ['uninstall alerts epic-808', 'uninstall refresh epic-808'])
  })

  it('says why it could not: no scheduler on the platform, no gh, a configuration that cannot be read', () => {
    const { scheduler } = fakeScheduler()
    assert.match(scheduleOfTeam(null, { ...machine, shellPath: withGh })('install', teamFolder(), 'epic-808') ?? '', /no scheduler for this platform/)
    assert.match(scheduleOfTeam(scheduler, { ...machine, shellPath: withoutGh })('install', teamFolder(), 'epic-808') ?? '', /gh was not found in PATH/)
    assert.match(scheduleOfTeam(scheduler, machine)('install', '/nowhere/epic-808', 'epic-808') ?? '', /configuration in \/nowhere\/epic-808 cannot be read/)
  })
})
