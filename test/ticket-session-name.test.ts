import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { claudeCodeLauncher } from '../src/adapters/claude-code/launch.ts'
import { codexLauncher } from '../src/adapters/codex/launch.ts'
import { parseConfig, type Config } from '../src/config.ts'
import type { TicketRead } from '../src/ports/index.ts'
import { paths } from '../src/store.ts'
import type { TicketDeps } from '../src/tickets/launch.ts'
import { resolveTicket, sessionNameFor } from '../src/tickets/resolve.ts'
import { readTicketSessions, saveTicketSessions, type TicketSession } from '../src/tickets/sessions.ts'
import { startTicket } from '../src/tickets/start.ts'
import { fakePorts, fakeWorktrees } from './fake-ports.ts'
import { config as base, NOW } from './helpers.ts'

const dir = mkdtempSync(join(tmpdir(), 'scrum-session-name-'))
const REPOS = ['acme/app', 'other/app', 'example-org/my.app', 'example-org/my_app', 'example-org/solo']
const clones = Object.fromEntries(REPOS.map((repo) => [repo, join(dir, repo.replace('/', '-'))]))
const ticket = { worktrees: join(dir, 'tickets'), repos: clones, agent: 'AppWorker', branchPrefix: 'ticket/', daemonLogins: [], maxSessions: 8, handoffLabel: 'merge-ready', requiredChecks: ['pr-result'] }
const launch = { tmuxSession: 'team', defaults: { model: 'model-a' }, members: { Lead: { dir }, Alice: { dir } }, mcp: { command: '/bin/agency', org: 'acme', team: 'app' }, ticket }
const config = parseConfig({ ...base, repos: REPOS, defaultRepo: 'acme/app', techlead: 'Lead', members: ['Alice'], launch }) as Config
const resolved = (text: string, sessions: readonly TicketSession[] = []) => {
  const found = resolveTicket(config, ticket, text, sessions)
  if ('problem' in found) throw new Error(found.problem)
  return found
}

describe('the name of a ticket session', () => {
  it('stays `<repository>-<number>` for a repository whose word no other repository of the team has', () => {
    assert.equal(resolved('solo#7').name, 'solo-7')
    assert.equal(resolved('solo#7').branch, 'ticket/solo-7')
  })

  it('differs for repositories that make the same word: the same name of two owners, and a dot and an underscore', () => {
    const names = [resolved('acme/app#1'), resolved('other/app#1'), resolved('my.app#1'), resolved('my_app#1')].map((one) => one.name)
    assert.equal(new Set(names).size, 4, names.join(' '))
    for (const name of names) assert.match(name, /^(app|my-app)-1-[0-9a-f]{6}$/)
    assert.deepEqual(names, [resolved('acme/app#1'), resolved('other/app#1'), resolved('my.app#1'), resolved('my_app#1')].map((one) => one.name), 'the same ticket has the same name each time')
    assert.notEqual(resolved('acme/app#1').branch, resolved('other/app#1').branch)
    assert.equal(resolved('acme/app#1').branch, `ticket/${resolved('acme/app#1').name}`)
  })

  it('keeps the name a session was made under, when its record names the same repository', () => {
    const made = (name: string, repo: string): TicketSession => ({ name, ticket: { ...(repo.includes('/') ? { owner: repo.split('/')[0] as string } : {}), repo: repo.split('/').at(-1) as string, number: 1 }, branch: `ticket/${name}`, base: 'main', worktree: join(dir, name), startedAt: NOW.toISOString() })
    const before = [made('app-1', 'acme/app')]
    assert.equal(resolved('acme/app#1', before).name, 'app-1', 'its own record is found')
    assert.notEqual(resolved('other/app#1', before).name, 'app-1', 'the other repository does not take it')
    assert.equal(sessionNameFor(REPOS, 'acme/app', { owner: 'acme', repo: 'app', number: 1 }, [made('app-1', 'other/app')]) === 'app-1', false, 'a record of the other repository under that name is not its own')
    assert.equal(resolved('my.app#1', [made('my-app-1', 'my.app')]).name, 'my-app-1')
    assert.notEqual(resolved('my_app#1', [made('my-app-1', 'my.app')]).name, 'my-app-1')
  })

  it('makes two sessions of the two tickets: two branches, two worktrees, two records', () => {
    const open: TicketRead = { title: 'Speed up the list', body: 'It is slow.', isOpen: true, authorAssociation: 'OWNER', comments: [], defaultBranch: 'main' }
    const p = paths(mkdtempSync(join(tmpdir(), 'scrum-session-name-state-')))
    const added: { dir: string; branch: string }[] = []
    const made = new Set<string>()
    const ports = fakePorts({
      launchers: { 'claude-code': claudeCodeLauncher, codex: codexLauncher },
      members: { windows: () => ['home'], start: () => undefined, stop: () => undefined, screen: () => null, say: () => undefined, press: () => undefined },
      tickets: { baseCommitOf: () => 'a'.repeat(40), read: () => open, pullRequestOf: () => 'none' },
      worktrees: fakeWorktrees({ add: (request) => { mkdirSync(request.dir, { recursive: true }); made.add(request.dir); added.push(request) }, state: (d) => (made.has(d) ? 'clean' : null) }),
    })
    let time = NOW.getTime()
    const signals = () => [resolved('acme/app#1').name, resolved('other/app#1').name].map((name) => ({ sessionId: name, name, state: 'idle' as const, since: NOW.toISOString(), updatedAt: new Date(NOW.getTime() + 86_400_000).toISOString(), isAlive: true, nameSince: null }))
    const deps: TicketDeps = { startFailuresPath: p.startFailures, paths: p, now: () => new Date(time), sleep: (milliseconds) => void (time += milliseconds), signals, machine: 'box' }
    const first = startTicket(config, ports, deps, 'acme/app#1', false)
    const second = startTicket(config, ports, deps, 'other/app#1', false)
    assert.match(first, /started/, first)
    assert.match(second, /started/, second)
    const records = readTicketSessions(p.ticketSessions)
    assert.equal(records.length, 2)
    assert.equal(new Set(records.map((one) => one.name)).size, 2)
    assert.equal(new Set(records.map((one) => one.branch)).size, 2)
    assert.equal(new Set(added.map((one) => one.dir)).size, 2)
    assert.deepEqual(records.map((one) => one.ticket.owner), ['acme', 'other'])
    assert.match(startTicket(config, ports, deps, 'acme/app#1', false), /exists already/, 'the second start of the same ticket still finds its session')
    saveTicketSessions(p.ticketSessions, records)
  })
})
