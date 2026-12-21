import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import type { Config } from '../src/config.ts'
import { lintBoard } from '../src/board/rules.ts'
import { config, issue, NOW, snapshot } from './helpers.ts'

const doingMany = (items: Parameters<typeof snapshot>[0]) => lintBoard(snapshot(items), config, NOW).filter((finding) => finding.rule === 'B-DOING-MANY')
const doing = (number: number, assignee: string | null, overrides: Parameters<typeof issue>[1] = {}) => issue(number, { status: 'In Progress', assignee, ...overrides })

describe('B-DOING-MANY', () => {
  it('names a person who holds two or more In Progress items, and lets them say which one stays', () => {
    const found = doingMany([doing(1, 'SWE1'), doing(2, 'SWE1'), doing(3, 'SWE1'), doing(4, 'SWE2')])
    assert.equal(found.length, 1)
    assert.equal(found[0]?.subject, 'SWE1')
    assert.match(found[0]?.message ?? '', /SWE1 holds 3 In Progress items: app#1 app#2 app#3/)
    for (const number of [1, 2, 3]) assert.match(found[0]?.fix ?? '', new RegExp(`app#${number}: set-status ${number} Next`))
    assert.match(found[0]?.fix ?? '', /^Keep the one SWE1 is working on and put each other back/)
  })

  it('makes one finding for each such person', () => {
    const found = doingMany([doing(1, 'SWE1'), doing(2, 'SWE1'), doing(3, config.techlead), doing(4, config.techlead), doing(5, 'SWE2')])
    assert.deepEqual(found.map((one) => one.subject).sort(), ['SWE1', config.techlead].sort())
  })

  it('is silent for one item each, for items with no assignee, for epics, and for closed or other-status items', () => {
    assert.deepEqual(doingMany([doing(1, 'SWE1'), doing(2, 'SWE2')]), [])
    assert.deepEqual(doingMany([doing(1, null), doing(2, null)]), [])
    assert.deepEqual(doingMany([doing(1, 'SWE1'), doing(2, 'SWE1', { subIssues: 3 })]), [])
    assert.deepEqual(doingMany([doing(1, 'SWE1'), doing(2, 'SWE1', { state: 'CLOSED' })]), [])
    assert.deepEqual(doingMany([doing(1, 'SWE1'), issue(2, { status: 'Next', assignee: 'SWE1' })]), [])
  })

  it('does not count the ticket agent that all ticket sessions share', () => {
    const team = { ...config, members: [...config.members, 'AppWorker'] }
    const withAgent = { ...team, launch: { ticket: { agent: 'AppWorker' } } } as unknown as Config
    const lintWith = (cfg: Config, items: Parameters<typeof snapshot>[0]) => lintBoard(snapshot(items), cfg, NOW).filter((finding) => finding.rule === 'B-DOING-MANY')
    const items = [doing(1, 'AppWorker'), doing(2, 'AppWorker'), doing(3, 'AppWorker')]
    assert.deepEqual(lintWith(withAgent, items), [])
    assert.equal(lintWith(team, items).length, 1)
    assert.equal(lintWith(withAgent, [...items, doing(4, 'SWE1'), doing(5, 'SWE1')]).length, 1)
  })

  it('does not count the shared ticket agent of a team that starts no ticket sessions, named by launch.ticketAgent', () => {
    const named = { ...config, launch: { ticketAgent: 'AppWorker' } } as unknown as Config
    const items = [doing(1, 'AppWorker'), doing(2, 'AppWorker'), doing(3, 'AppWorker')]
    assert.deepEqual(lintBoard(snapshot(items), named, NOW).filter((finding) => finding.rule === 'B-DOING-MANY'), [])
    assert.equal(lintBoard(snapshot([...items, doing(4, 'SWE1'), doing(5, 'SWE1')]), named, NOW).filter((finding) => finding.rule === 'B-DOING-MANY').length, 1)
  })

  it('does not count an epic that others name as their parent', () => {
    assert.deepEqual(doingMany([doing(1, 'SWE1'), doing(2, 'SWE1'), doing(3, null, { epic: 'app#2' })]), [])
  })

  it('does not count what someone who is not of the team holds: a Worker or a member of another team, or a login', () => {
    const items = [doing(1, 'EpicWorker'), doing(2, 'EpicWorker'), doing(3, 'OtherTeamLead'), doing(4, 'OtherTeamLead'), doing(5, 'alice'), doing(6, 'alice')]
    assert.deepEqual(doingMany(items), [])
    assert.deepEqual(doingMany([...items, doing(7, 'SWE1'), doing(8, 'SWE1')]).map((one) => one.subject), ['SWE1'])
    const widened = { ...config, members: [...config.members, 'OtherTeamLead'] }
    assert.deepEqual(lintBoard(snapshot(items), widened, NOW).filter((finding) => finding.rule === 'B-DOING-MANY').map((one) => one.subject), ['OtherTeamLead'])
  })

  it('takes an assignee spelled in another case for the same member, and counts the spellings as one person', () => {
    const found = doingMany([doing(1, 'swe1'), doing(2, 'SWE1'), doing(3, 'Swe1')])
    assert.equal(found.length, 1)
    assert.equal(found[0]?.subject, 'SWE1')
    assert.match(found[0]?.message ?? '', /SWE1 holds 3 In Progress items: app#1 app#2 app#3/)
    assert.equal(doingMany([doing(1, 'swe1'), doing(2, 'swe2')]).length, 0)
  })
})
