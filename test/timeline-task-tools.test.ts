import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { claudeCodeLauncher } from '../src/adapters/claude-code/launch.ts'
import { codexLauncher } from '../src/adapters/codex/launch.ts'
import { DEFAULT_ALERTS } from '../src/alerts/config.ts'
import type { Config } from '../src/config.ts'
import { parseLaunch } from '../src/members/config.ts'
import { planMember, type PlanOptions } from '../src/members/plan.ts'
import { config as base } from './helpers.ts'

const dir = mkdtempSync(join(tmpdir(), 'scrum-timeline-tools-'))
const LAUNCHERS = { 'claude-code': claudeCodeLauncher, codex: codexLauncher }
const configWith = (mcp?: Readonly<Record<string, unknown>>): Config => ({
  ...base,
  techlead: 'TechLead',
  members: ['SWE1', 'SWE2'],
  alerts: { ...DEFAULT_ALERTS, enabled: true, liaison: 'Liaison' },
  launch: parseLaunch({ tmuxSession: 'team', ...(mcp === undefined ? {} : { mcp }), members: { TechLead: { dir }, Liaison: { dir }, SWE1: { dir }, SWE2: { dir, product: 'codex' } } }),
})
const TEAM = { org: 'acme', team: 'app' }
const askedFor = (config: Config, name: string, options: PlanOptions = {}): string | undefined => {
  const planned = planMember(config, name, '/state', '/usr/bin', LAUNCHERS, options)
  if ('problem' in planned) throw new Error(planned.problem)
  return planned.plan.env.CLAUDE_CODE_ENABLE_TODO_TOOLS
}

describe('the task list a timeline is read from', () => {
  it('asks Claude Code for the tools of the task list when the team sends timelines, also for a session that goes on', () => {
    const config = configWith({ ...TEAM, timeline: true })
    assert.equal(askedFor(config, 'SWE1'), '1')
    assert.equal(askedFor(config, 'TechLead'), '1')
    assert.equal(askedFor(config, 'SWE1', { resume: { sessionId: 's-1', note: 'go on' } }), '1')
  })

  it('leaves the session as it is when the team sends none', () => {
    assert.equal(askedFor(configWith(), 'SWE1'), undefined)
    assert.equal(askedFor(configWith(TEAM), 'SWE1'), undefined)
    assert.equal(askedFor(configWith({ ...TEAM, timeline: false }), 'SWE1'), undefined)
  })

  it('sets nothing for a product that has no such setting, nor for a liaison or a ticket session, whose timeline is not sent', () => {
    const config = configWith({ ...TEAM, timeline: true })
    assert.equal(askedFor(config, 'Liaison'), undefined)
    assert.equal(askedFor(config, 'SWE2'), undefined)
    assert.equal(askedFor(config, 'app-42', { ticket: { dir, message: 'the ticket', agent: 'worker' } }), undefined)
  })
})
