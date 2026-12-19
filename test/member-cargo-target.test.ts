import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { claudeCodeLauncher } from '../src/adapters/claude-code/launch.ts'
import { codexLauncher } from '../src/adapters/codex/launch.ts'
import type { Config } from '../src/config.ts'
import { memberCommand } from '../src/members/command.ts'
import { parseLaunch, specProblems } from '../src/members/config.ts'
import { planMember } from '../src/members/plan.ts'
import type { LaunchPlan } from '../src/ports/index.ts'
import { fakePorts } from './fake-ports.ts'
import { config as base } from './helpers.ts'

const dir = mkdtempSync(join(tmpdir(), 'scrum-cargo-'))
const brief = join(dir, 'brief.txt')
writeFileSync(brief, 'You are on the team.\n')
const configWith = (entry: Record<string, unknown> = {}, defaults: Record<string, unknown> = {}): Config => ({
  ...base,
  techlead: 'TechLead',
  members: ['SWE1', 'SWE2'],
  launch: parseLaunch({ tmuxSession: 'team', defaults, members: { SWE1: { dir, brief, ...entry }, SWE2: { dir, brief } } }),
})
const ports = fakePorts({ launchers: { 'claude-code': claudeCodeLauncher, codex: codexLauncher } })
const envOf = (config: Config, name = 'SWE1') => {
  const planned = planMember(config, name, '/srv/app-state', '/usr/bin', ports.launchers)
  if ('problem' in planned) throw new Error(planned.problem)
  return planned.plan.env
}

describe('the target directory of a member\'s Rust builds', () => {
  it('is one directory of the member under the state directory, with incremental builds off, and a different one for each member', () => {
    const one = envOf(configWith())
    assert.equal(one.CARGO_TARGET_DIR, '/srv/app-state/cargo-target/SWE1')
    assert.equal(one.CARGO_INCREMENTAL, '0')
    assert.equal(envOf(configWith(), 'SWE2').CARGO_TARGET_DIR, '/srv/app-state/cargo-target/SWE2')
  })

  it('is the directory the member\'s own entry or the defaults name, and the entry wins', () => {
    assert.equal(envOf(configWith({ cargoTarget: '/build/swe1' })).CARGO_TARGET_DIR, '/build/swe1')
    assert.equal(envOf(configWith({}, { cargoTarget: '/build/shared' }), 'SWE2').CARGO_TARGET_DIR, '/build/shared')
    assert.equal(envOf(configWith({ cargoTarget: '/build/swe1' }, { cargoTarget: '/build/shared' })).CARGO_TARGET_DIR, '/build/swe1')
    assert.equal(envOf(configWith({ cargoTarget: '/build/swe1' })).CARGO_INCREMENTAL, '0')
  })

  it('is left to cargo, with neither variable set, when the settings say false', () => {
    const env = envOf(configWith({ cargoTarget: false }))
    assert.deepEqual(['CARGO_TARGET_DIR' in env, 'CARGO_INCREMENTAL' in env], [false, false])
    assert.equal('CARGO_TARGET_DIR' in envOf(configWith({}, { cargoTarget: false }), 'SWE2'), false)
    assert.equal(envOf(configWith({ cargoTarget: false }), 'SWE2').CARGO_INCREMENTAL, '0', 'a member whose own entry does not say false is not changed by another\'s')
  })

  it('is not set for a member that runs as another user, whose build is in its own account', () => {
    const env = envOf(configWith({ user: 'team-app' }))
    assert.deepEqual(['CARGO_TARGET_DIR' in env, 'CARGO_INCREMENTAL' in env], [false, false])
  })

  it('is not set for a ticket session, which builds in its own worktree', () => {
    const planned = planMember(configWith(), 'SWE1', '/srv/app-state', '/usr/bin', ports.launchers, { ticket: { dir, message: 'the ticket', agent: 'worker', member: 'SWE1' } })
    if ('problem' in planned) throw new Error(planned.problem)
    assert.deepEqual(['CARGO_TARGET_DIR' in planned.plan.env, 'CARGO_INCREMENTAL' in planned.plan.env], [false, false])
  })

  it('is a path or false, and any other value is named', () => {
    assert.deepEqual(specProblems({ cargoTarget: 'relative/dir' }, 'launch.members.SWE1'), ['launch.members.SWE1.cargoTarget must be false, or an absolute path, or one that starts with ~/ (it is "relative/dir")'])
    assert.equal(specProblems({ cargoTarget: true }, 'x').length, 1)
    assert.deepEqual([specProblems({ cargoTarget: false }, 'x'), specProblems({ cargoTarget: '~/build' }, 'x')], [[], []])
  })

  it('reaches the session a start makes, and the help tells to reuse it', () => {
    const started: LaunchPlan[] = []
    const withHost = fakePorts({ launchers: { 'claude-code': claudeCodeLauncher, codex: codexLauncher }, members: { windows: () => [], start: (_session: string, plan: LaunchPlan) => void started.push(plan), stop: () => undefined, screen: () => null, say: () => undefined, press: () => undefined } })
    memberCommand(configWith(), withHost, ['start', 'SWE1'], {})
    assert.equal(started[0]?.env.CARGO_TARGET_DIR?.endsWith('/cargo-target/SWE1'), true)
    assert.match(memberCommand(configWith(), withHost, [], {}), /one target directory of its own for all its branches, without incremental data.*reuse that directory for every branch, and build only the crates a change touches.*touch the changed file before the run and check that a Compiling line names the crate.*no limit and is not cleaned/)
  })
})
