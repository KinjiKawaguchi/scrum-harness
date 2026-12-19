import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseConfig, type Config } from '../src/config.ts'
import { lintAll, loadContext } from '../src/findings/lint.ts'
import { lintTalkWithoutMcp } from '../src/members/mcp-check.ts'
import { paths } from '../src/store.ts'
import { fakePorts } from './fake-ports.ts'
import { config as base } from './helpers.ts'

const dir = mkdtempSync(join(tmpdir(), 'scrum-mcp-work-'))
const TALK = { enabled: true, rootKey: 'MBzqIhkprBs9HhsvFhm3aZdZyyjKYC93RmQ/40onuqc=', owner: 'owner', org: 'acme', team: 'app' }
const members = { Alice: { dir }, Bob: { dir } }
const configOf = (options: { readonly talk?: unknown; readonly members?: Record<string, unknown>; readonly mcp?: unknown }): Config =>
  parseConfig({
    ...base,
    members: ['Alice', 'Bob'],
    ...(options.talk === undefined ? {} : { runtime: { talk: options.talk } }),
    launch: { tmuxSession: 'team', members: options.members ?? members, ...(options.mcp === undefined ? {} : { mcp: options.mcp }) },
  }) as Config

describe('the finding for a team that has the owner\'s messages and members but no MCP entry', () => {
  it('is one medium finding for the team, with the entry that fixes it', () => {
    const found = lintTalkWithoutMcp(configOf({ talk: TALK }))
    assert.deepEqual(found.map((one) => [one.rule, one.severity, one.subject]), [['M-MCP-MISSING', 'medium', 'app']])
    assert.match(found[0]?.message ?? '', /^The team app has the owner's messages on and runs 2 members from `launch\.members`, but `launch\.mcp` is not set/)
    assert.match(found[0]?.fix ?? '', /"mcp": \{ "org": "acme", "team": "app", "command": "<path of the agency program>" \}/)
    assert.match(lintTalkWithoutMcp(configOf({ talk: TALK, members: { Alice: { dir } } }))[0]?.message ?? '', /runs a member from/)
  })

  it('is not raised when the entry is set, the messages are off, or there are no members to start', () => {
    assert.deepEqual(lintTalkWithoutMcp(configOf({ talk: TALK, mcp: { org: 'acme', team: 'app', command: '/opt/agency' } })), [])
    assert.deepEqual(lintTalkWithoutMcp(configOf({})), [])
    assert.deepEqual(lintTalkWithoutMcp(configOf({ talk: { ...TALK, enabled: false } })), [])
    assert.deepEqual(lintTalkWithoutMcp(configOf({ talk: TALK, members: {} })), [])
  })

  it('reaches the lead through lint', () => {
    const result = lintAll(loadContext(paths(mkdtempSync(join(tmpdir(), 'scrum-mcp-state-'))), configOf({ talk: TALK }), new Date(), fakePorts().sessions, null))
    assert.ok(result.active.some((one) => one.rule === 'M-MCP-MISSING' && one.subject === 'app'))
  })
})
