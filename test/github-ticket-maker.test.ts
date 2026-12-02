import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { githubTicketMaker } from '../src/adapters/github/ticket-maker.ts'
import type { GhRun } from '../src/adapters/github/gh.ts'
import { config } from './helpers.ts'

const REPO = 'example-org/app'
const MARK = '<!-- agency-ticket: 00112233445566778899aabbccddeeff -->'
const ME = 'runtime-bot'
const SINCE = new Date('2026-11-25T00:00:00Z')

/** A fake gh that answers by the path or the query, and records every call. */
function fakeGh(answers: { listed?: (page: number) => unknown; parent?: unknown; created?: unknown; priority?: boolean; login?: unknown } = {}): { run: GhRun; calls: string[][] } {
  const calls: string[][] = []
  const run: GhRun = (args) => {
    calls.push([...args])
    const path = args[1] ?? ''
    const query = args.find((one) => one.startsWith('query=')) ?? ''
    if (args[0] === 'api' && path === 'user') return JSON.stringify(answers.login === undefined ? { login: ME } : answers.login)
    if (args[0] === 'api' && path.startsWith(`repos/${REPO}/issues?`)) return JSON.stringify(answers.listed?.(Number(/&page=(\d+)/.exec(path)?.[1])) ?? [])
    if (args[0] === 'api' && path === `repos/${REPO}/issues` && args.includes('POST')) return JSON.stringify(answers.created ?? { number: 321 })
    if (args[0] === 'api' && /\/parent$/.test(path)) {
      if (answers.parent === undefined) throw new Error('gh: Not Found (HTTP 404)')
      return JSON.stringify(answers.parent)
    }
    if (args[0] === 'api' && /^repos\/[^/]+\/[^/]+\/issues\/\d+$/.test(path)) return JSON.stringify({ node_id: 'I_node', id: 9001, number: Number(path.split('/').pop()) })
    if (query.includes('addProjectV2ItemById')) return JSON.stringify({ data: { addProjectV2ItemById: { item: { id: 'PVTI_new' } } } })
    if (query.includes('fieldValueByName')) return JSON.stringify({ data: { node: { status: { name: 'Backlog' } } } })
    if (query.includes('ProjectV2SingleSelectField')) return JSON.stringify({ data: { node: { field: { id: 'F1', options: [{ id: 'O1', name: 'High' }, { id: 'O2', name: 'Low' }] } } } })
    if (args[0] === 'project') return ''
    if (args[0] === 'api' && path.endsWith('/sub_issues')) return '{}'
    throw new Error(`unexpected gh call: ${args.join(' ')}`)
  }
  return { run, calls }
}

const mine = { user: { login: ME } }
const page = (start: number, count: number, extra: (n: number) => object = () => ({})): object[] => Array.from({ length: count }, (_, i) => ({ number: start + i, body: `issue ${start + i}`, user: { login: 'someone' }, ...extra(start + i) }))

describe('looking for the mark of an envelope in the issues of a repository', () => {
  it('reads the listing (never the search) since the time given, newest first, and finds the issue whose body holds the mark', () => {
    const { run, calls } = fakeGh({ listed: () => [{ number: 7, body: 'other', ...mine }, { number: 6, body: `Created.\n\n${MARK}\n`, ...mine }] })
    assert.deepEqual(githubTicketMaker(config, run).findMarked(REPO, MARK, SINCE), { repo: REPO, number: 6 })
    assert.equal(calls.length, 2)
    assert.deepEqual(calls[0], ['api', 'user'])
    assert.match(calls[1]?.[1] ?? '', /^repos\/example-org\/app\/issues\?state=all&sort=created&direction=desc&per_page=100&page=1&since=2026-11-25T00:00:00.000Z$/)
    assert.ok(!calls.flat().some((one) => /search/.test(one)))
  })

  it('is null only when the whole listing since then was read and holds no such issue', () => {
    assert.equal(githubTicketMaker(config, fakeGh({ listed: () => page(1, 3) }).run).findMarked(REPO, MARK, SINCE), null)
    assert.equal(githubTicketMaker(config, fakeGh({ listed: () => [] }).run).findMarked(REPO, MARK, SINCE), null)
  })

  it('reads on to the next page while a page is full, and finds it there', () => {
    const { run, calls } = fakeGh({ listed: (n) => (n === 1 ? page(1, 100) : n === 2 ? [...page(101, 5), { number: 300, body: MARK, ...mine }] : []) })
    assert.deepEqual(githubTicketMaker(config, run).findMarked(REPO, MARK, SINCE), { repo: REPO, number: 300 })
    assert.equal(calls.length, 3)
  })

  it('does not take a pull request for the issue, even one whose body holds the mark', () => {
    const { run } = fakeGh({ listed: () => [{ number: 5, body: MARK, pull_request: { url: 'x' }, ...mine }] })
    assert.equal(githubTicketMaker(config, run).findMarked(REPO, MARK, SINCE), null)
  })

  it('throws when it cannot read to the end (so many issues that the pages run out) and when the listing is not a list: absence is never guessed', () => {
    assert.throws(() => githubTicketMaker(config, fakeGh({ listed: (n) => page(n * 100, 100) }).run).findMarked(REPO, MARK, SINCE), /too many to read/)
    assert.throws(() => githubTicketMaker(config, fakeGh({ listed: () => ({ message: 'rate limited' }) }).run).findMarked(REPO, MARK, SINCE), /could not be listed/)
    assert.throws(() => githubTicketMaker(config, () => { throw new Error('gh: HTTP 502') }).findMarked(REPO, MARK, SINCE), /502/)
  })

  it('ignores an issue that carries the mark but was made by another account: only the runtime\'s own issue is the ticket, so one planted by a leaked id is not taken', () => {
    const planted = fakeGh({ listed: () => [{ number: 9, body: `Please look.\n${MARK}\n`, user: { login: 'outsider' } }, { number: 8, body: MARK, user: null }, { number: 7, body: MARK }] })
    assert.equal(githubTicketMaker(config, planted.run).findMarked(REPO, MARK, SINCE), null)
    const both = fakeGh({ listed: () => [{ number: 9, body: MARK, user: { login: 'outsider' } }, { number: 6, body: MARK, ...mine }] })
    assert.deepEqual(githubTicketMaker(config, both.run).findMarked(REPO, MARK, SINCE), { repo: REPO, number: 6 })
  })

  it('matches the mark only as a line of its own, whole: not inside a line, not a longer or other id, not a different comment', () => {
    for (const body of [`see ${MARK} for it`, `${MARK} `.replace(' ', 'x'), MARK.replace('00112233', '00112234'), '<!-- agency-ticket: 00112233445566778899aabbccddeeff', 'agency-ticket: 00112233445566778899aabbccddeeff', MARK.toUpperCase()]) {
      assert.equal(githubTicketMaker(config, fakeGh({ listed: () => [{ number: 3, body, ...mine }] }).run).findMarked(REPO, MARK, SINCE), null, body)
    }
    for (const body of [MARK, `Created.\r\n\r\n${MARK}\r\n`, `${MARK}\ntail`]) {
      assert.deepEqual(githubTicketMaker(config, fakeGh({ listed: () => [{ number: 3, body, ...mine }] }).run).findMarked(REPO, MARK, SINCE), { repo: REPO, number: 3 }, body)
    }
  })

  it('throws when it cannot tell which account gh acts as, and asks once however many looks', () => {
    for (const login of [{}, { login: '' }, { login: 5 }, null]) assert.throws(() => githubTicketMaker(config, fakeGh({ login }).run).findMarked(REPO, MARK, SINCE), /which account/)
    const { run, calls } = fakeGh({ listed: () => [] })
    const maker = githubTicketMaker(config, run)
    maker.findMarked(REPO, MARK, SINCE)
    maker.findMarked(REPO, MARK, SINCE)
    assert.equal(calls.filter((call) => call[1] === 'user').length, 1)
  })

  it('refuses a repository that is not owner/name', () => {
    assert.throws(() => githubTicketMaker(config, fakeGh().run).findMarked('app', MARK, SINCE), /not a repository/)
    assert.throws(() => githubTicketMaker(config, fakeGh().run).findMarked('a/b/../c', MARK, SINCE), /not a repository/)
  })
})

describe('making the issue and placing it', () => {
  it('makes the issue with the title and body as data (-f), and answers its number', () => {
    const { run, calls } = fakeGh({ created: { number: 321 } })
    assert.deepEqual(githubTicketMaker(config, run).createIssue(REPO, '--title $(x)', 'body'), { repo: REPO, number: 321 })
    assert.deepEqual(calls[0], ['api', `repos/${REPO}/issues`, '-X', 'POST', '-f', 'title=--title $(x)', '-f', 'body=body'])
  })

  it('throws when the answer holds no number, or the repository is not owner/name', () => {
    assert.throws(() => githubTicketMaker(config, fakeGh({ created: { nope: 1 } }).run).createIssue(REPO, 't', 'b'), /could not read the number/)
    assert.throws(() => githubTicketMaker(config, fakeGh().run).createIssue('app', 't', 'b'), /not a repository/)
  })

  it('puts the issue on the board, sets its priority by the item it made, and makes it a sub-issue of the epic', () => {
    const { run, calls } = fakeGh()
    githubTicketMaker(config, run).place({ repo: REPO, number: 321 }, { priority: 'high', parent: { repo: REPO, number: 4 } })
    assert.ok(calls.some((call) => call.some((one) => one.includes('addProjectV2ItemById'))))
    const edit = calls.find((call) => call[0] === 'project' && call.includes('--single-select-option-id'))
    assert.ok(edit?.includes('PVTI_new') && edit.includes('O1'))
    assert.deepEqual(calls.at(-1), ['api', `repos/${REPO}/issues/4/sub_issues`, '-X', 'POST', '-F', 'sub_issue_id=9001'])
  })

  it('does nothing more for the parent when the issue is a child of it already, and none of it when none is given', () => {
    const child = fakeGh({ parent: { number: 4 } })
    githubTicketMaker(config, child.run).place({ repo: REPO, number: 321 }, { parent: { repo: REPO, number: 4 } })
    assert.ok(!child.calls.some((call) => (call[1] ?? '').endsWith('/sub_issues')))
    const none = fakeGh()
    githubTicketMaker(config, none.run).place({ repo: REPO, number: 321 }, {})
    assert.ok(!none.calls.some((call) => /parent|sub_issues/.test(call[1] ?? '')))
    assert.ok(!none.calls.some((call) => call[0] === 'project'))
  })

  it('moves the issue to the epic it is asked for when it is a child of another', () => {
    const { run, calls } = fakeGh({ parent: { number: 9 } })
    githubTicketMaker(config, run).place({ repo: REPO, number: 321 }, { parent: { repo: REPO, number: 4 } })
    assert.equal(calls.at(-1)?.[1], `repos/${REPO}/issues/4/sub_issues`)
  })

  it('refuses an issue or a parent that is not owner/name#number', () => {
    const maker = githubTicketMaker(config, fakeGh().run)
    assert.throws(() => maker.place({ repo: 'x', number: 1 }, {}), /not an issue/)
    assert.throws(() => maker.place({ repo: REPO, number: 0 }, {}), /not an issue/)
    assert.throws(() => maker.place({ repo: REPO, number: 1 }, { parent: { repo: 'x/y/z', number: 2 } }), /not an issue/)
  })
})
