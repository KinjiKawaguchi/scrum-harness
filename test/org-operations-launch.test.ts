import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { parseConfig, SECTION_READERS, type Config } from '../src/config.ts'
import { withOperations } from '../src/config-operations.ts'
import type { AppliedState } from '../src/settings/applied.ts'
import { config as baseConfig } from './helpers.ts'

type Obj = Record<string, unknown>

const LAUNCH = {
  tmuxSession: 'team',
  defaults: { model: 'model-a', permissions: 'skip' },
  members: {
    SWE1: { dir: '/work/swe1', product: 'claude-code', model: 'model-a', effort: 'high', startupSeconds: 60 },
    SWE2: { dir: '/work/swe2', product: 'codex', continuation: { text: 'go on' } },
  },
  ticket: { worktrees: '/work/tickets', repos: { app: '/work/app' }, agent: 'AppWorker', maxSessions: 2, branchPrefix: 'ticket/', handoffLabel: 'merge-ready', requiredChecks: ['ci'], daemonLogins: ['bot[bot]'], daemonStart: 'merge', dispatch: { machine: 'host1', as: 'SWE1', minFreeMemoryMB: 1000, minFreeDiskMB: 2000, maxLoadPerCpu: 3, diskPaths: ['/work/disk'], stallLeadMinutes: 20, stallOwnerMinutes: 40 } },
}
const file = parseConfig({ ...baseConfig, launch: LAUNCH }) as Config
const applied = (launch: unknown): AppliedState => ({ kind: 'read', record: { version: 7, settings: { owner: 'owner', participants: [], talkCustody: [], workingSettings: { launch } } } })
const take = (launch: unknown, config: Config = file): Config => withOperations(config, applied(launch), SECTION_READERS)
const isRefused = (launch: unknown): boolean => {
  const taken = take(launch)
  return JSON.stringify(taken.launch) === JSON.stringify(file.launch) && taken.orgOperations?.unread.join() === 'launch'
}

describe('the launch section', () => {
  it('is laid over the file\'s launch one key at a time, and names a difference', () => {
    const taken = take({ defaults: { model: 'model-b' }, members: { SWE1: { model: 'model-c', startupRetries: 1 } }, ticket: { maxSessions: 4, remoteReportMinutes: 5 } })
    assert.equal(taken.launch?.defaults.model, 'model-b')
    assert.equal(taken.launch?.defaults.permissions, 'skip')
    assert.deepEqual(taken.launch?.members.SWE1, { dir: '/work/swe1', product: 'claude-code', model: 'model-c', effort: 'high', startupSeconds: 60, startupRetries: 1 })
    assert.deepEqual(taken.launch?.members.SWE2, file.launch?.members.SWE2)
    assert.equal(taken.launch?.ticket?.maxSessions, 4)
    assert.equal(taken.launch?.ticket?.remoteReportMinutes, 5)
    assert.equal(taken.launch?.ticket?.worktrees, '/work/tickets')
    assert.deepEqual(taken.launch?.ticket?.requiredChecks, ['ci'])
    assert.deepEqual(taken.orgOperations, { version: 7, taken: ['launch'], unread: [], differs: ['launch'] })
  })

  it('takes every key it may give, and a value the file already has is no difference', () => {
    const same = take({ members: { SWE1: { product: 'claude-code', model: 'model-a' } }, ticket: { maxSessions: 2, branchPrefix: 'ticket/', handoffLabel: 'merge-ready' } })
    assert.deepEqual(same.orgOperations?.differs, [])
    const all = take({ members: { SWE1: { product: 'codex', model: 'm', effort: 'low', startupSeconds: 30, startupRetries: 2 } }, ticket: { maxSessions: 3, branchPrefix: 'work/', handoffLabel: 'ready', remoteReportMinutes: 20 } })
    assert.deepEqual(all.launch?.members.SWE1, { dir: '/work/swe1', product: 'codex', model: 'm', effort: 'low', startupSeconds: 30, startupRetries: 2 })
    assert.deepEqual({ ...all.launch?.ticket, repos: undefined, worktrees: undefined }, { ...file.launch?.ticket, maxSessions: 3, branchPrefix: 'work/', handoffLabel: 'ready', remoteReportMinutes: 20, repos: undefined, worktrees: undefined })
  })

  it('refuses the whole section for a key that is a place, a program, a permission, an identity or a text typed into a window', () => {
    const refused: readonly unknown[] = [
      { members: { SWE1: { dir: '/elsewhere' } } }, { members: { SWE1: { brief: '/x' } } }, { members: { SWE1: { handoff: '/x' } } }, { members: { SWE1: { configDir: '/x' } } },
      { members: { SWE1: { user: 'alice' } } }, { members: { SWE1: { cargoTarget: '/x' } } }, { members: { SWE1: { permissions: 'skip' } } }, { members: { SWE1: { warningModel: 'cheap' } } }, { defaults: { warningModel: 'cheap' } }, { budget: { warningModel: { codex: 'x' } } }, { members: { SWE1: { sandbox: 'danger-full-access' } } },
      { members: { SWE1: { trustDirectory: true } } }, { members: { SWE2: { continuation: { text: 'x' } } } }, { defaults: { dir: '/x' } }, { defaults: { permissions: 'skip' } },
      { ticket: { worktrees: '/x' } }, { ticket: { repos: { app: '/x' } } }, { ticket: { agent: 'Other' } }, { ticket: { daemonLogins: ['someone'] } }, { ticket: { daemonStart: 'x' } },
      { ticket: { requiredChecks: [] } }, { ticket: { machines: {} } }, { ticket: { grants: { command: ['/x'] } } }, { ticket: { trustedImports: ['/x'] } }, { ticket: { env: {} } }, { ticket: { scratch: [] } },
      { ticket: { dispatch: { as: 'x' } } }, { ticket: { areas: [] } }, { ticket: { nodeMachine: 'x' } }, { ticket: { epic: 'example-org/app#1' } },
      { mcp: { org: 'acme', team: 'app', command: '/x' } }, { funding: { command: ['/x'] } }, { budget: { command: ['/x'] } }, { tmuxSession: 'other' }, { ignoreWindows: [] }, { ticketAgent: 'x' },
    ]
    for (const launch of refused) assert.ok(isRefused(launch), JSON.stringify(launch))
  })

  it('refuses a value of the wrong shape, a member the file does not have, and an entry the file could not run', () => {
    const refused: readonly unknown[] = [
      {}, [], 'launch', null, { members: [] }, { members: { Stranger: { model: 'm' } } }, { members: { SWE1: 'm' } }, { members: { SWE1: { product: 'other' } } },
      { members: { SWE1: { model: 'has space' } } }, { members: { SWE1: { startupSeconds: 4 } } }, { members: { SWE1: { startupRetries: 6 } } }, { members: { SWE1: { startupSeconds: '60' } } },
      { members: { SWE2: { product: 'claude-code' } } },
      { members: { constructor: { model: 'm' } } }, { members: { toString: { model: 'm' } } }, JSON.parse('{"members":{"__proto__":{"model":"m"}}}'),
      { ticket: { maxSessions: 0 } }, { ticket: { maxSessions: 51 } }, { ticket: { maxSessions: 1.5 } }, { ticket: { branchPrefix: '../x/' } }, { ticket: { branchPrefix: 'x' } },
      { ticket: { handoffLabel: '' } }, { ticket: { remoteReportMinutes: 0 } }, { ticket: 'x' }, { defaults: [] }, { defaults: { model: '' } },
      { defaults: { model: 'model-b' }, ticket: { maxSessions: 0 } },
    ]
    for (const launch of refused) assert.ok(isRefused(launch), JSON.stringify(launch))
  })

  it('keeps names short, and takes the edges of the numbers it allows and none beyond them', () => {
    const long = 'a'.repeat(101)
    for (const launch of [{ members: { SWE1: { model: long } } }, { members: { SWE1: { effort: long } } }, { defaults: { model: long } }, { ticket: { branchPrefix: `${'a'.repeat(50)}/${'b'.repeat(50)}/` } }, { members: { SWE1: { startupSeconds: 601 } } }, { ticket: { remoteReportMinutes: 1441 } }]) {
      assert.ok(isRefused(launch), JSON.stringify(launch).slice(0, 80))
    }
    const edges = take({ members: { SWE1: { model: 'a'.repeat(100), effort: 'b'.repeat(100), startupSeconds: 5, startupRetries: 0 }, SWE2: { startupSeconds: 600, startupRetries: 5 } }, ticket: { maxSessions: 50, branchPrefix: `${'a'.repeat(49)}/`.repeat(2), remoteReportMinutes: 1440 } })
    assert.deepEqual(edges.orgOperations?.taken, ['launch'])
    assert.equal(take({ ticket: { maxSessions: 1, remoteReportMinutes: 1, branchPrefix: '', handoffLabel: 'x' } }).orgOperations?.taken.join(), 'launch')
  })

  it('lays the automatic start over the file\'s: whom the item is taken for and when a stall is told, and nothing of the machine', () => {
    const taken = take({ ticket: { dispatch: { as: 'SWE2', stallLeadMinutes: 10 } } })
    assert.deepEqual(taken.launch?.ticket?.dispatch, { ...file.launch?.ticket?.dispatch, as: 'SWE2', stallLeadMinutes: 10 })
    assert.equal(taken.launch?.ticket?.maxSessions, 2)
    assert.deepEqual(take({ ticket: { maxSessions: 3, dispatch: { stallOwnerMinutes: 90 } } }).launch?.ticket?.dispatch?.stallOwnerMinutes, 90)
    assert.deepEqual(take({ ticket: { dispatch: { stallLeadMinutes: 40, stallOwnerMinutes: 40 } } }).orgOperations?.taken, ['launch'])
    assert.deepEqual(take({ ticket: { dispatch: { as: 'SWE1' } } }).orgOperations?.differs, [])
  })

  it('refuses a dispatch key that is the machine\'s or is not allowed, a person outside the team, a stall the owner hears of before the lead, and a start the file does not have', () => {
    const refused: readonly unknown[] = [
      { ticket: { dispatch: { machine: 'other' } } }, { ticket: { dispatch: { minFreeMemoryMB: 0 } } }, { ticket: { dispatch: { minFreeDiskMB: 0 } } }, { ticket: { dispatch: { maxLoadPerCpu: 100 } } },
      { ticket: { dispatch: { diskPaths: ['/x'] } } }, { ticket: { dispatch: { as: 'Stranger' } } }, { ticket: { dispatch: { as: 'a b' } } }, { ticket: { dispatch: { as: 5 } } },
      { ticket: { dispatch: { stallLeadMinutes: 0 } } }, { ticket: { dispatch: { stallLeadMinutes: 10_081 } } }, { ticket: { dispatch: { stallOwnerMinutes: 1.5 } } },
      { ticket: { dispatch: { stallLeadMinutes: 50 } } }, { ticket: { dispatch: { stallOwnerMinutes: 10 } } }, { ticket: { dispatch: {} , maxSessions: 0 } },
      { ticket: { dispatch: 'on' } }, { ticket: { dispatch: [] } }, { ticket: { dispatch: null } }, { ticket: { areas: [{ label: 'x', as: 'SWE1' }] } }, { ticket: { dispatch: { as: 'SWE1' }, areas: [] } },
    ]
    for (const launch of refused) assert.ok(isRefused(launch), JSON.stringify(launch))
    const noDispatch = parseConfig({ ...baseConfig, launch: { ...LAUNCH, ticket: { ...LAUNCH.ticket, dispatch: undefined } } }) as Config
    const taken = take({ ticket: { dispatch: { as: 'SWE1' } } }, noDispatch)
    assert.deepEqual(taken.orgOperations?.unread, ['launch'])
    assert.equal(taken.launch?.ticket?.dispatch, undefined)
    const complete = take({ ticket: { dispatch: { as: 'SWE1', stallLeadMinutes: 10, stallOwnerMinutes: 20 } } }, noDispatch)
    assert.deepEqual(complete.orgOperations?.unread, ['launch'], 'every key it may give is right, and the file still has no automatic start to lay them over')
    assert.equal(complete.launch?.ticket?.dispatch, undefined)
  })

  it('has nothing to lay a section over when the file has no launch, or no ticket for a ticket key', () => {
    const bare = parseConfig({ ...baseConfig }) as Config
    assert.deepEqual(take({ defaults: { model: 'm' } }, bare).orgOperations?.unread, ['launch'])
    assert.equal(take({ defaults: { model: 'm' } }, bare).launch, undefined)
    const noTicket = parseConfig({ ...baseConfig, launch: { tmuxSession: 'team', members: { SWE1: { dir: '/work/swe1' } } } }) as Config
    assert.deepEqual(take({ ticket: { maxSessions: 3 } }, noTicket).orgOperations?.unread, ['launch'])
    assert.equal(take({ members: { SWE1: { model: 'm' } } }, noTicket).launch?.members.SWE1?.model, 'm')
  })
})
