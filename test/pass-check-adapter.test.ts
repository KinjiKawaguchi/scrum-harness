import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { githubPassCheck } from '../src/adapters/github/pass-check.ts'

const SHA = 'a'.repeat(40)
const pullBody = { state: 'open', draft: false, head: { sha: SHA, repo: { full_name: 'Acme/App' } }, base: { ref: 'main', repo: { full_name: 'acme/app' } }, labels: [{ name: 'merge-ready' }, { name: 'x' }], body: 'Closes #5' }

describe('the GitHub pass check source', () => {
  it('reads a pull request through the REST interface: state, draft, whether its branch is in the same repository (in any case), head, labels and body', () => {
    const calls: (readonly string[])[] = []
    const source = githubPassCheck((args) => (calls.push(args), JSON.stringify(pullBody)))
    assert.deepEqual(source.pull('acme/app', 7), { state: 'open', isDraft: false, isSameRepo: true, headSha: SHA, baseRef: 'main', labels: ['merge-ready', 'x'], body: 'Closes #5' })
    assert.deepEqual(calls[0], ['api', 'repos/acme/app/pulls/7'])
    assert.equal(githubPassCheck(() => JSON.stringify({ ...pullBody, head: { sha: SHA, repo: { full_name: 'fork/app' } } })).pull('acme/app', 7)?.isSameRepo, false)
    assert.equal(githubPassCheck(() => JSON.stringify({ ...pullBody, head: { sha: SHA, repo: null } })).pull('acme/app', 7)?.isSameRepo, false)
    assert.equal(githubPassCheck(() => JSON.stringify({ ...pullBody, state: 'closed', merged: true })).pull('acme/app', 7)?.state, 'merged')
    assert.equal(githubPassCheck(() => JSON.stringify({ ...pullBody, draft: true })).pull('acme/app', 7)?.isDraft, true)
  })

  it('fails to null for an answer it cannot use or a read that fails', () => {
    for (const run of [() => 'not json', () => { throw new Error('offline') }]) {
      const source = githubPassCheck(run)
      assert.deepEqual([source.pull('a/b', 1), source.commits('a/b', 1), source.events('a/b', 1, 'merge-ready'), source.comments('a/b', 1), source.issueBody('a/b', 1)], [null, null, null, null, null])
    }
    assert.equal(githubPassCheck(() => '{"state":"open"}').pull('a/b', 1), null)
  })

  it('takes the label of an event in any case for the handoff label', () => {
    const lines = (...values: object[]) => values.map((value) => JSON.stringify(value)).join('\n')
    const source = githubPassCheck(() => lines({ event: 'labeled', label: 'Merge-Ready', at: '2026-12-21T10:05:00Z', actor: 'lead' }, { event: 'labeled', label: 'merge-ready-not', at: '2026-12-21T10:06:00Z', actor: 'lead' }))
    assert.deepEqual(source.events('acme/app', 7, 'merge-ready'), [{ kind: 'label', at: '2026-12-21T10:05:00Z', actor: 'lead' }])
    assert.deepEqual(source.events('acme/app', 7, 'MERGE-READY'), [{ kind: 'label', at: '2026-12-21T10:05:00Z', actor: 'lead' }])
  })

  it('reads the commits with the shas of their parents, the label and force-push events, the comments and an issue body', () => {
    const calls: (readonly string[])[] = []
    const lines = (...values: object[]) => values.map((value) => JSON.stringify(value)).join('\n')
    const answers: string[] = [lines({ sha: SHA, parents: ['c'.repeat(40)] }, { sha: 'b'.repeat(40), parents: [SHA, 'd'.repeat(40)] }), lines({ event: 'labeled', label: 'merge-ready', at: '2026-12-21T10:05:00Z', actor: 'lead' }, { event: 'labeled', label: 'other', at: '2026-12-21T10:06:00Z', actor: 'lead' }, { event: 'head_ref_force_pushed', label: '', at: '2026-12-21T10:07:00Z', actor: 'lead' }, { event: 'labeled', label: 'merge-ready', at: 'garbled', actor: 'lead' }), lines({ author: 'lead', at: '2026-12-21T10:00:00Z', body: 'go' }), JSON.stringify({ body: 'text' })]
    const source = githubPassCheck((args) => (calls.push(args), answers.shift() ?? ''))
    assert.deepEqual(source.commits('acme/app', 7), [{ sha: SHA, parents: ['c'.repeat(40)] }, { sha: 'b'.repeat(40), parents: [SHA, 'd'.repeat(40)] }])
    assert.deepEqual(source.events('acme/app', 7, 'merge-ready'), [{ kind: 'label', at: '2026-12-21T10:05:00Z', actor: 'lead' }, { kind: 'force', at: '2026-12-21T10:07:00Z', actor: 'lead' }])
    assert.deepEqual(source.comments('acme/app', 7), [{ author: 'lead', at: '2026-12-21T10:00:00Z', body: 'go' }])
    assert.equal(source.issueBody('acme/app', 5), 'text')
    assert.deepEqual(calls.map((args) => args[1]), ['repos/acme/app/pulls/7/commits?per_page=100', 'repos/acme/app/issues/7/events?per_page=100', 'repos/acme/app/issues/7/comments?per_page=100', 'repos/acme/app/issues/5'])
    assert.ok(calls.slice(0, 3).every((args) => args.includes('--paginate')))
  })

  it('asks whether a commit is on the base branch by comparing the branch to the commit: behind or identical is yes, ahead or diverged is no, anything else is not known', () => {
    const calls: (readonly string[])[] = []
    const answering = (status: string) => githubPassCheck((args) => (calls.push(args), `${status}\n`))
    for (const [status, expected] of [['behind', true], ['identical', true], ['ahead', false], ['diverged', false], ['', null], ['odd', null]] as const) assert.equal(answering(status).isOnBranch('acme/app', 'main', SHA), expected, status)
    assert.deepEqual(calls[0], ['api', `repos/acme/app/compare/main...${SHA}`, '--jq', '.status'])
    assert.equal(githubPassCheck(() => { throw new Error('offline') }).isOnBranch('acme/app', 'main', SHA), null)
    for (const [branch, sha] of [['--paginate', SHA], ['main', 'main'], ['main', SHA.slice(0, 12)], ['', SHA]]) assert.equal(answering('behind').isOnBranch('acme/app', branch as string, sha as string), null, `${branch} ${sha}`)
  })

  it('does not read a pull request whose base branch has an unsafe name', () => {
    assert.equal(githubPassCheck(() => JSON.stringify({ ...pullBody, base: { ref: '--paginate', repo: { full_name: 'acme/app' } } })).pull('acme/app', 7), null)
    assert.equal(githubPassCheck(() => JSON.stringify({ ...pullBody, base: { repo: { full_name: 'acme/app' } } })).pull('acme/app', 7), null)
  })
})
