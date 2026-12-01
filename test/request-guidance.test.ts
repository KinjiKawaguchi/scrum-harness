import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { EXPLANATION_GUIDE, EXPLANATION_POINTS, NO_EXPLANATION_NOTE } from '../src/requests/guidance.ts'
import { REQUEST_USAGE, requestCli, requestCommand } from '../src/requests/command.ts'
import { parseExplanation } from '../src/requests/explanation.ts'
import { paths } from '../src/store.ts'
import { NOW } from './helpers.ts'

const POINTS_FILE = new URL('./fixtures/agency/explanation-points.txt', import.meta.url)
const lock = readFileSync(new URL('../contract/agency.lock', import.meta.url), 'utf8')
const CLI = join(import.meta.dirname, '..', 'src', 'cli.ts')
const dir = () => paths(mkdtempSync(join(tmpdir(), 'scrum-guidance-')))
const filed = { title: 'Which port?', context: 'The tests need a free port.' }
const explained = { ...filed, context: '', explanation: { summary: 'Use port 4100?', background: { about: 'The tests need one.', whyNow: 'The build waits.', ifNobodyDecides: 'It stays red.' }, parts: [] } }

describe("the seven points that scrum request quotes, and the node's", () => {
  it("are the words of the ask_owner description in Agency's source: the copy that scripts/agency-contract.sh cut out of it", () => {
    assert.equal(`${EXPLANATION_POINTS}\n`, readFileSync(POINTS_FILE, 'utf8'))
    assert.ok(EXPLANATION_POINTS.startsWith('To let the person decide'))
    assert.ok(EXPLANATION_POINTS.endsWith('naming it.'))
    for (const number of [1, 2, 3, 4, 5, 6, 7]) assert.ok(EXPLANATION_POINTS.includes(` ${number}. `), `point ${number}`)
  })

  it('are the copy recorded in contract/agency.lock (the same hash as scripts/agency-contract.sh)', () => {
    assert.equal(createHash('sha256').update(readFileSync(POINTS_FILE)).digest('hex'), /^guidance=(.+)$/m.exec(lock)?.[1])
  })

  it('are in the usage of scrum request, whole', () => {
    assert.ok(REQUEST_USAGE.includes(EXPLANATION_POINTS))
    const answer = requestCommand(dir(), [], {}, '', NOW)
    assert.equal(answer, REQUEST_USAGE)
  })
})

describe('a request filed without an explanation', () => {
  it('is filed as it is, and the answer says how to write one: its first line is still the id', () => {
    const p = dir()
    const answer = requestCli(p, ['add'], { from: 'SWE1' }, JSON.stringify(filed), NOW)
    const [first, second, ...rest] = answer.split('\n')
    assert.match(first ?? '', /^added: r-\d{8}-\d{6}-[a-z0-9]{4}$/)
    assert.equal(second, NO_EXPLANATION_NOTE)
    assert.deepEqual(rest, [])
    assert.ok(NO_EXPLANATION_NOTE.includes(EXPLANATION_GUIDE))
    assert.match(requestCommand(p, ['list'], {}, '', NOW), /Which port\?/)
  })

  it('has a note whose example is an explanation that the harness takes once the words are filled in', () => {
    const example = /"explanation":(\{.*\}) in the JSON/.exec(NO_EXPLANATION_NOTE)?.[1] ?? ''
    const parsed = parseExplanation(JSON.parse(example))
    assert.equal(parsed.ok, true, parsed.ok ? '' : parsed.message)
  })

  it('is not followed by the note when it has an explanation, or when it was refused, or for the other commands', () => {
    const p = dir()
    const answer = requestCli(p, ['add'], { from: 'SWE1' }, JSON.stringify(explained), NOW)
    assert.match(answer, /^added: r-[\d-]+-[a-z0-9]{4}$/)
    assert.doesNotMatch(requestCli(p, ['add'], { from: 'SWE1' }, '{"title":""}', NOW), /note:/)
    assert.doesNotMatch(requestCli(p, ['add'], {}, JSON.stringify(filed), NOW), /note:/)
    assert.doesNotMatch(requestCli(p, ['list'], {}, '', NOW), /note:/)
  })

  it('does not add the note to the answer that other code reads the request id from', () => {
    assert.match(requestCommand(dir(), ['add'], { from: 'SWE1' }, JSON.stringify(filed), NOW), /^added: [^\n]+$/)
  })

  it('shows the note on the command line, where the agent reads it', () => {
    const home = mkdtempSync(join(tmpdir(), 'scrum-guidance-home-'))
    const env = { PATH: process.env.PATH ?? '', HOME: home, SCRUM_STATE_DIR: mkdtempSync(join(tmpdir(), 'scrum-guidance-state-')), SCRUM_SHARED_DIR: 'off', CLAUDE_CONFIG_DIR: join(home, '.claude') }
    const run = (input: unknown) => spawnSync(process.execPath, ['--no-warnings', CLI, 'request', 'add', '--from', 'SWE1'], { env, encoding: 'utf8', timeout: 20_000, input: JSON.stringify(input) })
    const plain = run(filed)
    assert.equal(plain.status, 0, plain.stderr)
    assert.match(plain.stdout, /^added: r-[\d-]+-[a-z0-9]{4}\nnote: no explanation was given\./)
    assert.doesNotMatch(run(explained).stdout, /note:/)
  })
})
