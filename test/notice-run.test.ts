import { beforeEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Config } from '../src/config.ts'
import type { CommentView, OpenPullView } from '../src/notices/gave-up.ts'
import { takeNotices } from '../src/notices/mailbox.ts'
import { FIRST_LOOKBACK_MS, noticeStep, NOTICE_EVERY_MS, OVERLAP_MS, sinceOf } from '../src/notices/run.ts'
import type { Conditional, NoticeSource } from '../src/ports/index.ts'
import { releaseLock, tryLock, paths, type Paths } from '../src/store.ts'
import { config as base } from './helpers.ts'

const NOW = new Date('2026-12-07T05:03:30Z')
const HEAD = 'abcdef0123456789abcdef0123456789abcdef01'
const config = { ...base, repos: ['acme/app', 'acme/web'], members: ['SWE1', 'SWE2'], mergeNotice: { logins: ['merge-bot'], ids: [], label: 'merge-ready' } } as Config
const pull = (number: number, over: Partial<OpenPullView> = {}): OpenPullView => ({ repo: 'acme/app', number, body: 'Owner of this change: SWE1', labels: [], headSha: HEAD, isSameRepo: true, ...over })
const comment = (id: number, number: number, over: Partial<CommentView> = {}): CommentView => ({ id, repo: 'acme/app', number, author: 'merge-bot', authorId: 1, body: `Merge train: gave up at ${HEAD.slice(0, 8)}: checks failed`, createdAt: '2026-12-07T05:00:00Z', ...over })

type Script = { pulls: Record<string, (Conditional<readonly OpenPullView[]> | Error)[]>; comments: Record<string, (Conditional<readonly CommentView[]> | Error)[]> }
function fakeSource(script: Script): { readonly source: NoticeSource; readonly calls: string[] } {
  const calls: string[] = []
  const next = <T>(list: (T | Error)[] | undefined, what: string): T => {
    const one = list?.shift()
    if (one === undefined) throw new Error(`no reply for ${what}`)
    if (one instanceof Error) throw one
    return one
  }
  return {
    calls,
    source: {
      openPulls: (repo, etag) => { calls.push(`pulls ${repo} ${etag}`); return next(script.pulls[repo], `pulls ${repo}`) },
      commentsSince: (repo, since, etag) => { calls.push(`comments ${repo} ${since} ${etag}`); return next(script.comments[repo], `comments ${repo}`) },
    },
  }
}
const full = (...pulls: OpenPullView[]): Conditional<readonly OpenPullView[]> => ({ value: pulls, etag: '"p"' })
const some = (...comments: CommentView[]): Conditional<readonly CommentView[]> => ({ value: comments, etag: '"c"' })

let p: Paths
beforeEach(() => {
  p = paths(mkdtempSync(join(tmpdir(), 'scrum-notice-run-')))
})
const errors = (): string => (existsSync(p.errors) ? readFileSync(p.errors, 'utf8') : '')

describe('the time the comments are read from', () => {
  it('property: a multiple of ten minutes, at least the overlap before the last successful read, and the same for all the reads of one bucket', () => {
    for (let minutes = 0; minutes < 240; minutes += 3) {
      const readAt = new Date(NOW.getTime() + minutes * 60_000)
      const since = Date.parse(sinceOf(readAt.toISOString(), NOW))
      assert.equal(since % 600_000, 0)
      assert.ok(since <= readAt.getTime() - OVERLAP_MS && since > readAt.getTime() - OVERLAP_MS - 600_000, `${minutes}`)
    }
    assert.equal(sinceOf('2026-12-07T05:03:30Z', NOW), sinceOf('2026-12-07T05:09:59Z', NOW))
    assert.notEqual(sinceOf('2026-12-07T05:03:30Z', NOW), sinceOf('2026-12-07T05:10:00Z', NOW))
    const first = Date.parse(sinceOf(null, NOW))
    assert.ok(first <= NOW.getTime() - FIRST_LOOKBACK_MS && first > NOW.getTime() - FIRST_LOOKBACK_MS - 600_000)
    assert.match(sinceOf(null, NOW), /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/)
  })
})

describe('the notice step', () => {
  it('makes a notice for a pull request that lost the label, puts it in its owner\'s mailbox, and reads nothing again within the interval', () => {
    const fake = fakeSource({ pulls: { 'acme/app': [full(pull(7))], 'acme/web': [full()] }, comments: { 'acme/app': [some(comment(1, 7))], 'acme/web': [some()] } })
    noticeStep(p, config, NOW, { notices: fake.source })
    assert.match(takeNotices(p.notices, 'SWE1', NOW) ?? '', /acme\/app#7 lost merge-ready at abcdef01/)
    assert.equal(takeNotices(p.notices, 'SWE2', NOW), null)
    const calls = fake.calls.length
    noticeStep(p, config, new Date(NOW.getTime() + NOTICE_EVERY_MS - 1), { notices: fake.source })
    assert.equal(fake.calls.length, calls)
  })

  it('does nothing without a mergeNotice section, without a source, or while another process holds the lock', () => {
    const fake = fakeSource({ pulls: { 'acme/app': [full(pull(7))] }, comments: { 'acme/app': [some(comment(1, 7))] } })
    noticeStep(p, base, NOW, { notices: fake.source })
    noticeStep(p, config, NOW, { notices: null })
    assert.equal(tryLock(p.noticeLock, { pid: process.ppid }), true, 'held by another process')
    noticeStep(p, config, NOW, { notices: fake.source })
    releaseLock(p.noticeLock)
    assert.deepEqual(fake.calls, [])
    assert.equal(existsSync(p.noticeState), false)
  })

  it('sends the tag of the pull requests, uses the last full list when it is unchanged, and sends the comments\' tag only for the same time as before', () => {
    const fake = fakeSource({
      pulls: { 'acme/app': [full(pull(7, { labels: ['merge-ready'] })), 'unchanged', 'unchanged'], 'acme/web': [full(), 'unchanged', 'unchanged'] },
      comments: { 'acme/app': [some(), some(), some(comment(2, 7))], 'acme/web': [some(), some(), some()] },
    })
    const at = (round: number): Date => new Date(NOW.getTime() + round * NOTICE_EVERY_MS)
    for (const round of [0, 1, 2]) noticeStep(p, config, at(round), { notices: fake.source })
    assert.deepEqual(fake.calls.filter((call) => call.startsWith('pulls acme/app')), ['pulls acme/app null', 'pulls acme/app "p"', 'pulls acme/app "p"'])
    const comments = fake.calls.filter((call) => call.startsWith('comments acme/app'))
    assert.match(comments[0] ?? '', /03:00:00Z null$/, 'the first read looks back two hours, cut to ten minutes')
    assert.match(comments[1] ?? '', /04:50:00Z null$/, 'a new time has no tag')
    assert.match(comments[2] ?? '', /04:50:00Z "c"$/, 'the same time sends the tag')
    assert.equal(takeNotices(p.notices, 'SWE1', at(2)), null, 'the list is the cached one, with the label, so the comment makes no notice')
  })

  it('makes a notice from a new comment against the pull requests of the last full read when the list is unchanged', () => {
    const fake = fakeSource({ pulls: { 'acme/app': [full(pull(7)), 'unchanged'], 'acme/web': [full(), 'unchanged'] }, comments: { 'acme/app': [some(), some(comment(3, 7))], 'acme/web': [some(), some()] } })
    noticeStep(p, config, NOW, { notices: fake.source })
    assert.equal(takeNotices(p.notices, 'SWE1', NOW), null, 'no comment yet')
    noticeStep(p, config, new Date(NOW.getTime() + NOTICE_EVERY_MS), { notices: fake.source })
    assert.match(takeNotices(p.notices, 'SWE1', NOW) ?? '', /acme\/app#7/)
  })

  it('ends a notice by a full read that does not hold its pull request, and not by an answer that nothing changed, an error, or a repository that was not read', () => {
    const fake = fakeSource({
      pulls: { 'acme/app': [full(pull(7)), 'unchanged', new Error('HTTP 502'), full()], 'acme/web': [full(), full(), full(), full()] },
      comments: { 'acme/app': [some(comment(1, 7)), some(), some(), some()], 'acme/web': [some(), some(), some(), some()] },
    })
    const at = (round: number): Date => new Date(NOW.getTime() + round * NOTICE_EVERY_MS)
    noticeStep(p, config, at(0), { notices: fake.source })
    assert.equal(readdirSync(join(p.notices, 'SWE1')).length, 1)
    noticeStep(p, config, at(1), { notices: fake.source })
    noticeStep(p, config, at(2), { notices: fake.source })
    assert.equal(readdirSync(join(p.notices, 'SWE1')).length, 1, 'unchanged and an error end nothing')
    assert.match(errors(), /notices acme\/app: .*HTTP 502/)
    noticeStep(p, config, at(3), { notices: fake.source })
    assert.deepEqual(readdirSync(join(p.notices, 'SWE1')), [], 'a full read without the pull request ends it')
  })

  it('leaves the time of the last read and the notice alone when the comments cannot be read, logs it, and goes on with the other repository', () => {
    const fake = fakeSource({
      pulls: { 'acme/app': [full(pull(7)), full(pull(7))], 'acme/web': [full(pull(3, { repo: 'acme/web' }))] },
      comments: { 'acme/app': [new Error('acme/app has more than 500 comments since 2026-12-07T05:00:00Z')], 'acme/web': [some(comment(5, 3, { repo: 'acme/web' }))] },
    })
    noticeStep(p, config, NOW, { notices: fake.source })
    assert.match(errors(), /notices acme\/app: .*more than 500 comments/)
    assert.match(takeNotices(p.notices, 'SWE1', NOW) ?? '', /acme\/web#3/, 'the other repository was read')
    const state = JSON.parse(readFileSync(p.noticeState, 'utf8')) as { repos: Record<string, { readAt: string | null }> }
    assert.equal(state.repos['acme/app'], undefined, 'nothing was kept for the repository that failed')
    assert.notEqual(state.repos['acme/web']?.readAt, null)
  })
})
