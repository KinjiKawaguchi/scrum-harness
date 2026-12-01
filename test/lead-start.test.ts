import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { claudeCodeSessions } from '../src/adapters/claude-code/sessions.ts'
import { commandLineOf, hasAgencyEntry } from '../src/adapters/claude-code/process-args.ts'
import { claudeCodeLauncher } from '../src/adapters/claude-code/launch.ts'
import { codexLauncher } from '../src/adapters/codex/launch.ts'
import type { Config } from '../src/config.ts'
import { parseLaunch } from '../src/members/config.ts'
import { handoffLine, LEAD_OWNER_RULES, withLeadRules } from '../src/members/lead-brief.ts'
import { formatReport, memberReport, runningMcp } from '../src/members/list.ts'
import { planMember } from '../src/members/plan.ts'
import type { SessionDirectory } from '../src/ports/index.ts'
import type { SessionSignal } from '../src/team/types.ts'
import { config as base, NOW } from './helpers.ts'

const dir = mkdtempSync(join(tmpdir(), 'scrum-lead-start-'))
const brief = join(dir, 'brief.txt')
const handoff = join(dir, 'handoff.md')
writeFileSync(brief, 'You lead the team.\n')
const MCP = { org: 'acme', team: 'app' }
const configWith = (extra: { readonly mcp?: boolean; readonly handoff?: string } = {}): Config => ({
  ...base,
  techlead: 'TechLead',
  members: ['SWE1'],
  launch: parseLaunch({ tmuxSession: 'team', ...(extra.mcp === false ? {} : { mcp: MCP }), members: { TechLead: { dir, brief, ...(extra.handoff === undefined ? {} : { handoff: extra.handoff }) }, SWE1: { dir, brief } } }),
})
const launchers = { 'claude-code': claudeCodeLauncher, codex: codexLauncher }
const briefOf = (config: Config, name: string, resume?: { sessionId: string; note: string }): string => {
  const planned = planMember(config, name, '/state', '/usr/bin', launchers, resume === undefined ? {} : { resume })
  if ('problem' in planned) throw new Error(planned.problem)
  return planned.brief
}

describe('launch.members.<name>.handoff', () => {
  it('is a path, absolute or under ~/, and a value of another shape drops the section as the other settings do', () => {
    assert.equal(parseLaunch({ tmuxSession: 't', members: { Lead: { handoff: '/notes/handoff.md' } } })?.members.Lead?.handoff, '/notes/handoff.md')
    assert.equal(parseLaunch({ tmuxSession: 't', members: { Lead: { handoff: '~/notes/handoff.md' } } })?.members.Lead?.handoff, '~/notes/handoff.md')
    for (const bad of ['handoff.md', '', 5, ['/a']]) assert.equal(parseLaunch({ tmuxSession: 't', members: { Lead: { handoff: bad } } }), undefined, JSON.stringify(bad))
  })
})

describe('the first message of a started session and its handoff file', () => {
  it('sends the session to the handoff file first, before the brief, when the file is there', () => {
    writeFileSync(handoff, '# Handoff\n')
    const text = briefOf(configWith({ handoff }), 'TechLead')
    assert.ok(text.startsWith(`Your previous session left a handoff in ${handoff}. Read it first, before anything else, and go on from it.`))
    assert.ok(text.indexOf('You lead the team.') > text.indexOf('Read it first'))
  })

  it('says it in the note of a resume too, ahead of the note', () => {
    writeFileSync(handoff, '# Handoff\n')
    const text = briefOf(configWith({ handoff }), 'TechLead', { sessionId: 's1', note: 'You were restarted.' })
    assert.ok(text.startsWith('Your previous session left a handoff in '))
    assert.ok(text.includes('You were restarted.'))
    assert.ok(!text.includes('You lead the team.'))
  })

  it('says nothing of a file that is not there, or of a member without the setting', () => {
    assert.equal(handoffLine({ handoff: join(dir, 'no-such-file.md') }), '')
    assert.equal(handoffLine({}), '')
    assert.doesNotMatch(briefOf(configWith({ handoff: join(dir, 'no-such-file.md') }), 'TechLead'), /handoff/)
    writeFileSync(handoff, '# Handoff\n')
    assert.doesNotMatch(briefOf(configWith({ handoff }), 'SWE1'), /handoff/)
  })

  it('reads a directory as no file', () => {
    assert.equal(handoffLine({ handoff: dir }), '')
  })
})

describe('what the lead is told about asking the owner', () => {
  it('is added to the lead\'s first message when the node\'s MCP entry is on, after the brief', () => {
    const text = briefOf(configWith(), 'TechLead')
    assert.ok(text.includes(LEAD_OWNER_RULES))
    assert.ok(text.indexOf(LEAD_OWNER_RULES) > text.indexOf('You lead the team.'))
    assert.match(text, /ask_owner/)
    assert.match(text, /Chat only tells/)
  })

  it('is not added to a member, nor to a lead of a team without the MCP entry (it has no such tool)', () => {
    assert.doesNotMatch(briefOf(configWith(), 'SWE1'), /Asking the owner/)
    assert.doesNotMatch(briefOf(configWith({ mcp: false }), 'TechLead'), /Asking the owner/)
  })

  it('is the whole first message of a lead that has no brief', () => {
    assert.equal(withLeadRules(configWith(), 'TechLead', ''), LEAD_OWNER_RULES)
    assert.equal(withLeadRules(configWith(), 'SWE1', 'x'), 'x')
  })
})

describe('whether a session has the node\'s MCP entry', () => {
  const entry = `claude -n Lead --mcp-config {"mcpServers":{"agency":{"command":"/opt/agency","args":["mcp","--as","Lead"]}}} -n Lead`

  it('is told from the command line: --mcp-config with a server named agency', () => {
    assert.equal(hasAgencyEntry(entry), true)
    assert.equal(hasAgencyEntry('claude -n Lead --model sonnet'), false)
    assert.equal(hasAgencyEntry('claude --mcp-config {"mcpServers":{"other":{"command":"x"}}}'), false)
    assert.equal(hasAgencyEntry('claude -n Lead "the word agency in the brief"'), false)
    assert.equal(hasAgencyEntry('claude -n Lead brief-with "agency": 1'), false)
  })

  it('reads the command line of a live process, and none of one that is not there', () => {
    assert.match(commandLineOf(process.pid) ?? '', /node/)
    assert.equal(commandLineOf(2147483646), null)
    assert.equal(commandLineOf(-1), null)
  })

  it('is read for a session through its record\'s pid, and is null when the process is gone or the session unknown', () => {
    const sessions = mkdtempSync(join(tmpdir(), 'scrum-lead-sessions-'))
    writeFileSync(join(sessions, `${process.pid}.json`), JSON.stringify({ pid: process.pid, sessionId: 's-live', name: 'Lead', status: 'idle', updatedAt: NOW.getTime() }))
    writeFileSync(join(sessions, '2147483646.json'), JSON.stringify({ pid: 2147483646, sessionId: 's-gone', name: 'Gone', status: 'idle', updatedAt: NOW.getTime() }))
    const directory = claudeCodeSessions([sessions], [])
    assert.equal(directory.hasMcpEntry?.('s-live'), false)
    assert.equal(directory.hasMcpEntry?.('s-gone'), null)
    assert.equal(directory.hasMcpEntry?.('s-unknown'), null)
  })
})

describe('scrum member list and the node\'s MCP entry', () => {
  const live = (name: string): SessionSignal => ({ sessionId: `s-${name}`, name, state: 'idle', since: NOW.toISOString(), updatedAt: NOW.toISOString(), isAlive: true, nameSince: null })
  const config = configWith()
  const signals = [live('TechLead'), live('SWE1')]
  const report = memberReport(config, ['TechLead', 'SWE1'], signals)
  const sessions = (has: Record<string, boolean | null>): SessionDirectory => ({ find: () => ({ name: null, pid: null }), signals: () => signals, hasMcpEntry: (id) => has[id.slice(2)] ?? null })

  it('says for each running session whether it has the entry, and nothing for one whose command line cannot be read', () => {
    const mcp = runningMcp(report, signals, sessions({ TechLead: false, SWE1: true }), true)
    const text = formatReport(report, [], new Map(), new Map(), [], mcp)
    assert.match(text, /^TechLead\s+lead\s+running \(idle\) \[no agency mcp\]$/m)
    assert.match(text, /^SWE1\s+member\s+running \(idle\) \[agency mcp\]$/m)
    assert.doesNotMatch(formatReport(report, [], new Map(), new Map(), [], runningMcp(report, signals, sessions({ TechLead: null }), true)), /agency mcp/)
  })

  it('asks nobody when the team has no MCP entry configured, and only for the sessions that are live', () => {
    assert.equal(runningMcp(report, signals, sessions({ TechLead: false }), false).size, 0)
    const stopped = memberReport(config, ['SWE1'], [live('SWE1')])
    assert.deepEqual([...runningMcp(stopped, [live('SWE1')], sessions({ TechLead: false, SWE1: true }), true)], [['SWE1', true]])
  })

  it('asks nobody of an adapter that cannot tell', () => {
    assert.equal(runningMcp(report, signals, { find: () => ({ name: null, pid: null }), signals: () => signals }, true).size, 0)
  })
})
