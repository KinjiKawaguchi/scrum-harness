import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { githubPassPoster } from '../src/adapters/github/pass-post.ts'

describe('the GitHub pass poster', () => {
  it('reads the state and the head of a pull request through the REST interface, and says merged for a merged one', () => {
    const calls: (readonly string[])[] = []
    const answer = (body: object) => (args: readonly string[]) => (calls.push(args), JSON.stringify(body))
    assert.deepEqual(githubPassPoster(answer({ state: 'open', head: { sha: 'a'.repeat(40) } })).pull('acme/app', 7), { state: 'open', headSha: 'a'.repeat(40) })
    assert.deepEqual(calls[0], ['api', 'repos/acme/app/pulls/7'])
    assert.equal(githubPassPoster(answer({ state: 'closed', merged: true, head: { sha: 'b'.repeat(40) } })).pull('acme/app', 7)?.state, 'merged')
    assert.equal(githubPassPoster(answer({ state: 'closed', head: { sha: 'b'.repeat(40) } })).pull('acme/app', 7)?.state, 'closed')
  })

  it('fails to null for an answer it cannot use or a read that fails', () => {
    assert.equal(githubPassPoster(() => '{"state":"open"}').pull('acme/app', 7), null)
    assert.equal(githubPassPoster(() => 'not json').pull('acme/app', 7), null)
    assert.equal(githubPassPoster(() => { throw new Error('offline') }).pull('acme/app', 7), null)
  })

  it('posts the body as data with -f, so that a body that starts with @ is not read as a file', () => {
    const calls: (readonly string[])[] = []
    githubPassPoster((args) => (calls.push(args), '')).post('acme/app', 7, '@file\nbody')
    assert.deepEqual(calls, [['api', '-X', 'POST', 'repos/acme/app/issues/7/comments', '-f', 'body=@file\nbody']])
  })
})
