import { beforeEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseConfig, type Config } from '../src/config.ts'
import { passCommand } from '../src/readergate/pass-command.ts'
import { paths, type Paths } from '../src/store.ts'
import type { PullNow } from '../src/ports/index.ts'
import { fakePorts } from './fake-ports.ts'
import { config as base, NOW } from './helpers.ts'

const HEAD = 'a4a0f17116b55718bf5f784171cd35f027f0e918'
const OTHER = 'b4a0f17116b55718bf5f784171cd35f027f0e918'
const gated: Config = parseConfig({ ...base, readerGate: { repos: ['example-org/app'], readers: ['ReviewerTwo'] } }) as Config

let dir: string
let p: Paths
let posted: string[]

/** The ports of a pull request that is at `pull`, whose comments `hasPass` answers for. */
function ports(pull: PullNow | null = { state: 'open', headSha: HEAD }, hasPass: boolean | null = false, failPost = false) {
  const unused = fakePorts()
  return {
    ...unused,
    readerGate: { ...unused.readerGate, hasPass: () => hasPass },
    passPoster: {
      pull: () => pull,
      post: (repo: string, number: number, body: string) => {
        if (failPost) throw new Error('gh failed')
        posted.push(`${repo}#${number}\n${body}`)
      },
    },
  }
}
/** The ports of a pull request that reads as each of `pulls` in turn (the last one for every read after), as a push or a close between two reads makes it. */
function portsReading(...pulls: (PullNow | null)[]) {
  const reads = [...pulls]
  const on = ports()
  return { ...on, passPoster: { ...on.passPoster, pull: () => (reads.length > 1 ? reads.shift() : reads[0]) ?? null } }
}
const verdict = (text: string, name = 'verdict.md'): string => {
  const path = join(dir, name)
  writeFileSync(path, text)
  return path
}
const post = (file: string, on = ports(), config: Config = gated, words: string[] = ['post', 'app#7']) => passCommand(p, config, on, words, { file }, NOW)
const line = `PASS (ReviewerTwo) at ${HEAD}`

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'scrum-pass-post-'))
  p = paths(join(dir, 'state'))
  mkdirSync(join(dir, 'state', 'cache'), { recursive: true })
  posted = []
})

describe('scrum pass post', () => {
  it('posts the PASS line and one line saying where it came from, and nothing else of the file', () => {
    assert.match(post(verdict(`${line}\nsummary that stays in the file\nmore\n`)), /^example-org\/app#7: posted the PASS of ReviewerTwo for a4a0f1711/)
    assert.deepEqual(posted, [`example-org/app#7\n${line}\n\nPosted from the reviewer's verdict file by scrum pass post.`])
    const log = JSON.parse(readFileSync(p.passPosts, 'utf8').trim()) as Record<string, unknown>
    assert.deepEqual([log.repo, log.number, log.reviewer, log.sha, log.at], ['example-org/app', 7, 'ReviewerTwo', HEAD, NOW.toISOString()])
  })

  it('posts nothing for a first line that is not a whole PASS line, or a file that is not a plain file', () => {
    for (const text of ['FAIL (ReviewerTwo) at ' + HEAD, `PASS (ReviewerTwo) at ${HEAD.slice(0, 12)}`, `PASS (ReviewerTwo) at ${HEAD} extra`, `\n${line}`, '', `pass (ReviewerTwo) at ${HEAD}`]) {
      assert.match(post(verdict(text)), /^not posted: the first line of the file is not/, JSON.stringify(text))
    }
    assert.match(post(join(dir, 'missing.md')), /cannot be read/)
    assert.match(post(dir), /not a regular file/)
    const link = join(dir, 'link.md')
    symlinkSync(verdict(line, 'real.md'), link)
    assert.match(post(link), /not a regular file/)
    assert.deepEqual(posted, [])
  })

  it('posts nothing when the head moved, the pull request is not open, or it cannot be read', () => {
    assert.match(post(verdict(line), ports({ state: 'open', headSha: OTHER })), /^not posted: the PASS is for a4a0f1711.*, the pull request's head is b4a0f1711/)
    assert.match(post(verdict(line), ports({ state: 'merged', headSha: HEAD })), /^not posted: example-org\/app#7 is merged/)
    assert.match(post(verdict(line), ports({ state: 'closed', headSha: HEAD })), /is closed/)
    assert.match(post(verdict(line), ports(null)), /cannot be read/)
    assert.deepEqual(posted, [])
  })

  it('posts nothing when the head moves, or the pull request closes, between the first read and the post', () => {
    assert.match(post(verdict(line), portsReading({ state: 'open', headSha: HEAD }, { state: 'open', headSha: OTHER })), /^not posted: example-org\/app#7 changed while it was read/)
    assert.match(post(verdict(line), portsReading({ state: 'open', headSha: HEAD }, { state: 'closed', headSha: HEAD })), /changed while it was read/)
    assert.match(post(verdict(line), portsReading({ state: 'open', headSha: HEAD }, null)), /changed while it was read/)
    assert.deepEqual(posted, [])
    assert.match(post(verdict(line), portsReading({ state: 'open', headSha: HEAD })), /posted the PASS of ReviewerTwo/)
    assert.equal(posted.length, 1)
  })

  it('posts nothing for a reviewer who is no configured reader (in any case it is written), or a repository outside readerGate', () => {
    assert.match(post(verdict(`PASS (Stranger) at ${HEAD}`)), /^not posted: Stranger is not one of readerGate\.readers/)
    assert.match(post(verdict(`PASS (reviewertwo) at ${HEAD}`)), /^example-org\/app#7: posted/)
    assert.match(post(verdict(line), ports(), parseConfig({ ...base, readerGate: { repos: ['example-org/tools'], readers: ['ReviewerTwo'] } }) as Config), /^not posted: example-org\/app is not one of readerGate\.repos/)
    assert.match(post(verdict(line), ports(), base), /^not posted: this team has no readerGate section/)
  })

  it('posts a PASS for a head once: a comment that says it already stands, or cannot be read, stops it', () => {
    assert.match(post(verdict(line), ports(undefined, true)), /^not posted: example-org\/app#7 has a PASS for a4a0f17116b5 already/)
    assert.match(post(verdict(line), ports(undefined, null)), /the comments of example-org\/app#7 cannot be read/)
    assert.deepEqual(posted, [])
    assert.match(post(verdict(line)), /posted the PASS/)
  })

  it('does not post while another post holds the log', () => {
    writeFileSync(`${p.passPosts}.lock`, String(process.ppid))
    assert.match(post(verdict(line)), /^not posted: another post of example-org\/app#7 is running/)
    assert.deepEqual(posted, [])
  })

  it('says why when the comment cannot be posted, and logs nothing then', () => {
    assert.match(post(verdict(line), ports(undefined, false, true)), /^not posted: gh failed/)
    assert.throws(() => readFileSync(p.passPosts, 'utf8'))
  })

  it('names the usage for a call without a file or a pull request, and does not post', () => {
    assert.match(passCommand(p, gated, ports(), ['post', 'app#7'], {}, NOW), /^usage: scrum pass post/)
    assert.match(passCommand(p, gated, ports(), ['post', 'nowhere#7'], { file: verdict(line) }, NOW), /one of the team's repositories/)
    assert.match(passCommand(p, gated, ports(), ['list'], { file: verdict(line) }, NOW), /^usage:/)
    assert.deepEqual(posted, [])
  })
})
