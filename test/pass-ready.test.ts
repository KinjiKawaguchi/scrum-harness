import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { parseConfig, type Config } from '../src/config.ts'
import type { PassCheckSource, PullComment, PullEvent, PullFacts } from '../src/ports/pass-check.ts'
import type { OpenPull } from '../src/ports/reader-gate.ts'
import { passReadyCommand, readyList } from '../src/readergate/ready-command.ts'
import { fakePorts } from './fake-ports.ts'
import { config as base } from './helpers.ts'

const sha = (letter: string): string => `${letter}4a0f17116b55718bf5f784171cd35f027f0e91`.padEnd(40, '0')
const PARENT = sha('c')
const gated: Config = parseConfig({ ...base, readerGate: { repos: ['example-org/app', 'example-org/lib'], readers: ['ReviewerTwo'] } }) as Config
const gatedLibFirst: Config = parseConfig({ ...base, readerGate: { repos: ['example-org/lib', 'example-org/app'], readers: ['ReviewerTwo'] } }) as Config
const LABELLED = '2026-12-21T10:05:00Z'
const GO = (head: string): PullComment => ({ author: 'lead', at: '2026-12-21T10:00:00Z', body: `Checked ${head.slice(0, 8)}: go` })

type Entry = { readonly pull: OpenPull; readonly facts: PullFacts; readonly events: readonly PullEvent[] | null; readonly comments: readonly PullComment[] | null }
const entry = (number: number, over: { open?: Partial<OpenPull>; facts?: Partial<PullFacts>; events?: readonly PullEvent[] | null; comments?: readonly PullComment[] | null } = {}): Entry => {
  const head = sha(String(number % 10))
  return {
    pull: { number, title: `feat: change ${number}`, url: `https://example.test/pull/${number}`, headSha: head, isDraft: false, labels: ['merge-ready'], closes: [], ...over.open },
    facts: { state: 'open', isDraft: false, isSameRepo: true, headSha: head, baseRef: 'main', labels: ['merge-ready'], body: '', ...over.facts },
    events: over.events === undefined ? [{ kind: 'label', at: LABELLED, actor: 'lead' }] : over.events,
    comments: over.comments === undefined ? [GO(over.facts?.headSha ?? head)] : over.comments,
  }
}

/** A code host with the given pull requests per repository; a repository that is not listed cannot be read. */
const portsOf = (world: Readonly<Record<string, readonly Entry[]>>) => {
  const find = (repo: string, number: number): Entry | undefined => world[repo]?.find((one) => one.pull.number === number)
  const passCheck: PassCheckSource = {
    pull: (repo, number) => find(repo, number)?.facts ?? null,
    commits: (repo, number) => {
      const found = find(repo, number)
      return found === undefined ? null : [{ sha: found.facts.headSha, parents: [PARENT] }]
    },
    events: (repo, number, label) => {
      const found = find(repo, number)
      return found === undefined || found.events === null ? null : found.facts.labels.some((one) => one.toLowerCase() === label.toLowerCase()) ? found.events : []
    },
    comments: (repo, number) => find(repo, number)?.comments ?? null,
    isOnBranch: () => null,
    issueBody: () => 'Plain issue.',
  }
  return { ...fakePorts(), readerGate: { ...fakePorts().readerGate, openPulls: (repo: string) => world[repo]?.map((one) => one.pull) ?? null }, passCheck }
}

type ReadyProblem = { readonly unknown: string }

describe('scrum pass ready', () => {
  it('lists the pull requests that pass the check, by repository and number, with the whole head', () => {
    const ports = portsOf({ 'example-org/app': [entry(9), entry(3)], 'example-org/lib': [entry(5)] })
    const result = passReadyCommand(gated, ports, { json: true })
    assert.equal(result.code, 0)
    assert.deepEqual(JSON.parse(result.line), {
      ready: [3, 9].map((number) => ({ repo: 'example-org/app', number, head: sha(String(number)), labelledAt: LABELLED, title: `feat: change ${number}`, url: `https://example.test/pull/${number}` }))
        .concat([{ repo: 'example-org/lib', number: 5, head: sha('5'), labelledAt: LABELLED, title: 'feat: change 5', url: 'https://example.test/pull/5' }]),
    })
  })

  it('orders the list by the name of the repository, whatever order the team names them in', () => {
    const ports = portsOf({ 'example-org/app': [entry(9), entry(3)], 'example-org/lib': [entry(5)] })
    const list = readyList(gatedLibFirst, ports, 'merge-ready')
    assert.deepEqual('entries' in list ? list.entries.map((one) => `${one.repo}#${one.number}`) : list, ['example-org/app#3', 'example-org/app#9', 'example-org/lib#5'])
  })

  it('prints one line for each without --json', () => {
    const result = passReadyCommand(gated, portsOf({ 'example-org/app': [entry(4), entry(3)], 'example-org/lib': [] }), {})
    assert.deepEqual(passReadyCommand(gated, portsOf({ 'example-org/app': [entry(3)], 'example-org/lib': [] }), { json: 'yes' }), { code: 0, line: `ready: example-org/app#3 at ${sha('3').slice(0, 8)}` })
    assert.deepEqual(result, { code: 0, line: `ready: example-org/app#3 at ${sha('3').slice(0, 8)}\nready: example-org/app#4 at ${sha('4').slice(0, 8)}` })
  })

  it('leaves out what the check does not let through: a draft, no label, a hold, no go for the head', () => {
    const world = {
      'example-org/app': [
        entry(1, { open: { isDraft: true } }),
        entry(2, { open: { labels: ['other'] }, facts: { labels: ['other'] } }),
        entry(3, { open: { labels: ['merge-ready', 'hold'] }, facts: { labels: ['merge-ready', 'hold'] } }),
        entry(4),
      ],
      'example-org/lib': [],
    }
    const list = readyList(gated, portsOf(world), 'merge-ready')
    assert.deepEqual('entries' in list ? list.entries.map((one) => one.number) : list, [4])
  })

  it('takes the label from --label', () => {
    const world = { 'example-org/app': [entry(2, { open: { labels: ['train'] }, facts: { labels: ['train'] } }), entry(4)], 'example-org/lib': [] }
    const result = passReadyCommand(gated, portsOf(world), { label: 'train', json: true })
    assert.deepEqual((JSON.parse(result.line) as { ready: { number: number }[] }).ready.map((one) => one.number), [2])
  })

  it('answers an empty list with exit code 0', () => {
    const result = passReadyCommand(gated, portsOf({ 'example-org/app': [], 'example-org/lib': [] }), { json: true })
    assert.deepEqual(result, { code: 0, line: '{"ready":[]}' })
  })

  it('lists nothing and answers 2 when one repository cannot be read', () => {
    const result = passReadyCommand(gated, portsOf({ 'example-org/app': [entry(3)] }), { json: true })
    assert.equal(result.code, 2)
    assert.match(result.line, /^not known: .*example-org\/lib/)
    assert.doesNotMatch(result.line, /"ready"/)
  })

  it('answers 2 when the facts of one pull request cannot be read', () => {
    const ports = portsOf({ 'example-org/app': [entry(3, { events: null })], 'example-org/lib': [] })
    const result = passReadyCommand(gated, ports, {})
    assert.equal(result.code, 2)
    assert.match(result.line, /^not known: /)
  })

  it('answers 2 without a readerGate section, and for a label that is not a word', () => {
    const plain = parseConfig(base) as Config
    assert.equal(passReadyCommand(plain, portsOf({}), {}).code, 2)
    const readable = portsOf({ 'example-org/app': [], 'example-org/lib': [] })
    assert.equal(passReadyCommand(gated, readable, {}).code, 0)
    assert.equal(passReadyCommand(gated, readable, { label: true }).code, 2)
    assert.equal(passReadyCommand(gated, readable, { label: '' }).code, 2)
  })

  it('leaves out a pull request that has no go for its head', () => {
    const world = { 'example-org/app': [entry(3, { comments: [] }), entry(4, { comments: [GO(sha('9'))] }), entry(5)], 'example-org/lib': [] }
    const list = readyList(gated, portsOf(world), 'merge-ready')
    assert.deepEqual('entries' in list ? list.entries.map((one) => one.number) : list, [5])
  })

  it('answers 2 and lists nothing when only the comments of one pull request cannot be read', () => {
    const result = passReadyCommand(gated, portsOf({ 'example-org/app': [entry(3), entry(4, { comments: null })], 'example-org/lib': [] }), { json: true })
    assert.equal(result.code, 2)
    assert.doesNotMatch(result.line, /"ready"/)
  })

  it('compares the label in any case, as the check does', () => {
    const written = { open: { labels: ['Merge-Ready'] }, facts: { labels: ['Merge-Ready'] } }
    const numbers = (list: ReturnType<typeof readyList>): readonly number[] | ReadyProblem => ('entries' in list ? list.entries.map((one) => one.number) : list)
    assert.deepEqual(numbers(readyList(gated, portsOf({ 'example-org/app': [entry(3, written)], 'example-org/lib': [] }), 'merge-ready')), [3])
    assert.deepEqual(numbers(readyList(gated, portsOf({ 'example-org/app': [entry(3)], 'example-org/lib': [] }), 'Merge-Ready')), [3])
  })

  it('names the head that the check read, when a push came after the list of open pull requests', () => {
    const newest = sha('f')
    const world = { 'example-org/app': [entry(3, { facts: { headSha: newest } })], 'example-org/lib': [] }
    const list = readyList(gated, portsOf(world), 'merge-ready')
    assert.deepEqual('entries' in list ? list.entries.map((one) => one.head) : list, [newest])
  })
})
