import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { saveSnapshot } from '../src/board/snapshot.ts'
import { parseConfig, type Config } from '../src/config.ts'
import { lintAll, loadContext } from '../src/findings/lint.ts'
import { tellLeadOfFindings } from '../src/otherteams/tell.ts'
import type { AgentMessageOutcome, AgentMessageSend } from '../src/ports/index.ts'
import type { SessionSignal } from '../src/team/types.ts'
import { paths, readJson, writeJson } from '../src/store.ts'
import { fakePorts } from './fake-ports.ts'
import { config as base, NOW, snapshot } from './helpers.ts'
import { world as talkWorld } from './talk-fixture.ts'

const KEYS = { agency: '/opt/agency/bin/agency', dir: '/keys' }
const ABOVE = { team: 'core', name: 'CoreLead' }
const configOf = (extra: object = { upperLead: ABOVE, otherTeams: { tell: true } }): Config =>
  parseConfig({
    ...base,
    techlead: 'Lead',
    members: ['Alice'],
    orgUnit: 'app',
    runtime: { talk: { enabled: true, rootKey: talkWorld().root.publicKey, owner: 'alice', org: 'acme', team: 'app' } },
    ...extra,
    launch: { tmuxSession: 'team', members: { Lead: { dir: '/x' }, Alice: { dir: '/x' } }, ticket: { worktrees: '/w', repos: { 'example-org/app': '/r' }, agent: 'AppWorker', maxSessions: 4, machines: { box: { hostname: 'box-1', keys: KEYS } } } },
  }) as Config


const busy: SessionSignal = { sessionId: 'sess-Alice', name: 'Alice', state: 'busy', since: NOW.toISOString(), updatedAt: NOW.toISOString(), isAlive: true, nameSince: null }
const idle = (minutes: number): SessionSignal => ({ sessionId: 'sess-Alice', name: 'Alice', state: 'idle', since: new Date(NOW.getTime() - minutes * 60_000).toISOString(), updatedAt: NOW.toISOString(), isAlive: true, nameSince: null })

/** A team folder beside another team's, with a fresh board copy; the signals and the answers of the node are the test's. */
function world(signals: readonly SessionSignal[] = [idle(600)], answers: readonly AgentMessageOutcome[] = []) {
  const root = mkdtempSync(join(tmpdir(), 'scrum-other-told-'))
  const dir = join(root, 'app')
  mkdirSync(dir, { recursive: true })
  const p = paths(dir)
  saveSnapshot(p, { ...snapshot([]), fetchedAt: NOW.toISOString() })
  const sent: AgentMessageSend[] = []
  const state = { signals }
  const ports = fakePorts({
    agentMessages: { send: (message) => (sent.push(message), answers[sent.length - 1] ?? { kind: 'taken', id: 'm1', state: 'delivered' }) },
    sessions: { find: () => ({ name: null, pid: null }), signals: () => state.signals },
  })
  return { root, p, sent, ports, state }
}
const tell = (w: ReturnType<typeof world>, config: Config = configOf(), now: Date = NOW) => tellLeadOfFindings(w.p, config, w.ports, now, 'box-1')

describe('the lead above is told of the team\'s own new findings', () => {
  it('sends one message, as the team Worker, in a fixed short form, and tells the same finding once', () => {
    const w = world()
    assert.match(tell(w) ?? '', /^CoreLead of core is told of 2 new findings of team app$/)
    assert.equal(w.sent.length, 1)
    const [sent] = w.sent
    assert.deepEqual([sent?.toTeam, sent?.to], ['core', 'CoreLead'])
    assert.match(sent?.text ?? '', /^Team app \(on box-1\) has 2 new findings of high or medium severity:\n- \[app\] T-IDLE Alice: Alice has been idle for 600 minutes/)
    assert.equal(tell(w), null)
    assert.equal(w.sent.length, 1, 'a second refresh tells nothing twice')
  })

  it('keeps the record on its own side, so a restart tells nothing twice, and tells a finding again that went and came back', () => {
    const w = world()
    tell(w)
    assert.equal(readJson<{ keys: string[] } | null>(w.p.otherTold, null)?.keys.length, 2)
    w.state.signals = [busy]
    tell(w)
    assert.equal(readJson<{ keys: string[] } | null>(w.p.otherTold, null)?.keys.length, 1, 'the finding that is gone is forgotten')
    w.state.signals = [idle(700)]
    tell(w)
    assert.equal(w.sent.length, 2)
    assert.match(w.sent[1]?.text ?? '', /has 1 new finding of/)
  })

  it('names at most five findings, each as one line of bounded length', () => {
    const w = world()
    const many = Array.from({ length: 8 }, (_, index) => ({ ...idle(600), name: `Alice${index}`, sessionId: `s${index}` }))
    const config = configOf({ upperLead: ABOVE, otherTeams: { tell: true }, members: many.map((one) => one.name) })
    w.state.signals = many
    tell(w, config)
    const lines = (w.sent[0]?.text ?? '').split('\n')
    assert.equal(lines.filter((line) => line.startsWith('- [app]')).length <= 5, true)
    assert.equal(lines.every((line) => line.length <= 200), true)
  })

  it('does not send when the team is not set to tell, or has no lead above', () => {
    const w = world()
    assert.equal(tell(w, configOf({ upperLead: ABOVE })), null)
    assert.equal(tell(w, configOf({ otherTeams: { tell: true } })), null)
    assert.equal(w.sent.length, 0)
  })

  it('does not record a message the node did not take, tries it again, and says in its own lint, high, that it cannot tell', () => {
    const w = world([idle(600)], [{ kind: 'refused', reason: 'not served' }, { kind: 'refused', reason: 'not served' }])
    assert.match(tell(w) ?? '', /could not be told of 2 new findings of team app \(tried again at the next refresh\): the node refused it: not served/)
    assert.equal(tell(w), null, 'the same reason is told once')
    assert.equal(w.sent.length, 2, 'it was tried again at the next refresh')
    assert.match(tell(w) ?? '', /is told of 2 new findings/)
    assert.equal(readJson<{ keys: string[]; problem?: string } | null>(w.p.otherTold, null)?.problem, undefined, 'the second try was taken, and the reason is gone')
    const failing = world([idle(600)], [{ kind: 'unreachable', reason: 'timeout' }, { kind: 'unreachable', reason: 'timeout' }])
    tell(failing)
    const found = lintAll(loadContext(failing.p, configOf(), NOW, failing.ports.sessions)).active.find((one) => one.rule === 'M-LEAD-NOT-TOLD')
    assert.equal(found?.severity, 'high')
    assert.match(found?.message ?? '', /cannot be told to the lead above: the node could not be reached: timeout/)
  })

  it('says in its own lint that it cannot tell when it is set to and no lead above is named', () => {
    const w = world()
    const found = lintAll(loadContext(w.p, configOf({ otherTeams: { tell: true } }), NOW, w.ports.sessions)).active.find((one) => one.rule === 'M-LEAD-NOT-TOLD')
    assert.match(found?.message ?? '', /names no lead above/)
  })

  it('names the teams beside it that could not tell the lead, in the message it sends', () => {
    const w = world()
    mkdirSync(join(w.root, 'epic-9', 'cache'), { recursive: true })
    writeFileSync(join(w.root, 'epic-9', 'config.json'), '{}')
    writeJson(paths(join(w.root, 'epic-9')).otherTold, { keys: [], problem: 'the node refused it' })
    tell(w)
    assert.match(w.sent[0]?.text ?? '', /\nTeams that could not tell you their findings: epic-9\.$/)
  })
})
