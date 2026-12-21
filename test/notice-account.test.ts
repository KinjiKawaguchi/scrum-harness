import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { githubNoticeSource } from '../src/adapters/github/notice-source.ts'
import type { Config } from '../src/config.ts'
import { lintAll, loadContext } from '../src/findings/lint.ts'
import { lintNoticeAccount, noticeAccountOf, readNoticeAccount, type NoticeAccount } from '../src/notices/account.ts'
import type { CommentView } from '../src/notices/gave-up.ts'
import { noticeStep } from '../src/notices/run.ts'
import { paths, writeJson } from '../src/store.ts'
import { fakePorts } from './fake-ports.ts'
import { config as base, NOW, snapshot } from './helpers.ts'

const withNotice = (notice: object): Config => ({ ...base, repos: ['acme/app'], members: ['SWE1'], mergeNotice: { logins: ['merge-bot'], ids: [], label: 'merge-ready', ...notice } }) as Config
const comment = (id: number, over: Partial<CommentView> = {}): CommentView => ({ id, repo: 'acme/app', number: 1, author: 'merge-bot', authorId: 100, authorType: 'User', body: 'x', createdAt: `2026-12-07T01:0${id}:00Z`, ...over })
const account = (over: Partial<NoticeAccount> = {}): NoticeAccount => ({ id: 100, login: 'merge-bot', type: 'User', at: '2026-12-07T01:00:00Z', ...over })

describe('what kind of account the merge notices are trusted from', () => {
  it('is read from the code host with the comment, and left out when the host says none', () => {
    const record = (user: object) => ({ id: 1, user, body: 'x', created_at: '2026-12-07T01:00:00Z', issue_url: 'https://api.github.com/repos/acme/app/issues/7' })
    const gh = (body: unknown) => ({ run: () => `HTTP/2.0 200 OK\r\netag: "c"\r\n\r\n${JSON.stringify(body)}` })
    const read = githubNoticeSource(gh([record({ login: 'merge-app[bot]', id: 5, type: 'Bot' }), { ...record({ login: 'merge-bot', id: 100 }), id: 2 }]).run).commentsSince('acme/app', '2026-12-07T00:00:00Z', null)
    assert.deepEqual(read === 'unchanged' ? [] : read.value.map((one) => [one.id, one.authorType]), [[1, 'Bot'], [2, undefined]])
  })

  it('is the latest comment of the configured account, and no other account\'s', () => {
    const config = withNotice({ ids: [100] }).mergeNotice as NonNullable<Config['mergeNotice']>
    const found = noticeAccountOf([comment(1), comment(3, { authorType: 'Bot' }), comment(2, { authorId: 7, author: 'someone', authorType: 'Bot' })], config, null)
    assert.deepEqual(found, { id: 100, login: 'merge-bot', type: 'Bot', at: '2026-12-07T01:03:00Z' })
    assert.equal(noticeAccountOf([comment(1, { authorId: 7 })], config, null), null)
    assert.equal(noticeAccountOf([comment(1, { authorType: undefined })], config, null), null)
    assert.deepEqual(noticeAccountOf([comment(1)], config, account({ at: '2026-12-08T00:00:00Z', type: 'Bot' }))?.type, 'Bot', 'an older comment does not replace a newer one')
    assert.equal(noticeAccountOf([], config, account())?.id, 100)
  })

  it('is kept by the reading of the notices between two runs', () => {
    const p = paths(mkdtempSync(join(tmpdir(), 'scrum-notice-account-')))
    const source = { openPulls: () => ({ value: [], etag: null }), commentsSince: () => ({ value: [comment(1)], etag: null }) }
    noticeStep(p, withNotice({}), NOW, { notices: source })
    assert.equal(readNoticeAccount(p.noticeState)?.type, 'User')
    const later = new Date(NOW.getTime() + 10 * 60_000)
    noticeStep(p, withNotice({}), later, { notices: { ...source, commentsSince: () => ({ value: [], etag: null }) } })
    assert.equal(readNoticeAccount(p.noticeState)?.type, 'User', 'a read with no comment keeps what was known')
  })
})

describe('M-NOTICE-ACCOUNT', () => {
  it('is raised when the notices are trusted from a User account, and says what to do', () => {
    const found = lintNoticeAccount(account(), withNotice({ ids: [100] }))
    assert.equal(found.length, 1)
    assert.deepEqual([found[0]?.rule, found[0]?.severity, found[0]?.subject], ['M-NOTICE-ACCOUNT', 'low', 'mergeNotice'])
    assert.match(found[0]?.message ?? '', /kind User, not from a GitHub App's bot/)
    assert.match(found[0]?.fix ?? '', /set mergeNotice\.ids to the id of the bot of the App/)
    assert.equal(lintNoticeAccount(account(), withNotice({})).length, 1, 'trusted by login when there are no ids')
  })

  it('is silent for an App\'s bot, for an account the configuration no longer trusts, for no record, and for a team with no notices', () => {
    assert.deepEqual(lintNoticeAccount(account({ type: 'Bot' }), withNotice({ ids: [100] })), [])
    assert.deepEqual(lintNoticeAccount(account(), withNotice({ ids: [555] })), [], 'the id of the bot was set, and the old account is no longer the one trusted')
    assert.deepEqual(lintNoticeAccount(account({ login: 'someone-else' }), withNotice({})), [])
    assert.deepEqual(lintNoticeAccount(null, withNotice({})), [])
    assert.deepEqual(lintNoticeAccount(account(), base), [])
  })

  it('is read from what the reading of the notices kept, for the findings of the team', () => {
    const p = paths(mkdtempSync(join(tmpdir(), 'scrum-notice-account-ctx-')))
    writeJson(p.noticeState, { at: NOW.toISOString(), repos: {}, account: account() })
    const found = lintAll(loadContext(p, withNotice({ ids: [100] }), NOW, fakePorts().sessions)).active.filter((one) => one.rule === 'M-NOTICE-ACCOUNT')
    assert.equal(found.length, 1)
  })

  it('is part of the findings of the team', () => {
    const run = (noticeAccount: NoticeAccount | null) => lintAll({ snapshot: snapshot([]), members: [], acks: [], config: withNotice({ ids: [100] }), now: NOW, noticeAccount }).active.filter((one) => one.rule === 'M-NOTICE-ACCOUNT')
    assert.equal(run(account()).length, 1)
    assert.equal(run(account({ type: 'Bot' })).length, 0)
  })
})
