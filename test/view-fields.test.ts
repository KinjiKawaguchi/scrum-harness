import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { bashActionReader } from '../src/adapters/github/action-reader.ts'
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
