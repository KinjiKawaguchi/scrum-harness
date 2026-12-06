import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { githubNoticeSource } from '../src/adapters/github/notice-source.ts'

type Reply = { readonly etag?: string; readonly link?: string; readonly body: unknown } | 'not-modified' | Error

/** A fake gh that answers each call in turn and keeps the arguments it was given. */
function fakeGh(...replies: Reply[]): { readonly run: (args: readonly string[]) => string; readonly calls: string[][] } {
  const calls: string[][] = []
  const run = (args: readonly string[]): string => {
    calls.push([...args])
    const reply = replies.shift()
    if (reply === undefined) throw new Error('no reply left')
    if (reply instanceof Error) throw reply
    if (reply === 'not-modified') throw Object.assign(new Error('Command failed: gh api\ngh: HTTP 304'), { stderr: 'gh: HTTP 304\n' })
    const headers = ['HTTP/2.0 200 OK', 'Content-Type: application/json', ...(reply.etag === undefined ? [] : [`Etag: ${reply.etag}`]), ...(reply.link === undefined ? [] : [`Link: ${reply.link}`])]
    return `${headers.join('\r\n')}\r\n\r\n${JSON.stringify(reply.body)}`
  }
  return { run, calls }
}

const pullRecord = (number: number, over: Record<string, unknown> = {}) => ({ number, body: 'Owner of this change: alice', labels: [{ name: 'merge-ready' }, { name: 'area:web' }], head: { sha: 'a'.repeat(40) }, ...over })
const commentRecord = (id: number, over: Record<string, unknown> = {}) => ({ id, user: { login: 'merge-bot' }, body: 'x', created_at: '2026-12-07T01:00:00Z', issue_url: 'https://api.github.com/repos/acme/app/issues/7', ...over })
const NEXT = '<https://api.github.com/x?page=2>; rel="next", <https://api.github.com/x?page=3>; rel="last"'

describe('the open pull requests', () => {
  it('reads the number, body, label names and head of each, with the tag of the answer', () => {
    const gh = fakeGh({ etag: '"t1"', body: [pullRecord(7, { labels: [{ name: 'merge-ready' }, {}, { name: '' }, { name: 'area:web' }] }), pullRecord(8, { body: null, labels: [] })] })
    const read = githubNoticeSource(gh.run).openPulls('acme/app', null)
    assert.deepEqual(read, { etag: '"t1"', value: [{ repo: 'acme/app', number: 7, body: 'Owner of this change: alice', labels: ['merge-ready', 'area:web'], headSha: 'a'.repeat(40) }, { repo: 'acme/app', number: 8, body: '', labels: [], headSha: 'a'.repeat(40) }] })
    assert.deepEqual(gh.calls, [['api', '-i', 'repos/acme/app/pulls?state=open&per_page=100']])
  })

  it('sends the tag it was given, and answers unchanged for a 304 without reading a body', () => {
    const gh = fakeGh('not-modified')
    assert.equal(githubNoticeSource(gh.run).openPulls('acme/app', '"t1"'), 'unchanged')
    assert.deepEqual(gh.calls[0]?.slice(0, 4), ['api', '-i', '-H', 'If-None-Match: "t1"'])
  })

  it('throws, rather than read a part of the list, when there is a next page, and for any other failure', () => {
    assert.throws(() => githubNoticeSource(fakeGh({ link: NEXT, body: [pullRecord(1)] }).run).openPulls('acme/app', null), /more than 100 open pull requests/)
    assert.throws(() => githubNoticeSource(fakeGh(new Error('HTTP 500')).run).openPulls('acme/app', null), /HTTP 500/)
    assert.throws(() => githubNoticeSource(fakeGh({ body: { message: 'x' } }).run).openPulls('acme/app', null), /not a list/)
  })

  it('leaves out an entry that does not have the shape, and refuses a repository name that is not one before any call', () => {
    const gh = fakeGh({ body: [pullRecord(1), { number: 'x' }, null, pullRecord(2, { head: null })] })
    assert.deepEqual(githubNoticeSource(gh.run).openPulls('acme/app', null), { etag: null, value: [{ repo: 'acme/app', number: 1, body: 'Owner of this change: alice', labels: ['merge-ready', 'area:web'], headSha: 'a'.repeat(40) }] })
    const none = fakeGh()
    for (const repo of ['acme', 'acme/app?x=1', 'acme/app/../x', '', 'acme/ app']) assert.throws(() => githubNoticeSource(none.run).openPulls(repo, null), /not a repository name/, repo)
    assert.deepEqual(none.calls, [])
  })
})

describe('the comments since a time', () => {
  it('reads the id, author, body, time and the number of the issue or pull request of each', () => {
    const gh = fakeGh({ etag: '"c1"', body: [commentRecord(5), commentRecord(6, { body: null, issue_url: 'https://api.github.com/repos/acme/app/issues/9' })] })
    const read = githubNoticeSource(gh.run).commentsSince('acme/app', '2026-12-07T00:00:00Z', null)
    assert.deepEqual(read, { etag: '"c1"', value: [{ id: 5, repo: 'acme/app', number: 7, author: 'merge-bot', body: 'x', createdAt: '2026-12-07T01:00:00Z' }, { id: 6, repo: 'acme/app', number: 9, author: 'merge-bot', body: '', createdAt: '2026-12-07T01:00:00Z' }] })
    assert.deepEqual(gh.calls, [['api', '-i', 'repos/acme/app/issues/comments?since=2026-12-07T00:00:00Z&sort=created&direction=asc&per_page=100&page=1']])
  })

  it('answers unchanged for a 304, and follows the next pages (without the tag) up to five', () => {
    assert.equal(githubNoticeSource(fakeGh('not-modified').run).commentsSince('acme/app', '2026-12-07T00:00:00Z', '"c1"'), 'unchanged')
    const gh = fakeGh({ etag: '"c1"', link: NEXT, body: [commentRecord(1)] }, { link: NEXT, body: [commentRecord(2)] }, { body: [commentRecord(3)] })
    const read = githubNoticeSource(gh.run).commentsSince('acme/app', '2026-12-07T00:00:00Z', '"c0"')
    assert.deepEqual(read === 'unchanged' ? [] : read.value.map((comment) => comment.id), [1, 2, 3])
    assert.equal(gh.calls[0]?.includes('-H'), true)
    assert.deepEqual(gh.calls.map((call) => call.at(-1)?.slice(-6)), ['page=1', 'page=2', 'page=3'])
    assert.equal(gh.calls[1]?.includes('-H'), false)
    const endless = fakeGh(...Array.from({ length: 9 }, (_, index) => ({ link: NEXT, body: [commentRecord(index + 1)] })))
    githubNoticeSource(endless.run).commentsSince('acme/app', '2026-12-07T00:00:00Z', null)
    assert.equal(endless.calls.length, 5)
  })

  it('leaves out an entry without an id, an author, a time or an issue, and refuses a time or repository that is not one before any call', () => {
    const gh = fakeGh({ body: [commentRecord(1), commentRecord(2, { user: null }), commentRecord(3, { created_at: 'yesterday' }), commentRecord(4, { issue_url: 'x' }), commentRecord(6, { issue_url: 'https://api.github.com/repos/acme/app/other/9' }), commentRecord('5' as unknown as number)] })
    const read = githubNoticeSource(gh.run).commentsSince('acme/app', '2026-12-07T00:00:00Z', null)
    assert.deepEqual(read === 'unchanged' ? [] : read.value.map((comment) => comment.id), [1])
    const none = fakeGh()
    for (const since of ['', 'yesterday', '2026-12-07', '2026-12-07T00:00:00Z&page=9', '2026-12-07T00:00:00+09:00']) assert.throws(() => githubNoticeSource(none.run).commentsSince('acme/app', since, null), /not a time/, since)
    assert.throws(() => githubNoticeSource(none.run).commentsSince('acme', '2026-12-07T00:00:00Z', null), /not a repository name/)
    assert.deepEqual(none.calls, [])
  })
})
