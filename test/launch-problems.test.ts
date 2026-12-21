import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { claudeCodeLauncher } from '../src/adapters/claude-code/launch.ts'
import { codexLauncher } from '../src/adapters/codex/launch.ts'
import { parseConfig, type Config } from '../src/config.ts'
import { lintAll, loadContext } from '../src/findings/lint.ts'
import { memberCommand } from '../src/members/command.ts'
import { readLaunch } from '../src/members/config.ts'
import { answer, parseNewRequest } from '../src/requests/model.ts'
import { writeRequest } from '../src/requests/store.ts'
import { lintLaunchConfig } from '../src/members/launch-check.ts'
import type { LaunchPlan } from '../src/ports/index.ts'
import { paths } from '../src/store.ts'
import { sharedTicketAgentOf } from '../src/tickets/shared-agent.ts'
import { fakePorts } from './fake-ports.ts'
import { config as base, NOW } from './helpers.ts'

const dir = mkdtempSync(join(tmpdir(), 'scrum-launch-work-'))
const launchOf = (members: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({ tmuxSession: 'team', defaults: { model: 'model-a' }, members, ...extra })
const texts = (raw: unknown): readonly string[] => readLaunch(raw).problems.map((problem) => problem.text)

describe('launch.ticketAgent', () => {
  it('is kept as the name of the shared ticket assignee, with no launch.ticket needed', () => {
    const read = readLaunch(launchOf({}, { ticketAgent: 'AppWorker' }))
    assert.equal(read.launch?.ticketAgent, 'AppWorker')
    assert.equal(read.launch?.ticket, undefined)
    assert.deepEqual(read.problems, [])
  })

  it('is off, with a sentence that names the key, when it is not a name', () => {
    for (const bad of ['', ' x', 'a b', 7, null]) {
      const read = readLaunch(launchOf({}, { ticketAgent: bad }))
      assert.equal(read.launch?.ticketAgent, undefined)
      assert.match(read.problems.map((problem) => problem.text).join('\n'), /launch\.ticketAgent is not valid, so it is off/)
    }
  })

  it('does not stop the rest of the section, and the ticket worker of launch.ticket wins when both are there', () => {
    const read = readLaunch(launchOf({}, { ticketAgent: 'bad name' }))
    assert.equal(read.launch?.tmuxSession, 'team')
    const both = { ...base, launch: { ticket: { agent: 'Worker' }, ticketAgent: 'Other' } } as unknown as Config
    assert.equal(sharedTicketAgentOf(both), 'Worker')
    assert.equal(sharedTicketAgentOf({ ...base, launch: { ticketAgent: 'Other' } } as unknown as Config), 'Other')
    assert.equal(sharedTicketAgentOf(base), undefined)
  })
})

describe('what is said of a launch section that is not valid', () => {
  it('names the member, the key, what it takes, and what it is, for a product that is not one of the two', () => {
    assert.deepEqual(texts(launchOf({ Alice: { dir, product: 'claude' } })), ['launch.members.Alice.product must be one of claude-code, codex (it is "claude")'])
  })

  it('says that continuation is only for codex, with what the entry has and how to fix it', () => {
    assert.deepEqual(texts(launchOf({ Bob: { dir, product: 'claude-code', continuation: { text: 'go on' } } })), ['launch.members.Bob.continuation is only for product codex (product is "claude-code"; set "product": "codex" on the same entry, or remove continuation)'])
    assert.match(texts(launchOf({ Bob: { dir, continuation: { text: 'go on' } } }))[0] ?? '', /product is not set on this entry/)
  })

  it('says every problem at once, the two of one entry and those of other members and of the section', () => {
    const found = texts(launchOf({ Alice: { dir: 'rel', product: 'claude', continuation: { text: 'x' } }, Bob: { dir, sandbox: 'none', startupSeconds: 4, directory: '/x' } }, { mcp: { org: 'Acme', team: 'app' } }))
    assert.deepEqual(found.map((text) => text.split(' ')[0]), ['launch.members.Alice.dir', 'launch.members.Alice.product', 'launch.members.Alice.continuation', 'launch.members.Bob.directory', 'launch.members.Bob.sandbox', 'launch.members.Bob.startupSeconds', 'launch.mcp'])
    assert.match(found[3] ?? '', /is not a known key \(known: dir, brief, product/)
    assert.match(found[4] ?? '', /must be one of read-only, workspace-write, danger-full-access \(it is "none"\)/)
    assert.match(found[5] ?? '', /must be a whole number from 5 to 600 \(it is 4\)/)
    assert.match(found[6] ?? '', /^launch\.mcp is not valid, so it is off: it takes only org and team/)
  })

  it('leaves out only the member whose entry is wrong, and keeps the others, the defaults, and the features', () => {
    const read = readLaunch(launchOf({ Alice: { dir, product: 'claude' }, Bob: { dir, product: 'codex' } }, { funding: { command: ['/usr/bin/agency'] } }))
    assert.deepEqual(Object.keys(read.launch?.members ?? {}), ['Bob'])
    assert.deepEqual([read.launch?.defaults, read.launch?.funding?.command, read.launch?.tmuxSession], [{ model: 'model-a' }, ['/usr/bin/agency'], 'team'])
    assert.deepEqual(read.problems.map((problem) => problem.member), ['Alice'])
  })

  it('turns a feature off when it is wrong, and keeps the section and the members', () => {
    for (const feature of ['mcp', 'funding', 'budget']) {
      const read = readLaunch(launchOf({ Bob: { dir } }, { [feature]: 'nonsense' }))
      assert.deepEqual([Object.keys(read.launch?.members ?? {}), read.launch?.[feature as 'mcp']], [['Bob'], undefined], feature)
      assert.match(read.problems[0]?.text ?? '', new RegExp(`^launch\\.${feature} is not valid, so it is off`))
      assert.equal(read.problems[0]?.member, undefined)
    }
  })

  it('has no section when what the others depend on is wrong, and says which key', () => {
    const cases: readonly (readonly [Record<string, unknown>, RegExp])[] = [
      [{ tmuxSession: 'a:b' }, /^launch\.tmuxSession must be a name for tmux.*\(it is "a:b"\)/],
      [{ defaults: { model: 'model a' } }, /^launch\.defaults\.model must be letters, digits/],
      [{ members: { 'a/b': {} } }, /^launch\.members has a name that is not allowed: "a\/b"/],
      [{ members: 'Bob' }, /^launch\.members must be an object of member names to settings/],
      [{ ignoreWindows: 'home' }, /^launch\.ignoreWindows must be a list of window names/],
    ]
    for (const [change, pattern] of cases) {
      const read = readLaunch({ tmuxSession: 'team', members: { Bob: { dir } }, ...change })
      assert.equal(read.launch, undefined)
      assert.match(read.problems[0]?.text ?? '', pattern)
    }
    assert.deepEqual(readLaunch('launch').problems, [{ text: 'launch must be an object (it is "launch")' }])
  })

  it('has nothing to say of a valid section, or of none', () => {
    assert.deepEqual(readLaunch(launchOf({ Bob: { dir } })).problems, [])
    assert.deepEqual(readLaunch(undefined), { launch: undefined, problems: [] })
  })

  it('is carried by the configuration only when there is something to say', () => {
    const wrong = parseConfig({ ...base, launch: launchOf({ Alice: { dir, product: 'claude' }, Bob: { dir } }) })
    assert.deepEqual([Object.keys(wrong?.launch?.members ?? {}), wrong?.launchProblems?.map((problem) => problem.member)], [['Bob'], ['Alice']])
    assert.equal(parseConfig({ ...base, launch: launchOf({ Bob: { dir } }) })?.launchProblems, undefined)
  })
})

describe('the member commands with an entry that is not valid', () => {
  const LAUNCHERS = { 'claude-code': claudeCodeLauncher, codex: codexLauncher }
  const portsOf = (windows: readonly string[], started: LaunchPlan[] = []) => fakePorts({ members: { windows: () => windows, start: (_s: string, plan: LaunchPlan) => void started.push(plan), stop: () => undefined, screen: () => null, say: () => undefined, press: () => undefined }, launchers: LAUNCHERS })
  const configOf = (launch: unknown): Config => ({ ...(parseConfig({ ...base, members: ['Alice', 'Bob'], launch }) as Config) })
  const wrongAlice = launchOf({ Alice: { dir, product: 'claude', continuation: { text: 'go on' } }, Bob: { dir } })

  it('lists the problems with their keys, and still reads the windows of the other members', () => {
    const text = memberCommand(configOf(wrongAlice), portsOf(['Bob']), ['list'])
    assert.match(text, /^The launch section of the configuration has 2 problems \(a member whose entry is not valid is left out; the others are read as usual\):\n  - launch\.members\.Alice\.product must be one of claude-code, codex \(it is "claude"\)\n  - launch\.members\.Alice\.continuation is only for product codex/)
    assert.match(text, /Bob +member +running/)
    assert.match(text, /Alice +member +not running +\[no window\]/)
    assert.doesNotMatch(text, /could not be read/)
  })

  it('shows the launch problems and an answered request that waits for a member in one list', () => {
    const state = paths(mkdtempSync(join(tmpdir(), 'scrum-launch-answered-')))
    const made = parseNewRequest({ title: 'Which mock?', context: 'Two layouts.', options: [{ key: 'a', text: 'Wide' }, { key: 'b', text: 'Narrow' }] }, 'Bob', NOW, 'r-20261008-060000-aaaa')
    if (!made.ok) throw new Error(made.message)
    writeRequest(state, answer(made.value, { choice: 'b', text: 'Narrow' }, NOW, 'owner', 'owner'))
    const text = memberCommand(configOf(wrongAlice), portsOf(['Bob']), ['list'], {}, { startFailuresPath: state.startFailures, paths: state, now: () => NOW, sleep: () => undefined, signals: () => [] })
    assert.match(text, /^The launch section of the configuration has 2 problems/)
    assert.match(text, /Bob +member +running.*\[answered, waits for it: r-20261008-060000-aaaa 0 min\]/)
  })

  it('does not start the member on the defaults alone, says why, and starts the others', () => {
    const started: LaunchPlan[] = []
    const text = memberCommand(configOf(wrongAlice), portsOf(['home'], started), ['start', 'Alice', 'Bob'], {})
    assert.match(text, /Alice: not started: its launch entry is not valid:\n  - launch\.members\.Alice\.product must be one of claude-code, codex/)
    assert.match(text, /Bob: started/)
    assert.deepEqual(started.map((plan) => plan.name), ['Bob'])
    const all: LaunchPlan[] = []
    assert.match(memberCommand(configOf(wrongAlice), portsOf(['home'], all), ['start'], { all: true }), /Alice: not started: its launch entry is not valid/)
    assert.deepEqual(all.map((plan) => plan.name), ['Bob'])
  })

  it('says why there is no launch section, in place of "there is no launch section", when it is ignored for what is wrong in it', () => {
    const config = configOf({ tmuxSession: 'a:b', members: { Alice: { dir } } })
    assert.equal(config.launch, undefined)
    assert.match(memberCommand(config, portsOf([]), ['start', 'Alice'], {}), /^the launch section of the configuration is not valid, so it is ignored and there is no tmux session to start members in:\n  - launch\.tmuxSession must be a name for tmux/)
    assert.match(memberCommand(config, portsOf([]), ['stop', 'Alice'], {}), /no tmux session to stop members in:\n  - launch\.tmuxSession/)
    const list = memberCommand(config, portsOf([]), ['list'])
    assert.match(list, /The launch section of the configuration has a problem:\n  - launch\.tmuxSession/)
    assert.match(list, /\(the launch section of the configuration is not valid and is ignored\)/)
  })

  it('keeps the old words when there is no launch section at all', () => {
    assert.match(memberCommand(configOf(undefined), portsOf([]), ['start', 'Alice'], {}), /^there is no launch section in the configuration/)
  })
})

describe('the finding for a launch section that is not valid', () => {
  const configOf = (launch: unknown): Config => parseConfig({ ...base, members: ['Alice', 'Bob'], launch }) as Config

  it('is one high finding for each member whose entry is wrong, with every sentence of it, and one for the section', () => {
    const found = lintLaunchConfig(configOf(launchOf({ Alice: { dir, product: 'claude', permissions: 'all' }, Bob: { dir } }, { budget: 5 })))
    assert.deepEqual(found.map((finding) => [finding.rule, finding.severity, finding.subject]), [['M-LAUNCH-CONFIG', 'high', 'Alice'], ['M-LAUNCH-CONFIG', 'high', 'launch']])
    assert.match(found[0]?.message ?? '', /^The launch entry of Alice is not valid, so it is left out and cannot be started from here: launch\.members\.Alice\.product must be.*; launch\.members\.Alice\.permissions must be one of ask, skip/)
    assert.match(found[1]?.message ?? '', /^The launch section has a part that is not valid, which is off: launch\.budget is not valid/)
  })

  it('says that the section is ignored when it is, has a key that changes with what is said, and is not raised for a valid section', () => {
    const [first] = lintLaunchConfig(configOf({ tmuxSession: 'a:b', members: {} }))
    assert.match(first?.message ?? '', /^The launch section is not valid, so it is ignored: no windows are read and no member is started from here: launch\.tmuxSession/)
    const [other] = lintLaunchConfig(configOf({ tmuxSession: 'a b', members: {} }))
    assert.notEqual(first?.key, other?.key)
    assert.deepEqual(lintLaunchConfig(configOf(launchOf({ Bob: { dir } }))), [])
    assert.deepEqual(lintLaunchConfig(configOf(undefined)), [])
  })

  it('reaches the lead through lint', () => {
    const config = configOf(launchOf({ Alice: { dir, product: 'claude' } }))
    const result = lintAll(loadContext(paths(mkdtempSync(join(tmpdir(), 'scrum-launch-state-'))), config, new Date(), fakePorts().sessions, null))
    assert.equal(result.active.some((finding) => finding.rule === 'M-LAUNCH-CONFIG' && finding.subject === 'Alice'), true)
  })
})
