import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import type { Config } from '../src/config.ts'
import { evaluateTicketPrompts } from '../src/tickets/prompt-alert.ts'
import type { TicketSession } from '../src/tickets/sessions.ts'
import { NOW } from './helpers.ts'

const config = (liveness?: object): Config => ({ launch: { tmuxSession: 't', members: {}, defaults: {}, ticket: { worktrees: '/w', repos: {}, agent: 'W', ...(liveness === undefined ? {} : { liveness }) } } }) as unknown as Config
const session = (waiting: TicketSession['waiting']): TicketSession => ({ name: 'app-42', ticket: { repo: 'app', number: 42 }, branch: 'ticket/app-42', base: 'main', worktree: '/w/app-42', startedAt: '2026-12-01T00:00:00Z', ...(waiting === undefined ? {} : { waiting }) })
const since = (minutes: number): string => new Date(NOW.getTime() - minutes * 60_000).toISOString()

describe('the owner notice of a session that waits at a question', () => {
  it('is made for a reported question after 30 minutes, with the finding\'s key, once an hour at most', () => {
    const [notice, ...rest] = evaluateTicketPrompts([session({ since: since(30), fingerprint: 'f', isReported: true })], config(), NOW).owner
    assert.equal(rest.length, 0)
    assert.equal(notice?.key, 'M-TICKET-PROMPT:app-42')
    assert.equal(notice?.throttle?.minutes, 60)
    assert.match(notice?.desktop?.body ?? '', /app#42.*30 min/)
  })

  it('is not made before the minutes, for a question that is not reported, or when no window waits', () => {
    assert.deepEqual(evaluateTicketPrompts([session({ since: since(29), fingerprint: 'f', isReported: true })], config(), NOW).owner, [])
    assert.deepEqual(evaluateTicketPrompts([session({ since: since(90), fingerprint: 'f' })], config(), NOW).owner, [])
    assert.deepEqual(evaluateTicketPrompts([session({ since: since(90), fingerprint: 'f', isAnswered: true })], config(), NOW).owner, [])
    assert.deepEqual(evaluateTicketPrompts([session(undefined)], config(), NOW).owner, [])
  })

  it('is not made for a team without ticket sessions, and is never a finding of its own', () => {
    const waiting = session({ since: since(90), fingerprint: 'f', isReported: true })
    assert.deepEqual(evaluateTicketPrompts([waiting], {} as Config, NOW).owner, [])
    assert.deepEqual(evaluateTicketPrompts([waiting], config(), NOW).findings, [])
  })

  it('takes the minutes from launch.ticket.liveness.ownerMinutes', () => {
    const waiting = session({ since: since(10), fingerprint: 'f', isReported: true })
    assert.equal(evaluateTicketPrompts([waiting], config({ ownerMinutes: 10 }), NOW).owner.length, 1)
    assert.equal(evaluateTicketPrompts([waiting], config({ ownerMinutes: 11 }), NOW).owner.length, 0)
  })
})
