import { after, before, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gitWorktrees } from '../src/adapters/git/worktrees.ts'
import { checksOf, githubTicketSource } from '../src/adapters/github/tickets.ts'
import { realRun } from '../src/adapters/run.ts'
import type { PullRequestRead } from '../src/ports/index.ts'

describe('tickets through gh', () => {
  const issue = JSON.stringify({ title: 'Speed up the list', body: 'It is slow.', state: 'OPEN', comments: [{ body: 'Try the cache.', createdAt: '2026-12-01T00:00:00Z', url: 'https://x/1', authorAssociation: 'COLLABORATOR' }, { body: 'No relation given.', createdAt: '2026-12-02T00:00:00Z' }, { body: 3 }], labels: [{ name: 'area:billing' }, { id: 4 }] })
  const gh = (answers: Record<string, string>) => (args: readonly string[]): string => {
    const key = `${args[0]} ${args[1]}`
    if (answers[key] === undefined) throw new Error(`gh: no stand-in for ${args.join(' ')}`)
    return answers[key]
  }

  it('reads the ticket: title, body, state, its comments in order, its labels, and the repository\'s default branch', () => {
    const source = githubTicketSource(gh({ 'issue view': issue, 'api repos/acme/app/issues/42': 'MEMBER\n', 'api repos/acme/app': 'main\n' }))
    assert.deepEqual(source.read('acme/app', 42), { title: 'Speed up the list', body: 'It is slow.', isOpen: true, authorAssociation: 'MEMBER', comments: [{ body: 'Try the cache.', createdAt: '2026-12-01T00:00:00Z', url: 'https://x/1', authorAssociation: 'COLLABORATOR' }, { body: 'No relation given.', createdAt: '2026-12-02T00:00:00Z', authorAssociation: '' }], defaultBranch: 'main', labels: ['area:billing'] })
  })

  it('asks gh for exactly the fields it has: the issue\'s own association from the REST API, the comments\' from `issue view`', () => {
    const calls: (readonly string[])[] = []
    const run = (args: readonly string[]): string => {
      calls.push(args)
      return args[0] === 'issue' ? issue : args[1] === 'repos/acme/app' ? 'main\n' : 'OWNER\n'
    }
    githubTicketSource(run).read('acme/app', 42)
    assert.deepEqual([...calls], [
      ['issue', 'view', '42', '-R', 'acme/app', '--json', 'title,body,state,comments,labels'],
      ['api', 'repos/acme/app/issues/42', '--jq', '.author_association'],
      ['api', 'repos/acme/app', '--jq', '.default_branch'],
    ])
    assert.equal(calls.some((call) => call[0] === 'repo'), false, 'the default branch is read through REST, which spends no GraphQL points')
    calls.length = 0
    githubTicketSource((args) => {
      calls.push(args)
      return '[]'
    }).pullRequestOf('acme/app', 'ticket/app-42')
    assert.deepEqual([...calls], [['pr', 'list', '-R', 'acme/app', '--head', 'ticket/app-42', '--state', 'all', '--limit', '1', '--json', 'number,state,labels,statusCheckRollup,comments,headRefOid,body']])
  })

  it('reads the head commit of the pull request when the tracker gives it, and leaves it out when it does not', () => {
    const read = (item: Record<string, unknown>) => githubTicketSource(gh({ 'pr list': JSON.stringify([{ number: 1, state: 'MERGED', ...item }]) })).pullRequestOf('a/b', 'x') as PullRequestRead
    assert.equal(read({ headRefOid: 'abc123' }).headSha, 'abc123')
    for (const headRefOid of [undefined, '', 5]) assert.equal('headSha' in read({ headRefOid }), false)
  })

  it('cannot read a ticket the tracker does not answer for, or an answer of another shape', () => {
    assert.equal(githubTicketSource(gh({})).read('acme/app', 42), null)
    assert.equal(githubTicketSource(gh({ 'issue view': '{"body":"x"}', 'api repos/acme/app': 'main' })).read('acme/app', 42), null)
    assert.equal(githubTicketSource(gh({ 'issue view': 'not json', 'api repos/acme/app': 'main' })).read('acme/app', 42), null)
  })

  it('reads the pull request of a branch: its state, its labels and the result of each check', () => {
    const list = JSON.stringify([{ number: 9, state: 'OPEN', labels: [{ name: 'merge-ready' }, { name: 'x' }], statusCheckRollup: [
      { name: 'pr-result', status: 'COMPLETED', conclusion: 'SUCCESS' }, { name: 'lint', status: 'IN_PROGRESS', conclusion: '' }, { name: 'rust', status: 'COMPLETED', conclusion: 'FAILURE' }, { context: 'legacy', state: 'PENDING' },
    ] }])
    assert.deepEqual(githubTicketSource(gh({ 'pr list': list })).pullRequestOf('acme/app', 'app-42'), { number: 9, state: 'open', labels: ['merge-ready', 'x'], checks: { 'pr-result': 'success', lint: 'pending', rust: 'failure', legacy: 'pending' }, comments: [] })
    const withComments = JSON.stringify([{ number: 9, state: 'OPEN', labels: [], comments: [{ body: 'first', author: { login: 'alice' } }, { body: 'The branch conflicts.', author: { login: 'merge-daemon' } }, { body: 'no author' }, { author: { login: 'x' } }] }])
    assert.deepEqual((githubTicketSource(gh({ 'pr list': withComments })).pullRequestOf('acme/app', 'app-42') as PullRequestRead).comments, [{ author: 'alice', body: 'first' }, { author: 'merge-daemon', body: 'The branch conflicts.' }, { author: '', body: 'no author' }])
    const worded = JSON.stringify([{ number: 9, state: 'OPEN', labels: [], body: 'Why: one file.\n\nPart of #42' }])
    assert.equal((githubTicketSource(gh({ 'pr list': worded })).pullRequestOf('acme/app', 'app-42') as PullRequestRead).body, 'Why: one file.\n\nPart of #42')
    assert.equal((githubTicketSource(gh({ 'pr list': JSON.stringify([{ number: 9, state: 'OPEN', labels: [] }]) })).pullRequestOf('acme/app', 'app-42') as PullRequestRead).body, undefined)
    for (const [raw, state] of [['MERGED', 'merged'], ['CLOSED', 'closed']] as const) assert.equal((githubTicketSource(gh({ 'pr list': JSON.stringify([{ number: 1, state: raw }]) })).pullRequestOf('a/b', 'x') as { state: string }).state, state)
  })

  it('says there is none for a branch without a pull request, and null when it cannot read', () => {
    assert.equal(githubTicketSource(gh({ 'pr list': '[]' })).pullRequestOf('a/b', 'x'), 'none')
    assert.equal(githubTicketSource(gh({})).pullRequestOf('a/b', 'x'), null)
    assert.equal(githubTicketSource(gh({ 'pr list': '[{"number":1,"state":"WEIRD"}]' })).pullRequestOf('a/b', 'x'), null)
  })

  it('keeps the last result of a check name that was reported twice, and ignores what is not a list', () => {
    assert.deepEqual(checksOf([{ name: 'a', status: 'COMPLETED', conclusion: 'FAILURE' }, { name: 'a', status: 'COMPLETED', conclusion: 'SUCCESS' }]), { a: 'success' })
    assert.deepEqual(checksOf(null), {})
  })
})

describe('worktrees through git', () => {
  const work = mkdtempSync(join(tmpdir(), 'scrum-worktrees-'))
  const repo = join(work, 'app')
  const git = (cwd: string, ...args: string[]) => spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8' })
  const before_ = { ...process.env }
  const worktrees = gitWorktrees(realRun)

  before(() => {
    // No user configuration: a commit here is not signed, and no hook of the user's runs.
    process.env.GIT_CONFIG_GLOBAL = '/dev/null'
    process.env.GIT_CONFIG_SYSTEM = '/dev/null'
    spawnSync('git', ['init', '-q', '-b', 'main', repo])
    git(repo, 'config', 'user.email', 'a@b.c')
    git(repo, 'config', 'user.name', 't')
    writeFileSync(join(repo, 'a.txt'), '1')
    git(repo, 'add', '.')
    git(repo, 'commit', '-qm', 'init')
  })
  after(() => {
    for (const key of ['GIT_CONFIG_GLOBAL', 'GIT_CONFIG_SYSTEM']) {
      if (before_[key] === undefined) delete process.env[key]
      else process.env[key] = before_[key]
    }
    rmSync(work, { recursive: true, force: true })
  })

  it('makes a worktree on a new branch from the base, and one on a branch that exists', () => {
    const dir = join(work, 'wt', 'app-1')
    worktrees.add({ repoPath: repo, dir, branch: 'app-1', base: 'main' })
    assert.equal(git(dir, 'rev-parse', '--abbrev-ref', 'HEAD').stdout.trim(), 'app-1')
    worktrees.remove(repo, dir)
    assert.equal(existsSync(dir), false)
    worktrees.add({ repoPath: repo, dir, branch: 'app-1', base: 'main' })
    assert.equal(git(dir, 'rev-parse', '--abbrev-ref', 'HEAD').stdout.trim(), 'app-1')
    worktrees.remove(repo, dir)
  })

  it('refuses to make a worktree from a base that is not there', () => {
    assert.throws(() => worktrees.add({ repoPath: repo, dir: join(work, 'wt', 'x'), branch: 'x', base: 'nope' }), /worktree add/)
  })

  it('says a worktree with a change, or with a branch that was never pushed, holds unfinished work, and removes only one that does not', () => {
    const dir = join(work, 'wt', 'app-2')
    worktrees.add({ repoPath: repo, dir, branch: 'app-2', base: 'main' })
    assert.equal(worktrees.state(dir), 'unfinished')
    writeFileSync(join(dir, 'b.txt'), '2')
    assert.equal(worktrees.state(dir), 'unfinished')
    assert.throws(() => worktrees.remove(repo, dir), /worktree remove/)
    assert.equal(existsSync(dir), true)
    assert.equal(worktrees.state(join(work, 'not-there')), null)
  })
})
