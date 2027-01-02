import { beforeEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readdirSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { isAuthRefusal, lintAuthRefusals, noteAuthRefusal, readAuthRefusals } from '../src/team/auth-refusal.ts'
import { MOST_NOTES } from '../src/team/drop-folder.ts'
import { NOW } from './helpers.ts'

let dir: string
const identity = { sessionId: 'sid-1', name: 'app-42', pid: process.pid }
const at = (minutes: number): Date => new Date(NOW.getTime() + minutes * 60_000)
const refused = { error: 'authentication_failed' }

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'scrum-auth-'))
})

describe('an authentication refusal', () => {
  it('is a turn that ended with the error authentication_failed, and no other ending', () => {
    assert.equal(isAuthRefusal('StopFailure', refused), true)
    assert.equal(isAuthRefusal('StopFailure', { error: 'rate_limit' }), false)
    assert.equal(isAuthRefusal('Stop', refused), false)
    assert.equal(isAuthRefusal('StopFailure', {}), false)
  })

  it('is noted with the session, the time and the login', () => {
    noteAuthRefusal(dir, identity, 'StopFailure', refused, '~/.claude-b', NOW)
    assert.deepEqual(readAuthRefusals(dir, NOW), [{ sessionId: 'sid-1', name: 'app-42', pid: process.pid, at: NOW.toISOString(), login: '~/.claude-b' }])
  })

  it('is forgotten when the session works again: its next prompt or tool, a new start, the end of the session', () => {
    for (const again of ['UserPromptSubmit', 'PostToolUse', 'SessionStart', 'SessionEnd']) {
      noteAuthRefusal(dir, identity, 'StopFailure', refused, '~/.claude-b', NOW)
      assert.equal(readAuthRefusals(dir, NOW).length, 1, `${again}: noted`)
      noteAuthRefusal(dir, identity, again, {}, '~/.claude-b', at(1))
      assert.deepEqual(readAuthRefusals(dir, NOW), [], `${again}: forgotten`)
    }
  })

  it('stays through events that are not signs of work, and a refusal for a rate limit is not noted', () => {
    noteAuthRefusal(dir, identity, 'StopFailure', refused, '~/.claude-b', NOW)
    noteAuthRefusal(dir, identity, 'Notification', { notification_type: 'idle_prompt' }, '~/.claude-b', at(1))
    noteAuthRefusal(dir, identity, 'PreToolUse', { tool_name: 'Bash' }, '~/.claude-b', at(1))
    assert.equal(readAuthRefusals(dir, NOW).length, 1)
    noteAuthRefusal(dir, { ...identity, sessionId: 'sid-2' }, 'StopFailure', { error: 'rate_limit' }, '~/.claude-b', NOW)
    assert.equal(readAuthRefusals(dir, NOW).length, 1)
  })

  it('leaves the note of another name alone: a call that names the same session id neither removes nor overwrites it', () => {
    noteAuthRefusal(dir, identity, 'StopFailure', refused, '~/.claude-b', NOW)
    const other = { ...identity, name: 'app-43' }
    noteAuthRefusal(dir, other, 'UserPromptSubmit', {}, '~/.claude-c', at(1))
    noteAuthRefusal(dir, other, 'StopFailure', refused, '~/.claude-c', at(1))
    assert.deepEqual(readAuthRefusals(dir, NOW).map((one) => `${one.name} ${one.login}`), ['app-42 ~/.claude-b'])
    noteAuthRefusal(dir, identity, 'UserPromptSubmit', {}, '~/.claude-b', at(2))
    assert.deepEqual(readAuthRefusals(dir, NOW), [])
  })

  it('makes no file for a session that was not refused', () => {
    noteAuthRefusal(dir, identity, 'UserPromptSubmit', {}, '~/.claude-b', NOW)
    assert.deepEqual(readdirSync(dir), [])
  })

  it('lets a session whose process is gone drop out, and one whose process is not known stay for six hours', () => {
    noteAuthRefusal(dir, { ...identity, pid: 2 ** 22 + 99999 }, 'StopFailure', refused, '~/.claude-b', NOW)
    assert.deepEqual(readAuthRefusals(dir, NOW), [])
    noteAuthRefusal(dir, { ...identity, sessionId: 'sid-2', pid: null }, 'StopFailure', refused, '~/.claude-b', NOW)
    assert.equal(readAuthRefusals(dir, at(5 * 60)).length, 1)
    assert.deepEqual(readAuthRefusals(dir, at(7 * 60)), [])
  })

  it('is a high finding at once, naming the session and the login, and one for each refusal', () => {
    noteAuthRefusal(dir, identity, 'StopFailure', refused, '~/.claude-b', NOW)
    const findings = lintAuthRefusals(readAuthRefusals(dir, NOW), at(3))
    assert.deepEqual(findings.map((one) => `${one.rule} ${one.severity} ${one.subject}`), ['M-AUTH-REFUSED high app-42'])
    assert.equal(findings[0]?.message, 'app-42 was refused its login (~/.claude-b) 3 minutes ago and waits at its prompt: the login has expired and the session cannot renew it')
    const later = lintAuthRefusals([{ ...(readAuthRefusals(dir, NOW)[0] as never as { sessionId: string; name: string; pid: null; at: string; login: string }), at: at(30).toISOString() }], at(33))
    assert.notEqual(later[0]?.key, findings[0]?.key, 'a new refusal is not silenced by the acknowledgement of the last')
  })

  it('shows a hidden character of the login as a question mark and keeps at most 100 characters', () => {
    noteAuthRefusal(dir, identity, 'StopFailure', refused, `~/.claude-\u202eb${'x'.repeat(200)}`, NOW)
    const login = readAuthRefusals(dir, NOW)[0]?.login ?? ''
    assert.equal(login.length, 100)
    assert.equal(login.startsWith('~/.claude-?b'), true)
  })
})

describe('the note of a session that works again', () => {
  it('leaves no file behind to take a place in the folder', () => {
    const dir = mkdtempSync(join(tmpdir(), 'scrum-refusal-gone-'))
    const identity = { sessionId: 'sid-1', name: 'app-42', pid: process.pid }
    noteAuthRefusal(dir, identity, 'StopFailure', { error: 'authentication_failed' }, '~/.claude-b', NOW)
    noteAuthRefusal(dir, identity, 'PostToolUse', {}, '~/.claude-b', NOW)
    assert.deepEqual(readdirSync(dir), [])
  })
})

describe('a drop folder of refusals that holds more than one reading takes', () => {
  const note = (sessionId: string): string => JSON.stringify({ sessionId, name: 'app-42', pid: process.pid, at: NOW.toISOString(), login: '~/.claude-b' })
  const names = new Set(['app-42'])
  const put = (dir: string, file: string, text: string, at: number): void => {
    writeFileSync(join(dir, file), text)
    utimesSync(join(dir, file), at, at)
  }
  /** A folder with one note in use and, on both sides of it in time, more unused ones than a reading takes from either end */
  function filled(): string {
    const dir = mkdtempSync(join(tmpdir(), 'scrum-refusal-drop-'))
    for (let n = 0; n < 400; n += 1) put(dir, `older-${n}.json`, '{}', 500)
    put(dir, 'real.json', note('sid-real'), 1000)
    for (let n = 0; n < 400; n += 1) put(dir, `newer-${n}.json`, '{}', 2000)
    return dir
  }
  const read = (dir: string, owned?: (text: string) => void): readonly string[] => readAuthRefusals(dir, NOW, true, names, undefined, -2, undefined, owned).map((one) => one.sessionId)

  it('reads the ones that wait at the next reading, since the unused ones it took are removed', () => {
    const dir = filled()
    assert.deepEqual(read(dir, () => undefined), [])
    assert.deepEqual(read(dir, () => undefined), ['sid-real'])
  })

  it('lets a waiting one be read when what is ahead of it is older notes of one name, of which only the latest stays', () => {
    const dir = mkdtempSync(join(tmpdir(), 'scrum-refusal-drop-'))
    for (let n = 0; n < 400; n += 1) put(dir, `before-${n}.json`, note(`sid-a${n}`), 500)
    put(dir, 'other.json', note('sid-other').replace('app-42', 'app-43'), 1000)
    for (let n = 0; n < 400; n += 1) put(dir, `after-${n}.json`, note(`sid-b${n}`), 2000)
    const both = new Set(['app-42', 'app-43'])
    const names = (): readonly string[] => [...new Set(readAuthRefusals(dir, NOW, true, both, undefined, -2, undefined, () => undefined).map((one) => one.name))].toSorted()
    assert.deepEqual(names(), ['app-42'])
    assert.deepEqual(names(), ['app-42', 'app-43'])
  })

  it('reads an old one in use within a fixed number of readings, however many new ones arrive before each', () => {
    const dir = mkdtempSync(join(tmpdir(), 'scrum-refusal-drop-'))
    for (let n = 0; n < 600; n += 1) put(dir, `older-${n}.json`, '{}', 500)
    put(dir, 'real.json', note('sid-real'), 1000)
    const readings = [1, 2, 3, 4].map((round) => {
      for (let n = 0; n < MOST_NOTES; n += 1) put(dir, `new-${round}-${n}.json`, '{}', 2000 + round)
      return read(dir, () => undefined)
    })
    assert.deepEqual(readings.slice(2), [['sid-real'], ['sid-real']])
  })

  it('removes nothing for a reader whose folder it is not', () => {
    const dir = filled()
    read(dir)
    assert.equal(readdirSync(dir).length, 801)
  })
})
