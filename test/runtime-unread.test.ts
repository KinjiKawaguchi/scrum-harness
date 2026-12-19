import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { readRuntime } from '../src/agency-runtime/config.ts'
import { lintRuntimeUnread } from '../src/agency-runtime/unread-check.ts'
import { parseConfig } from '../src/config.ts'
import { config as base } from './helpers.ts'

const KEY = 'ZFj/TDvJm2JGH0aF8snybAUhRzXWFmLxBe1gsnG76nM='

describe('a runtime section that is written and not read', () => {
  it('says nothing for a section that is whole, or one that is not there', () => {
    assert.deepEqual(readRuntime(undefined).problems, [])
    assert.deepEqual(readRuntime({ label: 'App', utcOffset: '+09:00', activity: true, finishedEpicDays: 0, blockedReasons: { external: 'x' } }).problems, [])
    assert.deepEqual(readRuntime({}).problems, [])
  })

  it('names the field of the wrong shape that drops the whole section, and what it must be', () => {
    const cases: readonly (readonly [Record<string, unknown>, RegExp])[] = [
      [{ label: '' }, /^label is not a non-empty string, so the whole runtime section is ignored/],
      [{ label: 3 }, /^label is not a non-empty string/],
      [{ utcOffset: '+9:00' }, /^utcOffset is not an offset such as "\+09:00"/],
      [{ activity: 'yes' }, /^activity is not true or false/],
      [{ finishedEpicDays: 366 }, /^finishedEpicDays is not a whole number from 0 to 365/],
      [{ finishedEpicDays: 1.5 }, /^finishedEpicDays is not a whole number/],
      [{ blockedReasons: 'x' }, /^blockedReasons is not an object/],
      [{ blockedReasons: { waitingOnPrevious: '' } }, /^blockedReasons\.waitingOnPrevious is not a non-empty string/],
    ]
    for (const [section, expected] of cases) {
      const read = readRuntime({ ...section, talk: { enabled: true } })
      assert.equal(read.problems.length, 1, JSON.stringify(section))
      assert.match(read.problems[0] as string, expected, JSON.stringify(section))
      assert.equal(read.runtime, undefined, JSON.stringify(section))
    }
    assert.deepEqual(readRuntime({ label: '', nodeProof: { mode: 'require', key: KEY } }).runtime, { nodeProof: { mode: 'require', keys: [KEY] } })
  })

  it('names a talk or a createTicket that is not valid, and keeps the rest of the section', () => {
    const read = readRuntime({ label: 'App', talk: { enabled: true, rootKey: 'x' }, createTicket: { repo: 'nope' } })
    assert.equal(read.runtime?.label, 'App')
    assert.equal(read.runtime?.talk, undefined)
    assert.equal(read.runtime?.createTicket, undefined)
    assert.equal(read.problems.length, 2)
    assert.match(read.problems[0] as string, /^talk is not valid/)
    assert.match(read.problems[1] as string, /^createTicket is not \{ repo/)
  })

  it('says a section that is not an object is ignored', () => {
    for (const raw of ['x', 3, null, true]) assert.match(readRuntime(raw).problems[0] ?? '', /^runtime is not an object/, String(raw))
    assert.equal(readRuntime([]).problems.length, 0)
  })

  it('is one finding, of medium severity, that carries every sentence, and none when nothing is wrong', () => {
    const config = parseConfig({ ...base, runtime: { label: '', talk: { enabled: true } } })
    assert.ok(config !== null)
    assert.deepEqual(config.runtimeProblems, readRuntime({ label: '', talk: { enabled: true } }).problems)
    const found = lintRuntimeUnread(config)
    assert.equal(found.length, 1)
    assert.equal(found[0]?.rule, 'M-RUNTIME-UNREAD')
    assert.equal(found[0]?.severity, 'medium')
    assert.match(found[0]?.message ?? '', /label is not a non-empty string/)
    const fine = parseConfig({ ...base, runtime: { label: 'App' } })
    assert.deepEqual(lintRuntimeUnread(fine as NonNullable<typeof fine>), [])
  })
})
