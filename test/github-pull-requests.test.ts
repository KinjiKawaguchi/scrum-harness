import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gh } from '../src/adapters/github/gh.ts'
import { checksOfPull, fetchPrBody } from '../src/adapters/github/pull-requests.ts'

function withFakeGh(script: string, run: () => void): void {
  const dir = mkdtempSync(join(tmpdir(), 'scrum-fake-gh-'))
  writeFileSync(join(dir, 'gh'), script)
  chmodSync(join(dir, 'gh'), 0o755)
  const saved = process.env.PATH
  process.env.PATH = `${dir}:${saved ?? ''}`
  try {
    run()
  } finally {
    process.env.PATH = saved
  }
}

describe('fetchPrBody', () => {
  it("reads the PR body by the number in the repository that was pointed at (-R); does not remap to defaultRepo or the config's repos", () => {
    const logFile = join(mkdtempSync(join(tmpdir(), 'scrum-gh-log-')), 'args.txt')
    withFakeGh(`#!/bin/sh\nfor a in "$@"; do printf '%s\\n' "$a"; done > '${logFile}'\necho 'first line of the body'\n`, () => {
      assert.equal(fetchPrBody(gh, 'tool#3', 'other-owner/tool'), 'first line of the body\n')
    })
    assert.deepEqual(readFileSync(logFile, 'utf8').trim().split('\n'), ['pr', 'view', '3', '-R', 'other-owner/tool', '--json', 'body', '--jq', '.body'])
  })

  it('null when gh fails (the merge guidance is simply not shown)', () => {
    withFakeGh('#!/bin/sh\nexit 1\n', () => {
      assert.equal(fetchPrBody(gh, 'tool#3', 'other-owner/tool'), null)
    })
  })
})

describe('checksOfPull', () => {
  const HEAD = 'a'.repeat(40)
  /** A gh that answers the two calls: the pull request, then the check runs of its head. Each call is kept. */
  const answering = (pull: string | Error, runs: string | Error, calls: string[] = []) => (args: readonly string[]): string => {
    calls.push(args[1] ?? '')
    const answer = (args[1] ?? '').includes('/pulls/') ? pull : runs
    if (answer instanceof Error) throw answer
    return answer
  }

  it('is running while a check has not completed, and finished when all have; two calls', () => {
    const calls: string[] = []
    assert.equal(checksOfPull(answering(`open ${HEAD}`, '5\t1', calls), 'example-org/app', 12), 'running')
    assert.deepEqual(calls, ['repos/example-org/app/pulls/12', `repos/example-org/app/commits/${HEAD}/check-runs?per_page=100`])
    assert.equal(checksOfPull(answering(`open ${HEAD}`, '5\t0'), 'example-org/app', 12), 'finished')
  })

  it('is running when no check has been created yet, and is not judged when there are more than one page of them', () => {
    assert.equal(checksOfPull(answering(`open ${HEAD}`, '0\t0'), 'example-org/app', 12), 'running')
    assert.equal(checksOfPull(answering(`open ${HEAD}`, '120\t0'), 'example-org/app', 12), null)
  })

  it('is finished, without a second call, for a pull request that is closed', () => {
    const calls: string[] = []
    assert.equal(checksOfPull(answering(`closed ${HEAD}`, new Error('not asked'), calls), 'example-org/app', 12), 'finished')
    assert.equal(calls.length, 1)
  })

  it('is null when a call fails or answers something that is not of the shape asked for', () => {
    assert.equal(checksOfPull(answering(new Error('HTTP 502'), '1\t0'), 'example-org/app', 12), null)
    assert.equal(checksOfPull(answering(`open ${HEAD}`, new Error('HTTP 403')), 'example-org/app', 12), null)
    assert.equal(checksOfPull(answering('open nothead', '1\t0'), 'example-org/app', 12), null)
    assert.equal(checksOfPull(answering(`open ${HEAD}`, 'x\ty'), 'example-org/app', 12), null)
  })
})
