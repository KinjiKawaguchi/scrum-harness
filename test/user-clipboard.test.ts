import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { lintCommand } from '../src/cli-commands.ts'
import type { Config } from '../src/config.ts'
import { parseLaunch } from '../src/members/config.ts'
import { lintUserClipboard } from '../src/members/clipboard-check.ts'
import { paths } from '../src/store.ts'
import { fakePorts } from './fake-ports.ts'
import { config as base } from './helpers.ts'

const configWith = (members: Record<string, unknown>, defaults?: Record<string, unknown>): Config => ({
  ...base,
  techlead: 'TechLead',
  members: Object.keys(members),
  launch: parseLaunch({ tmuxSession: 'team', ...(defaults === undefined ? {} : { defaults }), members }),
})

describe('M-USER-CLIPBOARD', () => {
  it('names the tmux session when the server passes programs\' writes to the clipboard and a member runs as a user, with the users and the setting that stops it', () => {
    const found = lintUserClipboard(configWith({ SWE1: { user: 'team-app' }, SWE2: { user: 'team-app' }, SWE3: {} }), true)
    assert.equal(found.length, 1)
    assert.deepEqual([found[0]?.rule, found[0]?.subject, found[0]?.severity], ['M-USER-CLIPBOARD', 'team', 'low'])
    assert.match(found[0]?.message ?? '', /set-clipboard on, and members run as the user team-app:/)
    assert.match(found[0]?.fix ?? '', /set-clipboard external.*does not change it/)
    assert.match(lintUserClipboard(configWith({ SWE1: { user: 'a-user' }, SWE2: { user: 'b-user' } }), true)[0]?.message ?? '', /run as users a-user, b-user:/)
  })

  it('counts a user that the defaults give', () => {
    assert.equal(lintUserClipboard(configWith({ SWE1: {} }, { user: 'team-app' }), true).length, 1)
  })

  it('counts a member that has no entry of its own and takes the user from the defaults alone', () => {
    const noEntry: Config = { ...configWith({}, { user: 'team-app' }), techlead: 'TechLead', members: ['SWE9'] }
    assert.equal(lintUserClipboard(noEntry, true).length, 1)
    const p = paths(mkdtempSync(join(tmpdir(), 'scrum-clipboard-defaults-')))
    const ports = fakePorts({ members: { windows: () => null, start: () => undefined, stop: () => undefined, screen: () => null, say: () => undefined, press: () => undefined, clipboardAcceptsPrograms: () => true } })
    assert.match(lintCommand(p, noEntry, {}, ports), /M-USER-CLIPBOARD/)
  })

  it('is silent when the server does not pass them, when no member runs as a user, and with no launch section', () => {
    assert.deepEqual(lintUserClipboard(configWith({ SWE1: { user: 'team-app' } }), false), [])
    assert.deepEqual(lintUserClipboard(configWith({ SWE1: {} }), true), [])
    assert.deepEqual(lintUserClipboard({ ...base, techlead: 'TechLead' }, true), [])
  })

  it('is asked of the server by scrum lint only for a team with a member that runs as a user, and the server\'s setting is read and not changed', () => {
    const p = paths(mkdtempSync(join(tmpdir(), 'scrum-clipboard-')))
    const asked: string[] = []
    const ports = (answer: boolean | null) => fakePorts({ members: { windows: () => null, start: () => undefined, stop: () => undefined, screen: () => null, say: () => undefined, press: () => undefined, clipboardAcceptsPrograms: () => (asked.push('read'), answer) } })
    const withUser = configWith({ SWE1: { user: 'team-app' } })
    assert.match(lintCommand(p, withUser, {}, ports(true)), /M-USER-CLIPBOARD/)
    assert.doesNotMatch(lintCommand(p, withUser, {}, ports(false)), /M-USER-CLIPBOARD/)
    assert.doesNotMatch(lintCommand(p, withUser, {}, ports(null)), /M-USER-CLIPBOARD/)
    asked.length = 0
    assert.doesNotMatch(lintCommand(p, configWith({ SWE1: {} }), {}, ports(true)), /M-USER-CLIPBOARD/)
    assert.deepEqual(asked, [], 'a team with no member as a user does not ask the server')
  })
})
