import assert from 'node:assert/strict'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { after, describe, it } from 'node:test'
import { bashActionReader } from '../src/adapters/github/action-reader.ts'
import { hookFromCopy } from '../src/hooks/from-copy.ts'
import { saveSnapshot } from '../src/board/snapshot.ts'
import { parseConfig, type Config } from '../src/config.ts'
import { talkOf } from '../src/agency-runtime/config.ts'
import { handleHook, type HookDeps } from '../src/hooks/handlers.ts'
import { paths } from '../src/store.ts'
import { saveTicketSessions } from '../src/tickets/sessions.ts'
import { BOARD_FIELDS, EVERY_ENTRY, fieldsOf, JUDGEMENT_FIELDS, judgementConfig, SESSION_FIELDS, type Fields } from '../src/view/fields.ts'
import { judgedFrom } from '../src/view/judged.ts'
import { readCopy, type JudgementCopy } from '../src/view/read.ts'
import { writeBoardCopy, writeSettingsCopy } from '../src/view/write.ts'
import { buildJudgePorts } from '../src/wiring.ts'
import { fakePorts } from './fake-ports.ts'
import { config as base, issue, NOW, pr, snapshot } from './helpers.ts'
import { world as talkWorld } from './talk-fixture.ts'

const TOP = realpathSync(mkdtempSync(join(tmpdir(), 'scrum-view-')))
const KEYS = join(TOP, 'merge-keys')
const MACHINE_KEYS = join(TOP, 'machine-keys')
const WORK = join(TOP, 'work')
for (const folder of [KEYS, MACHINE_KEYS, WORK]) mkdirSync(folder, { recursive: true })
writeFileSync(join(WORK, 'body.md'), 'no owner line\n')

const launch = {
  tmuxSession: 'team',
  defaults: { model: 'model-a' },
  members: { Lead: { dir: WORK }, Alice: { dir: WORK } },
  mcp: { command: '/bin/agency', org: 'acme', team: 'app' },
  ticket: {
    worktrees: join(TOP, 'tickets'),
    repos: { 'example-org/app': WORK },
    agent: 'AppWorker',
    branchPrefix: 'ticket/',
    daemonLogins: [],
    maxSessions: 2,
    handoffLabel: 'merge-ready',
    requiredChecks: ['pr-result'],
    machines: { box: { hostname: 'box', keys: { agency: '/opt/agency/bin/agency', dir: MACHINE_KEYS } } },
  },
}
const parsed = parseConfig({
  ...base,
  techlead: 'Lead',
  members: ['Alice'],
  launch,
  mergeNotice: { logins: ['merge-bot'], label: 'merge-ready', keyDirs: [KEYS] },
  runtime: { talk: { enabled: true, rootKey: talkWorld().root.publicKey, owner: 'owner', org: 'acme', team: 'app' } },
  sprint: { checkpoints: ['10:00'], utcOffset: '+09:00', pointsField: 'Points', pointBudgets: { '1': 1, '2': 1, '3': 2 } },
  alerts: { enabled: true, liaison: 'Liaison' },
  wipLimit: 1,
  scripts: { setStatus: 'set-status', setReason: 'set-reason', setAssignee: 'set-assignee', bulkStatus: 'bulk-status', clearValue: '-' },
}) as Config
const full: Config = { ...parsed, guardedNames: ['Helper'] }

/** A copy, with every read of a name that its list does not hold written down: a field the judgement reads and the copy does not hold fails the test. */
function watched(value: unknown, fields: Fields, path: string, unlisted: Set<string>): unknown {
  if (fields === true || typeof value !== 'object' || value === null) return value
  if (Array.isArray(value)) return value.map((one) => watched(one, fieldsOf(fields, EVERY_ENTRY) ?? {}, path, unlisted))
  return new Proxy(value as Readonly<Record<string, unknown>>, {
    get(target, name) {
      if (typeof name !== 'string') return Reflect.get(target, name)
      const wanted = fieldsOf(fields, name)
      if (wanted === undefined) {
        unlisted.add(`${path}${name}`)
        return undefined
      }
      return watched(target[name], wanted, `${path}${name}.`, unlisted)
    },
  })
}

const bash = (command: string) => ({ tool_name: 'Bash', cwd: WORK, tool_input: { command } })
const tool = (name: string, input: Readonly<Record<string, string>>) => ({ tool_name: name, cwd: WORK, tool_input: input })

const CALLS = [
  bash('ls'),
  bash('gh pr merge 12'),
  bash('gh issue close 3'),
  bash('gh project item-edit --id x --field-id y'),
  bash('gh pr create --title t --body b'),
  bash('gh pr create --title t --body-file body.md'),
  bash('gh pr edit 12 --add-label merge-ready'),
  bash('git push origin HEAD'),
  bash('./set-status app#43 "In Progress"'),
  bash('./set-status 102 Done'),
  bash('./set-reason 43 None'),
  bash('./set-assignee 43 -'),
  bash('./bulk-status "In Progress" app#43 app#44'),
  bash('SCRUM_GUARD=off gh issue close 3'),
  bash('scrum runtime {}'),
  bash(`cat ${KEYS}/merge.pem`),
  bash(`ls ${MACHINE_KEYS}`),
  bash('/bin/agency mcp --org acme --team app --as Alice'),
  bash('cat "$HOME/.claude/scrum/config.json"'),
  tool('Read', { file_path: join(KEYS, 'merge.pem') }),
  tool('Edit', { file_path: join(WORK, 'a.ts') }),
  tool('Grep', { pattern: 'x', path: TOP }),
  tool('Write', { file_path: join(TOP, 'state', 'config.json') }),
]

const NAMES = ['Lead', 'Alice', 'app-42', 'Helper', 'Liaison', 'Someone']

// With an epic by its sub-issues and one by what another item says, so that the count of the limit reads both.
const BOARD = snapshot([
  issue(42, { status: 'In Progress', assignee: 'Alice', title: 'a title' }),
  issue(43, { status: 'Next' }),
  issue(44, { status: 'Next' }),
  issue(45, { status: 'In Progress', subIssues: 2 }),
  issue(46, { status: 'Next', epic: 'app#44' }),
  pr(102, { state: 'OPEN' }),
])
const SESSIONS = [{ name: 'app-42', ticket: { repo: 'app', number: 42 }, repo: 'example-org/app', branch: 'ticket/app-42', base: 'main', worktree: WORK, startedAt: NOW.toISOString() }]

/** The answers to every call, for every name. With `judged`, the board and the sessions come from it, and the state folder holds neither. */
function answers(config: Config, judged?: HookDeps['judged']): readonly string[] {
  const p = paths(mkdtempSync(join(TOP, 'state-')))
  if (judged === undefined) {
    saveSnapshot(p, BOARD)
    saveTicketSessions(p.ticketSessions, SESSIONS)
  }
  return NAMES.flatMap((name) => {
    const deps: HookDeps = {
      p,
      config,
      ...(judged === undefined ? {} : { judged }),
      now: NOW,
      identity: { sessionId: `sid-${name}`, name, pid: null },
      ports: { actions: bashActionReader(config), code: fakePorts().code, sessions: fakePorts().sessions },
      spawnRefresh: () => undefined,
      spawnMoveRefused: () => undefined,
      spawnCheckpoint: () => undefined,
    }
    // Each state folder has its own name, which a refusal may say.
    return CALLS.map((call) => JSON.stringify(handleHook('PreToolUse', call, deps).stdout ?? null).replaceAll(p.dir, 'STATE'))
  })
}

const writtenCopy = (): JudgementCopy => {
  const dir = mkdtempSync(join(TOP, 'copy-'))
  writeBoardCopy(dir, BOARD)
  writeSettingsCopy(dir, { config: full, isKeptOut: true, ticketSessions: SESSIONS, fundingDirs: { at: '', claude: [], codex: [] } }, NOW)
  const read = readCopy(dir, process.getuid?.() ?? 0, () => null)
  assert.ok('copy' in read, JSON.stringify(read))
  return read.copy
}

describe('the copy of the configuration for the judgement before a tool call', () => {
  const unlisted = new Set<string>()
  const fromCopy = answers(watched(judgementConfig(full), JUDGEMENT_FIELDS, '', unlisted) as Config)
  const fromFull = answers(full)

  it('is compared over settings that are all in effect', () => {
    assert.deepEqual(parsed.launchProblems ?? [], [])
    assert.ok(full.launch?.ticket !== undefined && full.sprint !== undefined && full.mergeNotice !== undefined && talkOf(full) !== null)
  })

  it('answers every call as the whole configuration does', () => {
    assert.deepEqual(fromCopy, fromFull)
    assert.ok(fromFull.filter((answer) => answer.includes('"deny"')).length > NAMES.length, 'the calls are to meet refusals, or they compare nothing')
  })

  it('answers every call the same from the files of a copy, with no board and no sessions in the state folder', () => {
    const copy = writtenCopy()
    assert.deepEqual(answers(copy.config, judgedFrom(copy)), fromFull)
    for (const words of ['at the limit', 'no story points']) assert.ok(fromFull.some((answer) => answer.includes(words)), `the calls are to meet "${words}"`)
  })

  it('holds every field that the judgement reads', () => {
    assert.deepEqual([...unlisted], [])
  })

  it('holds every field of the board and of the sessions that the judgement reads', () => {
    const missed = new Set<string>()
    const copy = writtenCopy()
    const judged = judgedFrom({
      ...copy,
      board: watched(copy.board, BOARD_FIELDS, 'board.', missed) as JudgementCopy['board'],
      ticketSessions: watched(copy.ticketSessions, SESSION_FIELDS, 'session.', missed) as JudgementCopy['ticketSessions'],
    })
    assert.deepEqual(answers(copy.config, judged), fromFull)
    assert.deepEqual([...missed], [])
  })

  it('holds what the ports of the judgement are built from', () => {
    const missed = new Set<string>()
    const funded = { ...full, claudeConfigDirs: [join(TOP, 'claude')], launch: { ...full.launch, funding: { command: ['/bin/agency', 'funding'] } } } as Config
    const ports = buildJudgePorts(watched(judgementConfig(funded), JUDGEMENT_FIELDS, '', missed) as Config, { at: '', claude: [join(TOP, 'funded')], codex: [] })
    assert.equal(ports.sessions.find('no-such-session').name, null)
    assert.equal(ports.actions.actionsOf({ tool: 'Bash', input: { command: './set-status 43 Done' } }).length, 1)
    assert.deepEqual([...missed], [])
  })

  it('holds nothing but the listed fields, and nothing of the adapters', () => {
    // A team whose board comes from a module is not switched to the copy: what a module reads of the configuration cannot be told.
    const copy = judgementConfig({ ...full, adapters: { module: '/opt/board.mjs', options: { token: 'not-for-the-copy' } } })
    assert.equal(copy.adapters, undefined)
    assert.deepEqual(Object.keys(copy).filter((name) => fieldsOf(JUDGEMENT_FIELDS, name) === undefined), [])
    assert.equal(copy.launch?.members, undefined)
    assert.deepEqual(Object.keys(copy.mergeNotice ?? {}), ['keyDirs'])
    assert.ok(!JSON.stringify(copy).includes('not-for-the-copy'))
  })

  it('keeps that a section is there when none of its fields is', () => {
    const copy = judgementConfig({ ...full, mergeNotice: parseConfig({ ...base, mergeNotice: { logins: ['merge-bot'], label: 'merge-ready' } })?.mergeNotice })
    assert.deepEqual(copy.mergeNotice, {})
  })
})

const ME = process.getuid?.() ?? 0

/** A machine whose marker says that the calls of the team `loom` are judged from a copy, with that copy written. */
function switched(marked: Readonly<Record<string, unknown>> = {}) {
  const top = mkdtempSync(join(TOP, 'switched-'))
  const [stateRoot, viewRoot, dropRoot] = ['state', 'view', 'drop'].map((name) => join(top, name)) as [string, string, string]
  const [stateDir, viewDir, dropDir] = [join(stateRoot, 'loom'), join(viewRoot, 'loom'), join(dropRoot, 'loom')]
  for (const folder of [stateDir, viewDir, join(dropDir, 'identity')]) mkdirSync(folder, { recursive: true })
  writeBoardCopy(viewDir, BOARD)
  writeSettingsCopy(viewDir, { config: full, isKeptOut: true, ticketSessions: SESSIONS, fundingDirs: { at: '', claude: [], codex: [] } }, NOW)
  const path = join(top, 'view.json')
  writeFileSync(path, JSON.stringify({ stateRoot, viewRoot, dropRoot, serviceUid: ME, ...marked }), { mode: 0o644 })
  const marker = { path, owners: [ME] }
  // The product's record names the session `sid-<name>` by that name.
  const sessions = { ...fakePorts().sessions, find: (sessionId: string) => ({ name: sessionId.replace(/^sid-/, ''), pid: null }) }
  const hook = (event: string, dir: string, read: () => Promise<string>) =>
    hookFromCopy({ event, p: { ...paths(dir), viewMarker: marker }, read, now: () => NOW, portsOf: (config) => ({ actions: bashActionReader(config), sessions }) })
  /** What the hook answers to a call of the session of a name, which is started with that name or, without `isGiven`, is known by the product's record alone. */
  const answer = async (dir: string, name: string, call: unknown, isGiven = true): Promise<string> => {
    if (isGiven) process.env.SCRUM_NAME = name
    else delete process.env.SCRUM_NAME
    const result = await hook('PreToolUse', dir, async () => JSON.stringify({ ...(call as object), session_id: `sid-${name}` }))
    return JSON.stringify(result?.stdout ?? null)
  }
  const answersAt = async (dir: string, isGiven = true): Promise<readonly string[]> => {
    const got: string[] = []
    for (const name of NAMES) for (const call of CALLS) got.push((await answer(dir, name, call, isGiven)).replaceAll(dir, 'STATE'))
    return got
  }
  return { top, stateRoot, stateDir, viewDir, dropDir, hook, answer, answersAt }
}

describe('the hook before a tool call of a team that is judged from a copy', () => {
  const fromFull = answers(full)
  const saved = process.env.SCRUM_NAME
  after(() => (saved === undefined ? delete process.env.SCRUM_NAME : (process.env.SCRUM_NAME = saved)))

  it('answers every call as the state folder does, with that folder closed, and refuses through a link that cannot be followed', { skip: ME === 0 && 'root opens a folder of any mode' }, async () => {
    const m = switched()
    const linked = join(m.top, 'linked')
    symlinkSync(m.stateDir, linked)
    chmodSync(m.stateRoot, 0o000)
    try {
      for (const dir of [m.stateDir, `${m.stateDir}/../loom`]) assert.deepEqual(await m.answersAt(dir), fromFull, dir)
      assert.deepEqual(await m.answersAt(m.stateDir, false), fromFull, 'with no name given to the session')
      for (const answer of await m.answersAt(linked)) assert.match(answer, /"deny".*cannot be told/)
    } finally {
      chmodSync(m.stateRoot, 0o700)
    }
    assert.deepEqual(readdirSync(m.stateDir), [])
    assert.deepEqual(readdirSync(join(m.dropDir, 'identity')), [])
    assert.equal(existsSync(join(m.dropDir, 'log', 'errors.log')), false)
  })

  it('judges by no record of a name that the drop folder holds', async () => {
    const m = switched()
    for (const claimed of [null, 'Someone', 'Lead']) {
      for (const name of NAMES) writeFileSync(join(m.dropDir, 'identity', `sid-${name}.json`), JSON.stringify({ name: claimed, pid: null, role: 'none', checkedAt: NOW.toISOString() }))
      for (const isGiven of [true, false]) assert.deepEqual(await m.answersAt(m.stateDir, isGiven), fromFull, `${claimed} ${isGiven}`)
    }
  })

  it('keeps the drop folder and the copy from an agent of the team as the stores of the state folder are kept', async () => {
    const m = switched()
    const writes = (folder: string) => [tool('Write', { file_path: join(folder, 'a.json') }), bash(`echo x > ${join(folder, 'a.json')}`), bash(`rm -rf ${folder}`), bash(`cd ${folder} && echo x > a.json`)]
    for (const name of ['Lead', 'Alice', 'app-42']) {
      for (const folder of [join(m.dropDir, 'identity'), m.viewDir]) {
        for (const call of writes(folder)) assert.match(await m.answer(m.stateDir, name, call), /"deny"/, `${name} ${JSON.stringify(call.tool_input)}`)
      }
    }
    for (const call of writes(join(m.top, 'elsewhere'))) assert.equal(await m.answer(m.stateDir, 'Alice', call), 'null')
  })

  it('refuses a link to a folder above them, a move and a removal of it, and code that writes into one of them', async () => {
    const m = switched()
    const [dropRoot, viewRoot] = [dirname(m.dropDir), dirname(m.viewDir)]
    const answerTo = (command: string): Promise<string> => m.answer(m.stateDir, 'Alice', bash(command))
    const above = [dropRoot, viewRoot].flatMap((folder) => [`ln -s ${folder} n`, `ln -s ${folder} n && echo x > n/loom/a.json`, `mv ${folder} ${folder}.old`, `rm -rf ${folder}`])
    for (const command of [...above, ...[m.dropDir, m.viewDir].map((folder) => `python3 -c "open('${join(folder, 'a.json')}','w')"`)]) assert.match(await answerTo(command), /"deny"/, command)
    for (const command of [`ls ${dropRoot} ${viewRoot}`, `python3 -c "print(open('${join(m.viewDir, 'a.json')}').read())"`, `ln -s ${join(m.top, 'elsewhere')} n`]) assert.equal(await answerTo(command), 'null', command)
  })

  it('refuses a call, and says why, where the copy or the marker cannot be believed', async () => {
    const call = async () => JSON.stringify(CALLS[0])
    const reason = async (m: ReturnType<typeof switched>) => JSON.stringify((await m.hook('PreToolUse', m.stateDir, call))?.stdout)
    const short = switched({ serviceUid: 'svc' })
    assert.match(await reason(short), /"deny".*does not name the account that writes the copies/)
    const others = switched({ serviceUid: ME + 1 })
    assert.match(await reason(others), /"deny".*does not belong to root or to the account/)
    const gone = switched()
    rmSync(gone.viewDir, { recursive: true })
    assert.match(await reason(gone), /"deny".*view\/loom/)
  })

  it('says nothing at any other event and reads no input, and leaves a team with no copy to the caller', async () => {
    const m = switched()
    const untouched = async (): Promise<string> => assert.fail('the input is not to be read')
    for (const event of ['SessionStart', 'PostToolUse', 'Stop']) assert.deepEqual(await m.hook(event, m.stateDir, untouched), { exitCode: 0 })
    assert.deepEqual(readdirSync(m.stateDir), [])
    const outside = mkdtempSync(join(TOP, 'outside-'))
    assert.equal(await m.hook('PreToolUse', outside, untouched), null)
    const unmarked = await hookFromCopy({ event: 'PreToolUse', p: { ...paths(outside), viewMarker: { path: join(m.top, 'no-marker'), owners: [ME] } }, read: untouched, now: () => NOW, portsOf: () => assert.fail('no ports') })
    assert.equal(unmarked, null)
    assert.deepEqual(readdirSync(outside), [])
  })
})
