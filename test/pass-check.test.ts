import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { parseConfig, type Config } from '../src/config.ts'
import { checkPass, closingIssues } from '../src/readergate/check.ts'
import { passCheckCommand } from '../src/readergate/pass-command.ts'
import type { PassCheckSource, PullComment, PullCommit, PullEvent, PullFacts } from '../src/ports/pass-check.ts'
import { fakePorts } from './fake-ports.ts'
import { config as base } from './helpers.ts'

const HEAD = 'a4a0f17116b55718bf5f784171cd35f027f0e918'
const OLD = 'c4a0f17116b55718bf5f784171cd35f027f0e918'
const MERGE = 'd4a0f17116b55718bf5f784171cd35f027f0e918'
const ON_MAIN = 'e4a0f17116b55718bf5f784171cd35f027f0e918'
const OFF_MAIN = 'f4a0f17116b55718bf5f784171cd35f027f0e918'
const gated: Config = parseConfig({ ...base, readerGate: { repos: ['example-org/app'], readers: ['ReviewerTwo'] } }) as Config
const target = { repo: 'example-org/app', number: 7 }

type World = { pull: PullFacts | null; commits: readonly PullCommit[] | null; events: readonly PullEvent[] | null; comments: readonly PullComment[] | null; issues: Record<number, string | null>; onMain: Record<string, boolean | null> }
const GO: PullComment = { author: 'lead', at: '2026-12-21T10:00:00Z', body: `Checked ${HEAD.slice(0, 8)}: go` }
const LABEL: PullEvent = { kind: 'label', at: '2026-12-21T10:05:00Z', actor: 'lead' }
const world = (over: Partial<World> = {}): World => ({
  pull: { state: 'open', isDraft: false, isSameRepo: true, headSha: HEAD, baseRef: 'main', labels: ['merge-ready'], body: 'Closes #5' },
  commits: [{ sha: HEAD, parents: [OLD] }],
  events: [LABEL],
  comments: [GO],
  issues: { 5: 'Plain issue.' },
  onMain: { [ON_MAIN]: true, [OFF_MAIN]: false },
  ...over,
})
const source = (w: World): PassCheckSource => ({
  pull: () => w.pull,
  commits: () => w.commits,
  events: () => w.events,
  comments: () => w.comments,
  isOnBranch: (_repo, _branch, sha) => w.onMain[sha] ?? null,
  issueBody: (_repo, issue) => w.issues[issue] ?? null,
})
const check = (w: World, label?: string) => checkPass(gated, source(w), target, label)
const asksReader = world({ issues: { 5: 'The reader ReviewerTwo gives a PASS before the merge.' } })
const verdict = (v: string, sha: string, at: string, who = 'ReviewerTwo'): PullComment => ({ author: 'bot', at, body: `${v} (${who}) at ${sha}\n\nreasons` })

describe('scrum pass check', () => {
  it('is ready for an open pull request with the label and a go that names its head', () => {
    const result = check(world())
    assert.equal(result.code, 0)
    assert.match(result.line, /^ready: example-org\/app#7 at a4a0f171 carries merge-ready/)
  })

  it('is not ready for a draft, a fork, a closed or merged pull request, or one without the label', () => {
    const pull = world().pull as PullFacts
    for (const [change, text] of [[{ isDraft: true }, /a draft/], [{ isSameRepo: false }, /from a fork/], [{ state: 'closed' }, /is closed/], [{ state: 'merged' }, /is merged/], [{ labels: ['other'] }, /does not carry merge-ready/]] as const) {
      const result = check(world({ pull: { ...pull, ...change } }))
      assert.equal(result.code, 1, JSON.stringify(change))
      assert.match(result.line, text)
    }
    assert.match(check(world(), 'other').line, /does not carry other/)
  })

  it('is not ready while it carries the hold label, whatever else stands', () => {
    const pull = world().pull as PullFacts
    const held = check(world({ pull: { ...pull, labels: ['merge-ready', 'hold'] } }))
    assert.equal(held.code, 1)
    assert.match(held.line, /example-org\/app#7 is held by the label hold/)
    assert.equal(held.goOrder, undefined)
    assert.equal(check(world({ pull: { ...pull, labels: ['merge-ready', 'on-hold'] } })).code, 0)
  })

  it('takes a label in any case for the same label: a pull request labelled Hold is held, and one labelled Merge-Ready carries the handoff label', () => {
    const pull = world().pull as PullFacts
    for (const hold of ['Hold', 'HOLD', 'hOlD']) assert.equal(check(world({ pull: { ...pull, labels: ['merge-ready', hold] } })).code, 1, hold)
    assert.equal(check(world({ pull: { ...pull, labels: ['Merge-Ready'] } })).code, 0)
    assert.match(check(world({ pull: { ...pull, labels: ['Merge-Ready', 'Hold'] } })).line, /is held by the label hold/)
    assert.match(check(world({ pull: { ...pull, labels: ['other'] } })).line, /does not carry merge-ready/)
  })

  it('needs a go that names the head: the newest comment of the one who put the label on, from before the label', () => {
    const cases: [string, readonly PullComment[]][] = [
      ['no comment', []],
      ['a comment naming another commit', [{ ...GO, body: `Checked ${OLD.slice(0, 8)}` }]],
      ['a name of fewer than 8 characters', [{ ...GO, body: `Checked ${HEAD.slice(0, 7)}` }]],
      ['a comment of someone else', [{ ...GO, author: 'bob' }]],
      ['a comment written after the label', [{ ...GO, at: '2026-12-21T10:06:00Z' }]],
      ['a newer comment of the same person that names another commit', [GO, { ...GO, at: '2026-12-21T10:01:00Z', body: `No: ${OLD.slice(0, 8)}` }]],
    ]
    for (const [name, comments] of cases) {
      const result = check(world({ comments }))
      assert.equal(result.code, 1, name)
      assert.match(result.line, /no go names the head/, name)
    }
    assert.equal(check(world({ comments: [{ ...GO, body: `Checked ${HEAD}` }] })).code, 0)
    assert.equal(check(world({ comments: [{ ...GO, body: `old ${OLD.slice(0, 8)}` }, { ...GO, at: '2026-12-21T10:01:00Z', body: `now ${HEAD.slice(0, 8)}` }] })).code, 0)
  })

  it('takes the newest label event as the label, and voids the go by a force-push after it', () => {
    assert.equal(check(world({ events: [LABEL, { kind: 'force', at: '2026-12-21T10:04:00Z', actor: 'lead' }] })).code, 0)
    const forced = check(world({ events: [LABEL, { kind: 'force', at: '2026-12-21T10:06:00Z', actor: 'lead' }] }))
    assert.equal(forced.code, 1)
    assert.match(forced.line, /force-pushed after the label/)
    assert.match(check(world({ events: [] })).line, /no event of the handoff label/)
    const relabelled = world({ events: [LABEL, { kind: 'label', at: '2026-12-21T11:00:00Z', actor: 'bob' }] })
    assert.equal(check(relabelled).code, 1)
  })

  it('accepts a go for the newest commit that is not a merge of main, when a merge of main is the head', () => {
    const merged = world({ pull: { ...(world().pull as PullFacts), headSha: MERGE }, commits: [{ sha: HEAD, parents: [OLD] }, { sha: MERGE, parents: [HEAD, ON_MAIN] }] })
    assert.equal(check(merged).code, 0)
    assert.equal(check({ ...merged, comments: [{ ...GO, body: `Checked ${OLD.slice(0, 8)}` }] }).code, 1)
    assert.equal(check({ ...merged, comments: [{ ...GO, body: `Checked ${MERGE.slice(0, 8)}` }] }).code, 0)
    const reads = { ...merged, issues: asksReader.issues }
    assert.equal(check({ ...reads, comments: [GO, verdict('PASS', MERGE, '2026-12-21T10:10:00Z')] }).code, 0)
    assert.equal(check({ ...reads, comments: [GO, verdict('PASS', HEAD, '2026-12-21T10:10:00Z')] }).code, 0)
    assert.equal(check({ ...reads, comments: [GO, verdict('PASS', OLD, '2026-12-21T10:10:00Z')] }).code, 1)
  })

  it('counts a merge of anything but main as a real commit: only a merge whose second parent main already has is left out', () => {
    const pull = { ...(world().pull as PullFacts), headSha: MERGE }
    const merged = (second: string) => world({ pull, commits: [{ sha: HEAD, parents: [OLD] }, { sha: MERGE, parents: [HEAD, second] }] })
    const goNaming = (sha: string): PullComment => ({ ...GO, body: `Checked ${sha.slice(0, 8)}` })
    assert.equal(check({ ...merged(OFF_MAIN), comments: [goNaming(MERGE)] }).code, 0)
    assert.equal(check({ ...merged(OFF_MAIN), comments: [goNaming(HEAD)] }).code, 1)
    assert.equal(check({ ...merged(ON_MAIN), comments: [goNaming(HEAD)] }).code, 0)
    const three = world({ pull, commits: [{ sha: HEAD, parents: [OLD] }, { sha: MERGE, parents: [HEAD, ON_MAIN, OFF_MAIN] }] })
    assert.equal(check({ ...three, comments: [goNaming(MERGE)] }).code, 0)
    assert.equal(check({ ...three, comments: [goNaming(HEAD)] }).code, 1)
    const root = world({ pull: { ...pull, headSha: HEAD }, commits: [{ sha: HEAD, parents: [] }] })
    assert.equal(check(root).code, 0)
    const unread = check({ ...merged('0'.repeat(40)), comments: [goNaming(HEAD)] })
    assert.equal(unread.code, 2)
    assert.match(unread.line, /^not known: whether the merges of example-org\/app#7 are merges of main/)
  })

  it('counts the PASS of any one configured reader, though the daemon names only one: a difference that stays until the daemon reads the list', () => {
    const two = parseConfig({ ...base, readerGate: { repos: ['example-org/app'], readers: ['ReviewerTwo', 'ReviewerThree'] } }) as Config
    const withPass = (who: string) => ({ ...asksReader, issues: { 5: 'The reader ReviewerTwo gives a PASS.' }, comments: [GO, verdict('PASS', HEAD, '2026-12-21T10:10:00Z', who)] })
    for (const who of ['ReviewerTwo', 'ReviewerThree']) assert.equal(checkPass(two, source(withPass(who)), target).code, 0, who)
    assert.equal(checkPass(two, source(withPass('ReviewerFour')), target).code, 1)
    assert.equal(checkPass(two, source({ ...withPass('ReviewerThree'), issues: { 5: 'The reader ReviewerThree gives a PASS.' } }), target).code, 0)
  })

  it('needs the reader PASS for the head when an issue it closes asks for the reader, and a later FAIL takes it back', () => {
    const pass = verdict('PASS', HEAD, '2026-12-21T10:10:00Z')
    const missing = check({ ...asksReader, comments: [GO] })
    assert.equal(missing.code, 1)
    assert.match(missing.line, /asks for the PASS of ReviewerTwo/)
    assert.equal(check({ ...asksReader, comments: [GO, pass] }).code, 0)
    assert.match(check({ ...asksReader, comments: [GO, pass] }).line, /the PASS of the reader stands/)
    assert.equal(check({ ...asksReader, comments: [GO, pass, verdict('FAIL', HEAD, '2026-12-21T10:11:00Z')] }).code, 1)
    assert.equal(check({ ...asksReader, comments: [GO, verdict('FAIL', HEAD, '2026-12-21T10:09:00Z'), pass] }).code, 0)
    assert.equal(check({ ...asksReader, comments: [GO, verdict('PASS', OLD, '2026-12-21T10:10:00Z')] }).code, 1)
    assert.equal(check({ ...asksReader, comments: [GO, verdict('PASS', HEAD, '2026-12-21T10:10:00Z', 'someone')] }).code, 1)
    assert.equal(check({ ...asksReader, comments: [GO, { ...pass, body: `  PASS (ReviewerTwo) at ${HEAD.slice(0, 8)}` }] }).code, 0)
    assert.equal(check({ ...asksReader, comments: [GO, { ...pass, body: `PASS (ReviewerTwo) at ${HEAD} sig:${Buffer.alloc(64, 7).toString('base64')}` }] }).code, 0)
  })

  it('does not need the reader when no issue it closes names a reader and the word PASS on one line', () => {
    for (const body of ['ReviewerTwo reads it.', 'The test must PASS.', 'ReviewerTwo\nPASS']) assert.equal(check(world({ issues: { 5: body } })).code, 0, body)
    assert.equal(check(world({ pull: { ...(world().pull as PullFacts), body: 'No closing line' } })).code, 0)
  })

  it('says it does not know, and never ready, when a read cannot be made', () => {
    for (const change of [{ pull: null }, { commits: null }, { events: null }, { comments: null }, { issues: { 5: null } }]) {
      const result = check(world(change))
      assert.equal(result.code, 2, JSON.stringify(change))
      assert.match(result.line, /^not known: /)
    }
  })

  it('finds the issues a body closes, once each', () => {
    assert.deepEqual(closingIssues('Closes #3, fixes #12.\nResolved: #3\nrelated to #9\nPart of #8'), [3, 12])
  })

  it('refuses a repository outside readerGate, and a team with no readerGate', () => {
    assert.match(checkPass(gated, source(world()), { repo: 'example-org/other', number: 1 }).line, /not one of readerGate.repos/)
    assert.match(checkPass(parseConfig(base) as Config, source(world()), target).line, /no readerGate section/)
  })

  it('reads a pull request given as <repo>#<number>, and says it does not know for a name that is none', () => {
    const ports = { ...fakePorts(), passCheck: source(world()) }
    assert.equal(passCheckCommand(gated, ports, ['check', 'app#7'], {}).code, 0)
    assert.equal(passCheckCommand(gated, ports, ['check', 'nonsense'], {}).code, 2)
    assert.equal(passCheckCommand(gated, ports, ['check', 'app#7'], { label: 'other' }).code, 1)
    assert.equal(passCheckCommand(gated, ports, ['check', 'app#7'], { label: true }).code, 2)
  })
})
