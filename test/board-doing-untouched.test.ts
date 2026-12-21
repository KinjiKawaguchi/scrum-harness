import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { itemNodeSelection, normalizeNodes, type RawNode } from '../src/adapters/github/item-node.ts'
import type { Config } from '../src/config.ts'
import { lastActiveAt, lintDoingUntouched } from '../src/board/untouched.ts'
import type { StateMark } from '../src/team/state-log.ts'
import { config, issue, NOW, pr, snapshot } from './helpers.ts'

const hoursAgo = (hours: number): string => new Date(NOW.getTime() - hours * 3_600_000).toISOString()
const mark = (name: string, state: StateMark['state'], hours: number): StateMark => ({ at: hoursAgo(hours), sessionId: `s-${name}`, name, state })
const lint = (items: Parameters<typeof snapshot>[0], marks: readonly StateMark[] = []) => lintDoingUntouched(snapshot(items), marks, config, NOW)
const doing = (number: number, hours: number, extra: Parameters<typeof issue>[1] = {}) => issue(number, { status: 'In Progress', assignee: 'SWE1', updatedAt: hoursAgo(hours), ...extra })

describe('T-DOING-UNTOUCHED', () => {
  it('names an In Progress item that nothing touched for the set hours while its assignee did nothing', () => {
    const found = lint([doing(5, 9)], [mark('SWE1', 'idle', 8)])
    assert.equal(found.length, 1)
    assert.equal(found[0]?.subject, 'app#5')
    assert.match(found[0]?.message ?? '', /app#5 is In Progress for SWE1, but nothing touched it for 9 hours/)
    assert.match(found[0]?.fix ?? '', /set-status 5 Next to hand it back.*board take app#5 --as SWE1/)
  })

  it('is silent while the item or a pull request that closes it was touched within the hours', () => {
    assert.deepEqual(lint([doing(5, 5)]), [])
    assert.equal(lint([doing(5, 9), pr(9, { closes: 'app#5', updatedAt: hoursAgo(9) })]).length, 1)
    assert.deepEqual(lint([doing(5, 9), pr(9, { closes: 'app#5', updatedAt: hoursAgo(2) })]), [])
    assert.equal(lint([doing(5, 9), pr(9, { closes: 'app#5', updatedAt: hoursAgo(2), state: 'CLOSED' })]).length, 1)
    assert.equal(lint([doing(5, 9), pr(9, { closes: 'app#6', updatedAt: hoursAgo(2) })]).length, 1)
  })

  it('is silent while the assignee was busy within the hours, or is busy now', () => {
    assert.deepEqual(lint([doing(5, 9)], [mark('SWE1', 'busy', 3), mark('SWE1', 'idle', 2)]), [])
    assert.deepEqual(lint([doing(5, 9)], [mark('SWE1', 'busy', 20)]), [])
    assert.deepEqual(lint([doing(5, 9)], [mark('SWE1', 'waiting', 12)]), [])
    assert.equal(lint([doing(5, 9)], [mark('SWE1', 'busy', 20), mark('SWE1', 'idle', 10)]).length, 1)
    assert.equal(lint([doing(5, 9)], [mark('SWE2', 'busy', 1)]).length, 1)
  })

  it('leaves alone an item that is no open In Progress item of a member, an epic, or one with no time read', () => {
    assert.deepEqual(lint([doing(5, 9, { status: 'Next' })]), [])
    assert.deepEqual(lint([doing(5, 9, { state: 'CLOSED' })]), [])
    assert.deepEqual(lint([doing(5, 9, { assignee: null })]), [])
    assert.deepEqual(lint([doing(5, 9, { assignee: 'a-login' })]), [])
    assert.deepEqual(lint([doing(5, 9, { subIssues: 2 })]), [])
    assert.deepEqual(lintDoingUntouched(snapshot([doing(5, 9, { assignee: 'SWE1' })]), [], { ...config, launch: { ticket: { agent: 'SWE1' } } } as unknown as Config, NOW), [])
    assert.deepEqual(lintDoingUntouched(snapshot([doing(5, 9, { assignee: 'SWE1' })]), [], { ...config, launch: { ticketAgent: 'SWE1' } } as unknown as Config, NOW), [])
    assert.deepEqual(lint([issue(5, { status: 'In Progress', assignee: 'SWE1' })]), [])
    assert.deepEqual(lintDoingUntouched(null, [], config, NOW), [])
  })

  it('uses the number of hours the team set', () => {
    assert.equal(lintDoingUntouched(snapshot([doing(5, 3)]), [], { ...config, doingStaleHours: 2 }, NOW).length, 1)
    assert.deepEqual(lintDoingUntouched(snapshot([doing(5, 3)]), [], { ...config, doingStaleHours: 4 }, NOW), [])
  })
})

describe('when a member was last busy', () => {
  it('is the end of the last busy or waiting stretch, or now while the latest mark is one', () => {
    assert.equal(lastActiveAt([mark('SWE1', 'busy', 5), mark('SWE1', 'idle', 3)], 'SWE1', NOW)?.toISOString(), hoursAgo(3))
    assert.equal(lastActiveAt([mark('SWE1', 'idle', 5), mark('SWE1', 'busy', 3)], 'SWE1', NOW)?.toISOString(), NOW.toISOString())
    assert.equal(lastActiveAt([mark('SWE1', 'idle', 5)], 'SWE1', NOW), null)
    assert.equal(lastActiveAt([mark('SWE1 (2)', 'busy', 2)], 'SWE1', NOW)?.toISOString(), NOW.toISOString())
    assert.equal(lastActiveAt([], 'SWE1', NOW), null)
  })
})

describe('the update time of an item', () => {
  it('is read with the parent for an issue and for a pull request, and set only when it was read', () => {
    const selection = itemNodeSelection(config)
    assert.match(selection, /\.\.\. on Issue\{.*parent\{ number repository\{ nameWithOwner \} \} body updatedAt/)
    assert.match(selection, /\.\.\. on PullRequest\{[^]*createdAt mergedAt updatedAt closingIssuesReferences/)
    const node = (content: object): RawNode => ({ id: 'PVTI_1', type: 'ISSUE', content: { number: 5, title: 't', state: 'OPEN', repository: { nameWithOwner: 'acme/app' }, ...content } }) as RawNode
    assert.equal(normalizeNodes([node({ updatedAt: '2026-10-08T05:00:00Z' })])[0]?.updatedAt, '2026-10-08T05:00:00Z')
    assert.equal('updatedAt' in (normalizeNodes([node({})])[0] ?? {}), false)
  })
})

describe('T-DOING-UNTOUCHED in a team made for one Epic', () => {
  const forEpic = (extra: object = {}) => ({ ...config, launch: { tmuxSession: 't', members: {}, defaults: {}, ticket: { worktrees: '/w', repos: {}, agent: 'W', epic: 'acme/app#100', ...extra } } }) as unknown as Config
  const epicItem = issue(100, { title: 'Epic 100' })
  const held = (item: ReturnType<typeof doing>) => lintDoingUntouched(snapshot([epicItem, item]), [], forEpic(), NOW)

  it('names an item under its Epic that is held by someone who is not a member, that no session works on and nothing touched, and says to hand it back', () => {
    const found = held(doing(5, 30, { assignee: 'alice', epic: 'app#100' }))
    assert.equal(found.length, 1)
    assert.match(found[0]?.message ?? '', /app#5 is In Progress for alice, but nothing touched it for 30 hours \(no update of the issue or its pull request, and no ticket session works on it\)/)
    assert.match(found[0]?.fix ?? '', /set-status 5 Next to hand it back \(and clear the assignee\), so that the dispatch takes it; or, if alice works on it, say in the issue/)
  })

  it('counts an item at any level under the Epic, and leaves out one that a session works on, one that was touched, one under another Epic, and an epic', () => {
    const middle = issue(110, { epic: 'app#100', subIssues: 1 })
    const deep = doing(111, 30, { assignee: 'alice', epic: 'app#110' })
    assert.equal(lintDoingUntouched(snapshot([epicItem, middle, deep]), [], forEpic(), NOW).length, 1)
    assert.deepEqual(lintDoingUntouched(snapshot([epicItem, doing(5, 30, { assignee: 'alice', epic: 'app#100' })]), [], forEpic(), NOW, new Set(['app#5'])), [])
    assert.deepEqual(held(doing(5, 2, { assignee: 'alice', epic: 'app#100' })), [])
    assert.deepEqual(held(doing(5, 30, { assignee: 'alice', epic: 'app#200' })), [])
    assert.deepEqual(held(doing(5, 30, { assignee: 'alice' })), [])
    assert.deepEqual(held(doing(5, 30, { assignee: null, epic: 'app#100' })), [])
  })

  it('is as before for a team that is not made for one Epic, and for one that routes by `epics`', () => {
    const item = doing(5, 30, { assignee: 'alice', epic: 'app#100' })
    assert.deepEqual(lintDoingUntouched(snapshot([epicItem, item]), [], config, NOW), [])
    assert.deepEqual(lintDoingUntouched(snapshot([epicItem, item]), [], forEpic({ epics: { 'acme/app#100': { worktrees: '/x' } } }), NOW), [])
  })

  it('takes an assignee spelled in another case for the member: it is judged by what that member did', () => {
    assert.equal(lint([doing(5, 9, { assignee: 'swe1' })], [mark('SWE1', 'idle', 8)]).length, 1)
    assert.deepEqual(lint([doing(5, 9, { assignee: 'swe1' })], [mark('SWE1', 'busy', 3), mark('SWE1', 'idle', 2)]), [])
  })
})
