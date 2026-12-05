import { beforeEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Config } from '../src/config.ts'
import { lintAll } from '../src/findings/lint.ts'
import { parseLaunch } from '../src/members/config.ts'
import type { WatchdogDeps } from '../src/members/lifecycle.ts'
import { readBackgrounds } from '../src/members/background.ts'
import { checkStuck, lintStuck, readStuck, SILENT_MINUTES, SILENT_WITH_BACKGROUND_MINUTES } from '../src/members/stuck.ts'
import { errorLine, fingerprintOf, looksBusy, showsMissingDirectory, typedInput } from '../src/members/stuck-screen.ts'
import { paths, type Paths } from '../src/store.ts'
import type { SessionSignal } from '../src/team/types.ts'
import { fakePorts } from './fake-ports.ts'
import { config as base, NOW } from './helpers.ts'

const CAPACITY = 'Selected model is at capacity. Please try a different model.'
const minutesAfter = (start: Date, minutes: number): Date => new Date(start.getTime() + minutes * 60_000)
const ready = (extra = ''): string => `  Reviewing the change.\n${extra}\n\u203a Ask Codex to do anything\n  gpt-x medium \u00b7 ~/work/app\n`
const withError = `  Reviewing the change.\n\u25a0 ${CAPACITY}\n\n\u203a Ask Codex to do anything\n  gpt-x medium \u00b7 ~/work/app\n`
const working = (seconds: number): string => `  Reviewing the change.\n\u2022 Working (${seconds}s \u2022 esc to interrupt)\n\u203a Ask Codex to do anything\n`
const typed = (text: string): string => `  Reviewing the change.\n\n\u203a ${text}\n  gpt-x medium \u00b7 ~/work/app\n`

describe('what a window shows when a member is stuck', () => {
  it('finds a capacity or API error among the last lines, and only there', () => {
    assert.equal(errorLine(withError), CAPACITY)
    assert.match(errorLine('  API Error: 529 overloaded_error\n\u276f ') ?? '', /overloaded/)
    assert.equal(errorLine(`${CAPACITY}\n${Array.from({ length: 14 }, (_, index) => `line ${index}`).join('\n')}`), null)
    assert.equal(errorLine(ready()), null)
    assert.equal(errorLine(null), null)
  })

  it('finds the text in the input line, and none in an empty box (what the program shows there is no text)', () => {
    assert.equal(typedInput(typed('Review #12 when you can')), 'Review #12 when you can')
    assert.equal(typedInput(`${typed('Review #12 when you can')}\n  \u276f Ask Codex to do anything`), null)
    for (const placeholder of ['Ask Codex to do anything', 'Find and fix a bug in @filename', 'Try "fix the build"']) assert.equal(typedInput(typed(placeholder)), null, placeholder)
    assert.equal(typedInput('  nothing here\n'), null)
    assert.equal(typedInput(null), null)
  })

  it('tells a working window by how to interrupt it, and a folder that is gone by its message', () => {
    assert.equal(looksBusy(working(12)), true)
    assert.equal(looksBusy(ready()), false)
    assert.equal(showsMissingDirectory('  Error: invalid cwd: /work/app-wt/x\n'), true)
    assert.equal(showsMissingDirectory(ready()), false)
  })

  it('gives a window the same fingerprint while only its timers and spinner change', () => {
    assert.equal(fingerprintOf(working(12)), fingerprintOf(working(47)))
    assert.equal(fingerprintOf(working(12).replace('\u2022 Working', '\u280b Working')), fingerprintOf(working(12)))
    assert.notEqual(fingerprintOf(working(12)), fingerprintOf(working(12).replace('Reviewing', 'Editing')))
  })
})

describe('a member that is stuck', () => {
  let p: Paths
  let said: string[]
  let pressed: string[]
  let sleeps: number[]
  let work: string

  const signal = (name: string, state: SessionSignal['state'], sinceMinutesAgo = 10): SessionSignal => ({ sessionId: `s-${name}`, name, state, since: minutesAfter(NOW, -sinceMinutesAgo).toISOString(), updatedAt: NOW.toISOString(), isAlive: true, nameSince: null })

  beforeEach(() => {
    p = paths(mkdtempSync(join(tmpdir(), 'scrum-stuck-')))
    work = mkdtempSync(join(tmpdir(), 'scrum-stuck-work-'))
    said = []
    pressed = []
    sleeps = []
  })

  const config = (names: readonly string[] = ['CodexA'], dir: string = work): Config => ({
    ...base,
    members: [...names],
    launch: parseLaunch({ tmuxSession: 'team', members: Object.fromEntries(names.map((name) => [name, { dir, product: 'codex' }])) }),
  })

  /** `screens` is what the window shows at each look (the last one stays); `at` is the time of the run. */
  function run(screens: readonly string[], options: { readonly at?: Date; readonly names?: readonly string[]; readonly dir?: string; readonly signals?: readonly SessionSignal[]; readonly isDryRun?: boolean; readonly limitFor?: readonly string[] } = {}) {
    let looks = 0
    const ports = fakePorts({
      members: {
        windows: () => ['home', ...(options.names ?? ['CodexA'])],
        start: () => undefined,
        stop: () => undefined,
        screen: () => screens[Math.min(looks++, screens.length - 1)] ?? null,
        say: (_session: string, name: string, text: string) => void said.push(`${name}: ${text}`),
        press: (_session: string, name: string, key: string) => void pressed.push(`${name}: ${key}`),
      },
    })
    const deps: WatchdogDeps = { startFailuresPath: p.startFailures, paths: p, now: () => options.at ?? NOW, sleep: (ms: number) => void sleeps.push(ms), signals: () => options.signals ?? [] }
    return checkStuck(config(options.names, options.dir), ports, deps, options.isDryRun === true)
  }

  const findings = (at: Date = NOW) => lintStuck(readStuck(p.memberStuck), at)

  describe('on a capacity or API error', () => {
    it('is told to go on once, after a wait, and reported when the error is still the last thing: the lead hears of it in the same run', () => {
      const lines = run([withError])
      assert.deepEqual(said, ['CodexA: continue'])
      assert.deepEqual(sleeps, [15_000, 30_000])
      assert.match(lines.join('\n'), /CodexA: still on an error after it was told to go on/)
      const [finding, ...rest] = findings()
      assert.equal(rest.length, 0)
      assert.deepEqual([finding?.rule, finding?.severity, finding?.subject], ['M-STUCK', 'high', 'CodexA'])
      assert.match(finding?.message ?? '', /CodexA is stuck on an error that did not clear after it was told to go on once: Selected model is at capacity/)
      assert.match(finding?.message ?? '', new RegExp(`since ${NOW.toISOString()}`))
      assert.match(finding?.fix ?? '', /member stop CodexA.*member start CodexA --resume/)
    })

    it('is not reported when it goes on after being told to', () => {
      run([withError, withError, working(3)])
      assert.deepEqual(said, ['CodexA: continue'])
      assert.deepEqual(findings(), [])
      assert.deepEqual(readStuck(p.memberStuck), {})
    })

    it('is not reported when the member works again though the error is still above its new output', () => {
      const above = `\u25a0 ${CAPACITY}\n\u2022 Working (3s \u2022 esc to interrupt)\n\u203A Ask Codex to do anything\n`
      run([withError, withError, above])
      assert.deepEqual(findings(), [])
    })

    it('is left alone when the error clears by itself while the harness waits', () => {
      run([withError, ready()])
      assert.deepEqual(said, [])
      assert.deepEqual(sleeps, [15_000])
      assert.deepEqual(findings(), [])
    })

    it('is told only once: the next run neither says again nor loses the report, and the report ends when the error is gone', () => {
      run([withError])
      const later = minutesAfter(NOW, 5)
      run([withError], { at: later })
      assert.deepEqual(said, ['CodexA: continue'])
      assert.equal(findings(later)[0]?.key.endsWith(NOW.toISOString()), true)
      run([ready()], { at: minutesAfter(NOW, 10) })
      assert.deepEqual(findings(minutesAfter(NOW, 10)), [])
    })

    it('says what it would do with --dry-run, and does nothing', () => {
      const lines = run([withError], { isDryRun: true })
      assert.match(lines.join('\n'), /CodexA: would wait and tell it to go on once/)
      assert.deepEqual([said, sleeps, readStuck(p.memberStuck)], [[], [], {}])
    })

    it('waits and says for at most three members in a run, and reports the rest at once', () => {
      run([withError], { names: ['CodexA', 'CodexB', 'CodexC', 'CodexD', 'CodexE'] })
      assert.equal(said.length, 3)
      assert.deepEqual(Object.keys(readStuck(p.memberStuck)).toSorted(), ['CodexA', 'CodexB', 'CodexC', 'CodexD', 'CodexE'])
    })
  })

  describe('with text in its input line that was not sent', () => {
    const text = 'Review #12 when you can'

    it('has Enter pressed once, and is reported when the text is still there; the report does not hold the text', () => {
      const lines = run([typed(text)])
      assert.deepEqual(pressed, ['CodexA: Enter'])
      assert.deepEqual(sleeps, [15_000, 5_000])
      assert.match(lines.join('\n'), /still in the input line after Enter/)
      const [finding] = findings()
      assert.match(finding?.message ?? '', /CodexA has text in its input line that was not sent, not even by Enter \(23 characters in the input line\)/)
      assert.doesNotMatch(JSON.stringify(readStuck(p.memberStuck)), /Review #12/)
    })

    it('is not reported when Enter sent it', () => {
      const lines = run([typed(text), typed(text), working(1)])
      assert.deepEqual(pressed, ['CodexA: Enter'])
      assert.match(lines.join('\n'), /Enter sent it/)
      assert.deepEqual(findings(), [])
    })

    it('is left alone when the text goes by itself while the harness waits, when the program is working, and when the box shows only its placeholder', () => {
      run([typed(text), ready()])
      run([typed(text), working(4)])
      run([typed('Ask Codex to do anything')])
      assert.deepEqual(pressed, [])
      assert.deepEqual(findings(), [])
    })

    it('is not given Enter while the program works with the text typed ahead in its input line', () => {
      const ahead = `${typed(text)}\u2022 Working (4s \u2022 esc to interrupt)\n`
      run([typed(text), ahead, ahead])
      assert.deepEqual(pressed, [])
      assert.deepEqual(findings(), [])
    })

    it('has Enter pressed once for the same text: a later run does not press it again', () => {
      run([typed(text)])
      run([typed(text)], { at: minutesAfter(NOW, 5) })
      assert.equal(pressed.length, 1)
      assert.equal(findings(minutesAfter(NOW, 5)).length, 1)
    })

    it('says what it would do with --dry-run, and does nothing', () => {
      assert.match(run([typed(text)], { isDryRun: true }).join('\n'), /would press Enter once/)
      assert.deepEqual([pressed, sleeps, readStuck(p.memberStuck)], [[], [], {}])
    })
  })

  describe('whose working directory is gone', () => {
    it('is reported at once, with the member and the path, and nothing is typed', () => {
      const gone = join(work, 'deleted-worktree')
      run([ready()], { dir: gone })
      assert.deepEqual([said, pressed, sleeps], [[], [], []])
      const [finding] = findings()
      assert.deepEqual([finding?.rule, finding?.subject], ['M-STUCK', 'CodexA'])
      assert.match(finding?.message ?? '', new RegExp(`CodexA runs in a folder that is gone: ${gone}`))
      assert.match(finding?.fix ?? '', /Restore the folder/)
    })

    it('is reported when the window says so, though the folder of its settings is there', () => {
      run(['  Error: invalid cwd: /work/app-wt/x\n'])
      assert.match(findings()[0]?.message ?? '', /runs in a folder that is gone/)
    })

    it('is not reported while the folder is there', () => {
      mkdirSync(join(work, 'wt'))
      run([ready()], { dir: join(work, 'wt') })
      assert.deepEqual(findings(), [])
    })
  })

  describe('waiting on a command it started', () => {
    const waiting = `${ready()}  2 background terminals running \u00b7 /ps to view \u00b7 /stop to close\n`
    const idle = [signal('CodexA', 'idle')]

    it('keeps that its window shows one, from the first look, and drops it when the window shows none', () => {
      run([waiting], { signals: idle })
      assert.deepEqual(readBackgrounds(p.memberBackground), { CodexA: { since: NOW.toISOString(), seenAt: NOW.toISOString() } })
      run([waiting], { at: minutesAfter(NOW, 10), signals: idle })
      assert.deepEqual(readBackgrounds(p.memberBackground), { CodexA: { since: NOW.toISOString(), seenAt: minutesAfter(NOW, 10).toISOString() } })
      run([ready()], { at: minutesAfter(NOW, 20), signals: idle })
      assert.deepEqual(readBackgrounds(p.memberBackground), {})
    })

    it('keeps what it knew when the window could not be read, and writes nothing on --dry-run', () => {
      run([waiting], { signals: idle })
      run([], { at: minutesAfter(NOW, 10), signals: idle })
      assert.equal(readBackgrounds(p.memberBackground).CodexA?.since, NOW.toISOString())
      run([], { at: minutesAfter(NOW, 12), signals: idle, isDryRun: true })
      run([ready()], { at: minutesAfter(NOW, 13), signals: idle, isDryRun: true })
      assert.equal(readBackgrounds(p.memberBackground).CodexA?.seenAt, NOW.toISOString())
    })
  })

  describe('busy with a window that does not change', () => {
    const busy = [signal('CodexA', 'busy')]

    it('is reported once its window has been the same for the minutes, though its timer counts', () => {
      run([working(12)], { signals: busy })
      assert.deepEqual(findings(), [])
      run([working(312)], { at: minutesAfter(NOW, SILENT_MINUTES - 1), signals: busy })
      assert.deepEqual(findings(minutesAfter(NOW, SILENT_MINUTES - 1)), [])
      const at = minutesAfter(NOW, SILENT_MINUTES)
      run([working(1812)], { at, signals: busy })
      const [finding] = findings(at)
      assert.match(finding?.message ?? '', /CodexA is busy but its window has not changed for 30 minutes/)
      assert.equal(finding?.minutes, 30)
      assert.deepEqual([said, pressed], [[], []])
    })

    it('starts again when the window changes, and is not watched when the member is not busy', () => {
      run([working(1)], { signals: busy })
      run([working(1).replace('Reviewing', 'Editing')], { at: minutesAfter(NOW, 29), signals: busy })
      run([working(1).replace('Reviewing', 'Editing')], { at: minutesAfter(NOW, 40), signals: busy })
      assert.deepEqual(findings(minutesAfter(NOW, 40)), [])
      run([ready()], { at: minutesAfter(NOW, 80), signals: [signal('CodexA', 'idle')] })
      assert.deepEqual(readStuck(p.memberStuck), {})
    })

    it('says nothing of a window that could not be read: an empty reading is not a window that stays the same', () => {
      run([working(12)], { signals: busy })
      run([], { at: minutesAfter(NOW, SILENT_MINUTES * 10), signals: busy })
      assert.deepEqual(findings(minutesAfter(NOW, SILENT_MINUTES * 10)), [])
      assert.deepEqual(readStuck(p.memberStuck), {})
    })

    it('does not count the time before a look that could not read the window, since the same words after it are not known to be the same as before', () => {
      run([working(12)], { signals: busy })
      run([], { at: minutesAfter(NOW, SILENT_MINUTES), signals: busy })
      run([working(900)], { at: minutesAfter(NOW, SILENT_MINUTES * 2), signals: busy })
      assert.deepEqual(findings(minutesAfter(NOW, SILENT_MINUTES * 2)), [])
    })

    describe('while the window shows a command it started still running', () => {
      const shell = (seconds: number): string => `${working(seconds)}  bypass permissions on \u00b7 1 shell \u00b7 \u2193 to manage\n`
      const terminals = (seconds: number): string => `${working(seconds)}  2 background terminals running \u00b7 /ps to view \u00b7 /stop to close\n`
      const reportedAt = (minutes: number, screen: (seconds: number) => string): number => {
        run([screen(1)], { signals: busy })
        run([screen(2)], { at: minutesAfter(NOW, minutes), signals: busy })
        return findings(minutesAfter(NOW, minutes)).length
      }

      it('waits two hours, not more (a stuck member behind a hung command is still found)', () => {
        assert.equal(SILENT_WITH_BACKGROUND_MINUTES, 120)
      })

      it('is not reported at the usual minutes, for a shell or a background terminal, but is at the longer limit', () => {
        for (const screen of [shell, terminals]) {
          assert.equal(reportedAt(SILENT_MINUTES, screen), 0)
          assert.equal(reportedAt(SILENT_WITH_BACKGROUND_MINUTES - 1, screen), 0)
          assert.equal(reportedAt(SILENT_WITH_BACKGROUND_MINUTES, screen), 1)
        }
      })

      it('keeps the usual minutes when the window shows no such command, and for another count in the line', () => {
        assert.equal(reportedAt(SILENT_MINUTES, working), 1)
        assert.equal(reportedAt(SILENT_MINUTES, (seconds) => `${working(seconds)}  3 files changed \u00b7 1 test shell script\n`), 1)
      })
    })

    it('is a busy member also when only the window says so', () => {
      run([working(1)])
      run([working(2)], { at: minutesAfter(NOW, 31) })
      assert.equal(findings(minutesAfter(NOW, 31)).length, 1)
    })
  })

  describe('as the lead hears of it', () => {
    it('is the finding of that member in place of its idle finding, and the others keep theirs', () => {
      run([withError])
      const idle = ['CodexA', 'SWE2'].map((name) => ({ name, state: 'idle' as const, since: minutesAfter(NOW, -120).toISOString() }))
      const context = { snapshot: { fetchedAt: NOW.toISOString(), items: [], openIssues: [] }, members: idle, acks: [], config: { ...base, members: ['CodexA', 'SWE2'] }, now: NOW, stuck: readStuck(p.memberStuck) } as unknown as Parameters<typeof lintAll>[0]
      const rules = lintAll(context).active.map((finding) => `${finding.rule}:${finding.subject}`)
      assert.ok(rules.includes('M-STUCK:CodexA'))
      assert.ok(!rules.includes('T-IDLE:CodexA'))
      assert.ok(rules.includes('T-IDLE:SWE2'))
    })

    it('is in the event log when it begins and when it ends', () => {
      run([withError])
      run([ready()], { at: minutesAfter(NOW, 5) })
      const events = readFileSync(p.events, 'utf8').trim().split('\n').map((line) => JSON.parse(line) as Record<string, unknown>)
      assert.deepEqual(events.map((event) => [event.type, event.name, event.kind]), [['stuck', 'CodexA', 'error'], ['unstuck', 'CodexA', undefined]])
    })

    it('leaves a member with no window, and a team with no launch section', () => {
      run([withError], { names: [] })
      assert.deepEqual(readStuck(p.memberStuck), {})
      const ports = fakePorts()
      assert.deepEqual(checkStuck(base, ports, { startFailuresPath: p.startFailures, paths: p, now: () => NOW, sleep: () => undefined, signals: () => [] }), [])
    })
  })
})
