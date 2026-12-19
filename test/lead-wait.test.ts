import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseConfig, type Config } from '../src/config.ts'
import { lintLeadAbove, tellUpperLead, upperLeadText, leadWaitOf } from '../src/team/lead-wait.ts'
import type { MemberState } from '../src/team/types.ts'
import type { AgentMessageOutcome, AgentMessageSend } from '../src/ports/index.ts'
import { readJson } from '../src/store.ts'
import { fakePorts } from './fake-ports.ts'
import { config as base, NOW } from './helpers.ts'
import { world as talkWorld } from './talk-fixture.ts'

const KEYS = { agency: '/opt/agency/bin/agency', dir: '/keys' }
const ABOVE = { team: 'core', name: 'CoreLead' }
const configOf = (extra: object = { upperLead: ABOVE }): Config =>
  parseConfig({
    ...base,
    techlead: 'Lead',
    members: ['Alice'],
    orgUnit: 'app',
    runtime: { talk: { enabled: true, rootKey: talkWorld().root.publicKey, owner: 'alice', org: 'acme', team: 'app' } },
    ...extra,
    launch: { tmuxSession: 'team', members: { Lead: { dir: '/x' }, Alice: { dir: '/x' } }, ticket: { worktrees: '/w', repos: { 'example-org/app': '/r' }, agent: 'AppWorker', maxSessions: 4, machines: { box: { hostname: 'box-1', keys: KEYS } } } },
  }) as Config

const minutesAgo = (minutes: number): string => new Date(NOW.getTime() - minutes * 60_000).toISOString()
const lead = (state: MemberState['state'], minutes: number, prompt?: string): MemberState => ({ name: 'Lead', state, since: minutesAgo(minutes), ...(prompt === undefined ? {} : { prompt }) })

function world(answers: readonly AgentMessageOutcome[] = []) {
  const path = join(mkdtempSync(join(tmpdir(), 'scrum-lead-wait-')), 'lead-wait.json')
  const sent: AgentMessageSend[] = []
  const ports = fakePorts({ agentMessages: { send: (message) => (sent.push(message), answers[sent.length - 1] ?? { kind: 'taken', id: 'm1', state: 'delivered' }) } })
  return { path, sent, ports }
}

describe('the lead above is told when the team lead waits at a prompt', () => {
  const waitingMinutes = configOf().waitingMinutes

  it('reads the wait only of the lead, only at a permission prompt, and only after waitingMinutes', () => {
    const config = configOf()
    assert.equal(leadWaitOf([lead('waiting', waitingMinutes - 1)], config, NOW), null)
    assert.equal(leadWaitOf([lead('busy', 60)], config, NOW), null)
    assert.equal(leadWaitOf([{ name: 'Alice', state: 'waiting', since: minutesAgo(60) }], config, NOW), null)
    assert.equal(leadWaitOf([{ name: 'Lead', state: 'waiting', since: null }], config, NOW), null)
    assert.equal(leadWaitOf([lead('waiting', waitingMinutes)], config, NOW)?.minutes, waitingMinutes)
  })

  it('sends one message as the team Worker to the lead above, with who waits, how long, and what the prompt asks', () => {
    const w = world()
    const members = [lead('waiting', 12, 'Claude needs your permission to use Bash')]
    const line = tellUpperLead(configOf(), w.ports, w.path, members, NOW, 'box-1')
    assert.match(line ?? '', /^Lead has been stopped at a permission prompt for 12 minutes: CoreLead of core is told by agent message$/)
    assert.equal(w.sent.length, 1)
    const [sent] = w.sent
    assert.deepEqual([sent?.toTeam, sent?.to], ['core', 'CoreLead'])
    assert.match(sent?.text ?? '', /^Lead, the lead of team app, has been stopped at a permission prompt for 12 minutes, and no one of the team can answer it\. It asks: Claude needs your permission to use Bash /)
    assert.deepEqual(readJson(w.path, null), { since: members[0]?.since, isTold: true })
  })

  it('does not send again while the same wait goes on, and sends again for the next wait', () => {
    const w = world()
    const config = configOf()
    const first = [lead('waiting', 12)]
    tellUpperLead(config, w.ports, w.path, first, NOW, 'box-1')
    assert.equal(tellUpperLead(config, w.ports, w.path, [lead('waiting', 12)], NOW, 'box-1'), null)
    assert.equal(w.sent.length, 1)
    assert.equal(tellUpperLead(config, w.ports, w.path, [lead('busy', 1)], NOW, 'box-1'), null)
    assert.equal(readJson(w.path, 'gone'), null)
    tellUpperLead(config, w.ports, w.path, [lead('waiting', 7)], NOW, 'box-1')
    assert.equal(w.sent.length, 2)
  })

  it('sends nothing before waitingMinutes, and nothing for a member that is not the lead', () => {
    const w = world()
    tellUpperLead(configOf(), w.ports, w.path, [lead('waiting', waitingMinutes - 1), { name: 'Alice', state: 'waiting', since: minutesAgo(60) }], NOW, 'box-1')
    assert.equal(w.sent.length, 0)
  })

  it('sends nothing when no lead above is named, and the lint says so for the wait', () => {
    const w = world()
    const config = configOf({})
    assert.equal(config.upperLead, undefined)
    assert.equal(tellUpperLead(config, w.ports, w.path, [lead('waiting', 12)], NOW, 'box-1'), null)
    assert.equal(w.sent.length, 0)
    const findings = lintLeadAbove([lead('waiting', 12, 'Claude needs your permission to use Bash')], config, NOW)
    assert.deepEqual(findings.map((one) => `${one.rule} ${one.severity} ${one.subject}`), ['T-WAITING-NO-LEAD-ABOVE low Lead'])
    assert.match(findings[0]?.message ?? '', /for 12 minutes: Claude needs your permission to use Bash, and the configuration names no lead above to tell$/)
    assert.deepEqual(lintLeadAbove([lead('waiting', 12)], configOf(), NOW), [])
    assert.deepEqual(lintLeadAbove([lead('waiting', waitingMinutes - 1)], config, NOW), [])
    assert.deepEqual(lintLeadAbove([lead('busy', 30)], config, NOW), [])
  })

  it('tries again at the next refresh when the node did not take it, and tells a new reason once', () => {
    const w = world([{ kind: 'unreachable', reason: 'no node' }, { kind: 'unreachable', reason: 'no node' }, { kind: 'refused', reason: 'no such agent' }, { kind: 'taken', id: 'm2', state: 'queued' }])
    const config = configOf()
    const members = [lead('waiting', 12)]
    assert.match(tellUpperLead(config, w.ports, w.path, members, NOW, 'box-1') ?? '', /could not be told by agent message \(tried again at the next refresh\): the node could not be reached: no node$/)
    assert.equal(tellUpperLead(config, w.ports, w.path, members, NOW, 'box-1'), null, 'the same reason is not told twice')
    assert.match(tellUpperLead(config, w.ports, w.path, members, NOW, 'box-1') ?? '', /the node refused it: no such agent$/)
    assert.match(tellUpperLead(config, w.ports, w.path, members, NOW, 'box-1') ?? '', /is told by agent message$/)
    assert.equal(w.sent.length, 4)
    assert.equal(tellUpperLead(config, w.ports, w.path, members, NOW, 'box-1'), null)
    assert.equal(w.sent.length, 4)
  })

  it('says why when the Worker key of this machine is not known, and sends nothing', () => {
    const w = world()
    const line = tellUpperLead(configOf(), w.ports, w.path, [lead('waiting', 12)], NOW, 'other-machine')
    assert.match(line ?? '', /could not be told by agent message/)
    assert.equal(w.sent.length, 0)
  })

  it('names no arguments: the text holds the first line only, and a prompt with none says nothing of one', () => {
    const config = configOf()
    const withPrompt = leadWaitOf([lead('waiting', 12, 'Claude needs your permission to use Bash')], config, NOW)
    const without = leadWaitOf([lead('waiting', 12)], config, NOW)
    assert.match(upperLeadText(config, withPrompt as NonNullable<typeof withPrompt>), /It asks: Claude needs your permission to use Bash /)
    assert.doesNotMatch(upperLeadText(config, without as NonNullable<typeof without>), /It asks/)
  })

  it('refuses a configuration whose lead above is not a team and a name', () => {
    assert.equal(configOf({ upperLead: { team: 'core' } }), null)
    assert.equal(configOf({ upperLead: { team: 'core', name: 'bad name!' } }), null)
    assert.equal(configOf({ upperLead: 'CoreLead' }), null)
    assert.deepEqual(configOf().upperLead, ABOVE)
  })
})
