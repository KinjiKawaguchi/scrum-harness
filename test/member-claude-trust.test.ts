import { beforeEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { claudeCodeLauncher } from '../src/adapters/claude-code/launch.ts'
import { codexLauncher } from '../src/adapters/codex/launch.ts'
import type { Config } from '../src/config.ts'
import { memberCommand, type WatchdogDeps } from '../src/members/command.ts'
import { parseLaunch } from '../src/members/config.ts'
import { lintStartFailures } from '../src/members/rules.ts'
import { readStartFailures } from '../src/members/start-failures.ts'
import { formatReport, memberReport, waitingQuestions } from '../src/members/list.ts'
import { claudeTrustKey, screenQuestion } from '../src/members/trust.ts'
import { watchdogOf } from '../src/members/watchdog.ts'
import { paths, type Paths } from '../src/store.ts'
import type { SessionSignal } from '../src/team/types.ts'
import { fakePorts } from './fake-ports.ts'
import { config as base, NOW } from './helpers.ts'

/** The screen Claude Code 2.1.332 shows the first time a login runs in a folder, as tmux captures it. "No, exit" is focused when it opens. */
const question = (folder: string, focused: 'No, exit' | 'Yes, I trust this folder', extra = ''): string =>
  [
    ' Accessing workspace:',
    '',
    ` ${folder}`,
    '',
    " Quick safety check: Is this a project you created or one you trust? (Like your own code, a well-known open",
    " source project, or work from your team). If not, take a moment to review what's in this folder first.",
    '',
    extra,
    " Claude Code'll be able to read, edit, and execute files here.",
    '',
    ' Security guide',
    '',
    focused === 'No, exit' ? ' \u276F No, exit' : '   No, exit',
    focused === 'Yes, I trust this folder' ? ' \u276F Yes, I trust this folder' : '   Yes, I trust this folder',
    '',
    ' Enter to confirm \u00B7 Esc to cancel',
  ].join('\n')

const signal = (name: string, updatedAt: Date): SessionSignal => ({ sessionId: `s-${name}`, name, state: 'idle', since: updatedAt.toISOString(), updatedAt: updatedAt.toISOString(), isAlive: true, nameSince: null })

function clock(start: Date = NOW) {
  let at = start.getTime()
  return { now: () => new Date(at), sleep: (milliseconds: number) => void (at += milliseconds) }
}

describe('which key Claude Code\'s question about a folder gets', () => {
  const dir = mkdtempSync(join(tmpdir(), 'scrum-claude-trust-'))

  it('is Down while "No, exit" is focused, and Enter once "Yes, I trust this folder" is', () => {
    assert.equal(claudeTrustKey(question(dir, 'No, exit'), dir), 'Down')
    assert.equal(claudeTrustKey(question(dir, 'Yes, I trust this folder'), dir), 'Enter')
  })

  it('reads the folder as the system names it (the screen shows /private/tmp for /tmp), and a long path that the window wrapped', () => {
    assert.equal(claudeTrustKey(question(realpathSync(dir), 'No, exit'), dir), 'Down')
    const half = Math.floor(dir.length / 2)
    assert.equal(claudeTrustKey(question(`${dir.slice(0, half)}\n ${dir.slice(half)}`, 'No, exit'), dir), 'Down')
  })

  it('reads the question as an 80-column window breaks it, even between "trust" and its question mark (as tmux showed it on Linux)', () => {
    // a window of a session made without a terminal is 80 columns wide
    const wrapped = [
      ' Accessing workspace:',
      '',
      ` ${dir}`,
      '',
      ' Quick safety check: Is this a project you created or one you trust',
      '? (Like your own code, a well-known open',
      ' source project, or work from your team). If not, take a moment to',
      "review what's in this folder first.",
      '',
      " Claude Code'll be able to read, edit, and execute files here.",
      '',
      ' Security guide',
      '',
      ' \u276F No, exit',
      '   Yes, I trust this folder',
      '',
    ].join('\n')
    assert.equal(claudeTrustKey(wrapped, dir), 'Down')
    assert.equal(claudeTrustKey(wrapped.replace(' \u276F No, exit\n   Yes', '   No, exit\n \u276F Yes'), dir), 'Enter')
    assert.match(screenQuestion(wrapped) ?? '', /Claude Code's question/)
    assert.match(screenQuestion('  Do you trust the contents of this dir\nectory? Working with untrusted contents') ?? '', /Codex's question/)
    // a folder that brings code is still left alone when the line that says so is broken
    assert.equal(claudeTrustKey(wrapped.replace('Security guide', 'This folder configures hooks that can run comm\nands without asking'), dir), null)
  })

  it('is null for a folder that is not the member\'s, for the longer form that brings settings that run code, and for any other screen', () => {
    assert.equal(claudeTrustKey(question('/somewhere/else', 'No, exit'), dir), null)
    assert.equal(claudeTrustKey(question(`${dir}/sub`, 'No, exit'), dir), null)
    assert.equal(claudeTrustKey(question(dir, 'No, exit', ' This folder configures hooks that can run commands without asking, declared in .claude/settings.json'), dir), null)
    assert.equal(claudeTrustKey(question(dir, 'No, exit', ' This folder configures MCP servers: db'), dir), null)
    assert.equal(claudeTrustKey('Do you trust the contents of this directory?\n\u203A 1. Yes, continue', dir), null)
    assert.equal(claudeTrustKey(null, dir), null)
    assert.equal(claudeTrustKey(question(dir, 'No, exit').replace('\u276F', ' '), dir), null)
  })

  it('names the question a window waits at, for the failure message', () => {
    assert.match(screenQuestion(question(dir, 'No, exit')) ?? '', /Claude Code's question whether to trust the folder/)
    assert.match(screenQuestion('Do you trust the contents of this directory?') ?? '', /Codex's question/)
    const imports = ' Important: Only use Claude Code with files you trust. Accessing\n untrusted files may pose security risks\n\n \u276F No, disable external imports\n   Yes, allow external imports\n'
    assert.match(screenQuestion(imports) ?? '', /Claude Code's question whether to allow the instruction files' imports from outside the folder.*launch\.ticket\.trustedImports/)
    assert.equal(claudeTrustKey(imports, dir), null, 'the harness does not answer it from the member watchdog')
    assert.equal(screenQuestion('Try "create a util logging.py that..."'), null)
  })
})

describe('starting a Claude Code member at the question about its folder', () => {
  let p: Paths
  let dir: string
  beforeEach(() => {
    p = paths(mkdtempSync(join(tmpdir(), 'scrum-claude-trust-state-')))
    mkdirSync(join(p.dir, 'cache'), { recursive: true })
    dir = mkdtempSync(join(tmpdir(), 'scrum-claude-trust-dir-'))
  })

  const config = (spec: Record<string, unknown>): Config => ({ ...base, members: ['ClaudeA'], launch: parseLaunch({ tmuxSession: 'team', members: { ClaudeA: { dir, startupSeconds: 20, startupRetries: 0, ...spec } } }) })

  /** A window that shows the question with "No, exit" focused, moves the focus on Down and takes Enter at "Yes" (ignoring the first `ignored` keys, as the question does just after it opens), and then the member shows a sign of life. */
  function run(spec: Record<string, unknown>, shown: string = dir, ignored = 0) {
    const presses: string[] = []
    let focused: 'No, exit' | 'Yes, I trust this folder' = 'No, exit'
    let isAnswered = false
    const time = clock()
    const press = (_session: string, _name: string, key: string): void => {
      presses.push(key)
      if (presses.length <= ignored) return
      if (key === 'Down') focused = 'Yes, I trust this folder'
      if (key === 'Enter' && focused === 'Yes, I trust this folder') isAnswered = true
    }
    const ports = fakePorts({ members: { windows: () => ['home'], start: () => undefined, stop: () => undefined, screen: () => (isAnswered ? 'Try "create a util logging.py that..."' : question(shown, focused)), say: () => undefined, press }, launchers: { 'claude-code': claudeCodeLauncher, codex: codexLauncher } })
    const deps: WatchdogDeps = { startFailuresPath: p.startFailures, now: time.now, sleep: time.sleep, signals: () => (isAnswered ? [signal('ClaudeA', time.now())] : []) }
    return { text: memberCommand(config(spec), ports, ['start', 'ClaudeA'], {}, deps), presses }
  }

  it('answers Down and then Enter for a member that is set to have it answered', () => {
    const { text, presses } = run({ trustDirectory: true })
    assert.deepEqual(presses, ['Down', 'Enter'])
    assert.match(text, /shows a sign of life/)
  })

  it('sends a key again when the question did not take it, and gives up after a few', () => {
    assert.deepEqual(run({ trustDirectory: true }, dir, 1).presses, ['Down', 'Down', 'Enter'])
    const stuck = run({ trustDirectory: true }, dir, 99)
    assert.equal(stuck.presses.length, 6)
    assert.match(stuck.text, /no sign of life/)
  })

  it('leaves the question alone without trustDirectory, for another folder, and says what the window waited at', () => {
    const left = run({})
    assert.deepEqual(left.presses, [])
    assert.match(left.text, /no sign of life.*Its window showed: .*Enter to confirm.*It is waiting at Claude Code's question whether to trust the folder/)
    const other = run({ trustDirectory: true }, '/somewhere/else')
    assert.deepEqual(other.presses, [])
    assert.match(other.text, /waiting at Claude Code's question/)
  })

  it('keeps the question in the finding, as what the window showed', () => {
    run({})
    const [failure] = readStartFailures(p.startFailures)
    assert.match(failure?.screen ?? '', /Yes, I trust this folder/)
    const [finding] = lintStartFailures(readStartFailures(p.startFailures), [{ name: 'ClaudeA', state: 'unknown', since: null }])
    assert.match(finding?.message ?? '', /Its window showed: .*Yes, I trust this folder/)
  })

  it('watches a member that is to have it answered even when no startupSeconds is set', () => {
    assert.deepEqual(watchdogOf({ trustDirectory: true }), { seconds: 60, retries: 2 })
    assert.equal(watchdogOf({}), null)
  })
})

describe('member list for a member that waits at a question', () => {
  const dir = '/work/team'
  const config = (): Config => ({ ...base, members: ['ClaudeA', 'ClaudeB'], launch: parseLaunch({ tmuxSession: 'team', members: { ClaudeA: { dir }, ClaudeB: { dir } } }) })

  it('says what a running member that has not been heard from waits at, and only for it', () => {
    const screens: Record<string, string> = { ClaudeA: question(dir, 'No, exit'), ClaudeB: 'Try "create a util logging.py that..."' }
    const asked: string[] = []
    const ports = fakePorts({ members: { windows: () => ['home', 'ClaudeA', 'ClaudeB'], start: () => undefined, stop: () => undefined, screen: (_s: string, name: string) => (asked.push(name), screens[name] ?? null), say: () => undefined, press: () => undefined } })
    const text = memberCommand(config(), ports, ['list'])
    assert.match(text, /ClaudeA\s+member\s+running \(unknown, waiting at Claude Code's question whether to trust the folder\)/)
    assert.match(text, /ClaudeB\s+member\s+running \(unknown\) *$/m)
    assert.deepEqual(asked.toSorted(), ['ClaudeA', 'ClaudeB'])
  })

  it('does not read the window of a member that has a live session, or that does not run', () => {
    const live: SessionSignal = { ...signal('ClaudeA', NOW), state: 'busy' }
    const report = memberReport(config(), ['home', 'ClaudeA'], [live])
    assert.deepEqual([...waitingQuestions(report, () => assert.fail('the window must not be read'))], [])
  })

  it('shows nothing extra when there is no question', () => {
    const report = memberReport(config(), ['home', 'ClaudeA'], [])
    assert.doesNotMatch(formatReport(report, [], new Map(), waitingQuestions(report, () => 'nothing special')), /waiting at/)
  })
})
