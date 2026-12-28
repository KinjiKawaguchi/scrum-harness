import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import type { LintContext } from '../src/findings/lint.ts'
import { claudeHookGaps } from '../src/adapters/claude-code/hooks-check.ts'
import { HOOK_EVENTS, isOurCommand, withHooks, withoutHooks } from '../src/install.ts'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { formatReport, transitions, type MetricsEvent } from '../src/metrics/events.ts'
import { decideWake, hasPending } from '../src/watch.ts'
import type { MemberState } from '../src/team/types.ts'
import { makeFinding } from '../src/findings/types.ts'
import { config, issue, NOW, snapshot } from './helpers.ts'

function ctx(techleadState: MemberState['state']): LintContext {
  return {
    snapshot: snapshot([issue(1, { status: 'In Progress' }), issue(2, { reason: null })]),
    members: [{ name: 'TechLead', state: techleadState, since: NOW.toISOString() }],
    acks: [],
    config,
    now: NOW,
  }
}

describe('decideWake', () => {
  it('when the TechLead is idle, wakes them with an unannounced finding of medium or higher', () => {
    assert.deepEqual(decideWake(ctx('idle'), []).map((f) => f.key), ['B-DOING-NO-ASSIGNEE:app#1'])
  })

  it('does not wake them for an announced finding', () => {
    assert.deepEqual(decideWake(ctx('idle'), ['B-DOING-NO-ASSIGNEE:app#1']), [])
  })

  it('does not wake the TechLead when they are busy (the hook delivers it)', () => {
    assert.deepEqual(decideWake(ctx('busy'), []), [])
  })
})

describe('hasPending', () => {
  it('when the TechLead is busy and there is an unannounced finding, places a marker', () => {
    assert.equal(hasPending(ctx('busy'), []), true)
  })

  it('places no marker when nothing was announced, even if idle (they will be woken)', () => {
    assert.equal(hasPending(ctx('idle'), []), false)
  })

  it('places no marker when there are only announced findings', () => {
    assert.equal(hasPending(ctx('busy'), ['B-DOING-NO-ASSIGNEE:app#1']), false)
  })
})

describe('transitions', () => {
  const finding = makeFinding({ rule: 'B-X', subject: 'app#1', severity: 'medium', message: 'm' })
  const t0 = new Date('2026-10-08T05:00:00.000Z')
  const t1 = new Date('2026-10-08T05:30:00.000Z')

  it('records the start and end of a finding with the minutes it lasted', () => {
    const first = transitions({ open: {}, members: {} }, [finding], [], t0)
    assert.deepEqual(first.events.map((e) => e.type), ['finding-opened'])
    const second = transitions(first.next, [], [], t1)
    assert.deepEqual(second.events, [{ at: t1.toISOString(), type: 'finding-closed', key: 'B-X:app#1', rule: 'B-X', subject: 'app#1', minutes: 30 }])
  })

  it("records a change in a member's state with the minutes spent in the previous state", () => {
    const idle: MemberState = { name: 'SWE1', state: 'idle', since: t0.toISOString() }
    const first = transitions({ open: {}, members: {} }, [], [idle], t0)
    assert.deepEqual(first.events, [])
    const busy: MemberState = { name: 'SWE1', state: 'busy', since: t1.toISOString() }
    const second = transitions(first.next, [], [busy], t1)
    assert.deepEqual(second.events, [{ at: t1.toISOString(), type: 'member-state', name: 'SWE1', from: 'idle', to: 'busy', minutes: 30 }])
  })
})

describe('formatReport', () => {
  const events: readonly MetricsEvent[] = [
    { at: '2026-10-08T05:00:00.000Z', type: 'finding-closed', key: 'k1', rule: 'B-X', subject: 'app#1', minutes: 30 },
    { at: '2026-10-08T05:10:00.000Z', type: 'finding-closed', key: 'k2', rule: 'B-X', subject: 'app#2', minutes: 90 },
    { at: '2026-10-08T05:20:00.000Z', type: 'member-state', name: 'SWE1', from: 'idle', to: 'busy', minutes: 40 },
    { at: '2026-10-08T05:30:00.000Z', type: 'stop-blocked', keys: ['k3'] },
    { at: '2026-10-01T05:30:00.000Z', type: 'stop-blocked', keys: ['old'] },
  ]

  it('summarizes how long findings stayed open, member idle time, and the number of stops within the period', () => {
    const text = formatReport(events, new Date('2026-10-08T00:00:00.000Z'))
    assert.match(text, /B-X: fixed 2, mean 60 min, longest 90 min/)
    assert.match(text, /SWE1: idle 40 min/)
    assert.match(text, /Turn endings blocked: 1/)
  })
})

describe('install', () => {
  const bin = '/opt/scrum-harness/bin/scrum'
  const existing = { hooks: { Stop: [{ matcher: '', hooks: [{ type: 'command', command: '~/.claude/hooks/stop-notify.sh' }] }] }, model: 'opus' }

  it('adds hooks while keeping the existing hooks', () => {
    const next = withHooks(existing, bin) as unknown as { hooks: Record<string, { hooks: { command: string; asyncRewake?: boolean }[] }[]>; model: string }
    assert.equal(next.model, 'opus')
    assert.equal(next.hooks.Stop?.[0]?.hooks[0]?.command, '~/.claude/hooks/stop-notify.sh')
    const commands = Object.values(next.hooks).flat().flatMap((group) => group.hooks.map((hook) => hook.command))
    assert.ok(commands.includes(`${bin} hook PostToolUse`))
    assert.ok(commands.includes(`${bin} hook StopFailure`), 'a turn that ended because the subscription refused it is seen')
    assert.ok(Object.values(next.hooks).flat().some((g) => g.hooks.some((h) => h.asyncRewake === true && h.command === `${bin} watch`)))
  })

  it('adding twice does not duplicate them', () => {
    const once = withHooks(existing, bin)
    assert.deepEqual(withHooks(once, bin), once)
  })

  it('removing restores the original', () => {
    assert.deepEqual(withoutHooks(withHooks(existing, bin)), existing)
  })

  describe('from a checkout whose path does not hold the marker', () => {
    const other = '/work/checkout-2/bin/scrum'

    it('adding twice does not duplicate them, and removing restores the original', () => {
      const once = withHooks(existing, other)
      assert.deepEqual(withHooks(once, other), once)
      assert.deepEqual(withoutHooks(once), existing)
    })

    it('installing from another checkout replaces what an earlier one wrote, and keeps the tools that it gave the guard', () => {
      const earlier = withHooks(existing, bin, ['mcp__tracker__.*'])
      const next = withHooks(earlier, other, ['mcp__board__.*']) as unknown as { hooks: Record<string, { matcher?: string; hooks: { command: string }[] }[]> }
      assert.deepEqual(next.hooks.PreToolUse?.map((group) => group.matcher), ['Bash|Edit|Write|MultiEdit|NotebookEdit|Read|Grep|Glob|mcp__board__.*|mcp__tracker__.*'])
      const commands = Object.values(next.hooks).flat().flatMap((group) => group.hooks.map((hook) => hook.command))
      assert.deepEqual(commands.filter((command) => command.includes(bin)), [])
      assert.deepEqual(withoutHooks(earlier), existing)
    })

    it('is seen by the hooks check', () => {
      const dir = mkdtempSync(join(tmpdir(), 'scrum-hooks-check-'))
      writeFileSync(join(dir, 'settings.json'), JSON.stringify(withHooks(existing, other)))
      assert.equal(claudeHookGaps(dir).length === 0, true)
    })
  })

  describe('a user\'s own hook next to ours in the same group', () => {
    type Written = { hooks: Record<string, { matcher?: string; hooks: { type: string; command: string }[] }[]> }
    const mine = (event: string) => ({ type: 'command', command: `~/.claude/hooks/mine-${event}.sh` })
    /** Settings the harness wrote, with a hook of the user's put into the first group of every event, next to the harness's. */
    const shared = (): Written => {
      const written = withHooks({ model: 'opus' }, '/work/c/bin/scrum', ['mcp__tracker__.*']) as unknown as Written
      for (const [event, groups] of Object.entries(written.hooks)) groups[0]?.hooks.unshift(mine(event))
      return written
    }
    const commandsOf = (settings: Written, event: string): string[] => (settings.hooks[event] ?? []).flatMap((group) => group.hooks.map((hook) => hook.command))
    const ours = (command: string): boolean => command.startsWith('/work/c/bin/scrum ')

    it('stays when ours are taken out, in every event, with the matcher of its group', () => {
      const before = shared()
      const after = withoutHooks(before as never) as unknown as Written & { model: string }
      assert.equal(after.model, 'opus')
      assert.deepEqual(Object.keys(after.hooks).toSorted(), Object.keys(before.hooks).toSorted(), 'every event still has the user\'s hook')
      for (const event of Object.keys(before.hooks)) assert.deepEqual(commandsOf(after, event), [mine(event).command], event)
      assert.equal(after.hooks.PreToolUse?.[0]?.matcher, before.hooks.PreToolUse?.[0]?.matcher, 'the group keeps its matcher')
    })

    it('stays when ours are put in again, and ours are there once in every event', () => {
      const again = withHooks(shared() as never, '/other/checkout/bin/scrum', []) as unknown as Written
      for (const event of HOOK_EVENTS) {
        const commands = commandsOf(again, event)
        assert.deepEqual(commands.filter((command) => !command.includes('/bin/scrum ')), [mine(event).command], event)
        assert.equal(commands.filter((command) => command.includes('/other/checkout/bin/scrum hook ' + event)).length, 1, event)
        assert.equal(commands.filter((command) => ours(command)).length, 0, 'what the first checkout wrote is replaced')
      }
    })

    it('leaves a group of the user\'s alone, and drops a group that held only ours', () => {
      const user = { hooks: { Stop: [{ matcher: '', hooks: [mine('Stop')] }] } }
      assert.deepEqual(withoutHooks(user as never), user)
      assert.deepEqual(withoutHooks(withHooks({}, '/work/c/bin/scrum') as never), {})
    })
  })

  it('takes every command withHooks writes, from any checkout, and only the commands of that shape', () => {
    const written = withHooks({}, '/work/c/bin/scrum', ['mcp__tracker__.*']) as unknown as { hooks: Record<string, { hooks: { command: string }[] }[]> }
    const commands = Object.values(written.hooks).flat().flatMap((group) => group.hooks.map((hook) => hook.command))
    assert.deepEqual(Object.keys(written.hooks).toSorted(), [...HOOK_EVENTS].toSorted(), 'the events written are the events listed')
    assert.deepEqual([...new Set(commands)].toSorted(), [...HOOK_EVENTS.map((event) => `/work/c/bin/scrum hook ${event}`), '/work/c/bin/scrum watch'].toSorted())
    for (const command of commands) assert.equal(isOurCommand(command), true, command)
    for (const command of [
      undefined,
      '',
      '~/.claude/hooks/stop-notify.sh',
      '/usr/local/bin/scrum hook Whatever',
      '/work/c/bin/scrum hook',
      '/work/c/bin/scrum hook Stop extra',
      '/work/c/bin/scrumble hook Stop',
      '/work/c/scrum hook Stop',
      '/work/c/bin/scrum status',
      '/home/u/notes/scrum-harness-todo.sh',
      'cd ~/scrum-harness && echo hi',
      '~/scrum-harness/anything',
    ]) assert.equal(isOurCommand(command), false, String(command))
  })
})
