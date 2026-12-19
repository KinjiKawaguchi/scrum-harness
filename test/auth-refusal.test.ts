import { beforeEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { isAuthRefusal, lintAuthRefusals, noteAuthRefusal, readAuthRefusals } from '../src/team/auth-refusal.ts'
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
