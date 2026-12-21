import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Config } from '../src/config.ts'
import { productOf } from '../src/hooks/product.ts'
import { paths } from '../src/store.ts'
import { saveTicketSessions } from '../src/tickets/sessions.ts'
import { config as base, NOW } from './helpers.ts'

const ticket = { worktrees: '/w', repos: {}, agent: 'AppWorker', branchPrefix: 'ticket/', daemonLogins: [], maxSessions: 4, handoffLabel: 'merge-ready', requiredChecks: [] } as never

const configOf = (members: Record<string, { product: 'codex' | 'claude-code' }>, defaults: { product?: 'codex' | 'claude-code' } = {}): Config =>
  ({ ...base, launch: { tmuxSession: 't', defaults, members, ignoreWindows: [], ticket } }) as Config

describe('the product a hook takes a session to run', () => {
  const record = (name: string, member?: string) => ({ name, ticket: { repo: 'app', number: 42 }, branch: 'ticket/app-42', base: 'main', worktree: '/w/app-42', startedAt: NOW.toISOString(), ...(member === undefined ? {} : { member }) })
  const world = (sessions: readonly ReturnType<typeof record>[]) => {
    const p = paths(mkdtempSync(join(tmpdir(), 'scrum-product-')))
    saveTicketSessions(p.ticketSessions, sessions)
    return p
  }

  it('is the product of the member a ticket session works for, which no launch entry of the session\'s own name gives', () => {
    const config = configOf({ SWE1: { product: 'codex' }, SWE2: { product: 'claude-code' } })
    assert.equal(productOf({ config, p: world([record('app-42', 'SWE1')]) }, 'app-42'), 'codex')
    assert.equal(productOf({ config, p: world([record('app-42', 'SWE2')]) }, 'app-42'), 'claude-code')
  })

  it('is the default for a ticket session that names no member, and does not take the product of another member', () => {
    const config = configOf({ SWE1: { product: 'codex' } })
    assert.equal(productOf({ config, p: world([record('app-42')]) }, 'app-42'), 'claude-code')
  })

  it('is the product of the entry of its own name for a member that is no ticket session, also when a ticket session is recorded', () => {
    const config = configOf({ SWE1: { product: 'codex' }, SWE2: { product: 'claude-code' } })
    const p = world([record('app-42', 'SWE2')])
    assert.equal(productOf({ config, p }, 'SWE1'), 'codex')
    assert.equal(productOf({ config, p }, 'SWE2'), 'claude-code')
  })

  it('reads no ticket record when the team has no ticket sessions', () => {
    const config = { ...configOf({ SWE1: { product: 'codex' } }), launch: { tmuxSession: 't', defaults: {}, members: { SWE1: { product: 'codex' as const } }, ignoreWindows: [] } } as Config
    assert.equal(productOf({ config, p: world([record('SWE1', 'SWE1')]) }, 'SWE1'), 'codex')
  })
})
