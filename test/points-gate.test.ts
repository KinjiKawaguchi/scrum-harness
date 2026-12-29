import { beforeEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { bashActionReader } from '../src/adapters/github/action-reader.ts'
import { saveSnapshot } from '../src/board/snapshot.ts'
import { parseConfig, type Config } from '../src/config.ts'
import { handleHook, type HookDeps } from '../src/hooks/handlers.ts'
import { pointsGateReason } from '../src/hooks/points-gate.ts'
import { paths, type Paths } from '../src/store.ts'
import { firstPrompt } from '../src/tickets/first-prompt.ts'
import { saveTicketSessions, type TicketSession } from '../src/tickets/sessions.ts'
import { fakePorts } from './fake-ports.ts'
import { config as base, issue, NOW, snapshot } from './helpers.ts'

const sprint = { checkpoints: ['10:00'], utcOffset: '+09:00', pointsField: 'Points', pointBudgets: { '1': 1, '2': 1, '3': 2, '5': 3, '8': 5 } }
const ticket = { worktrees: '/w', repos: { 'example-org/app': '/r' }, agent: 'AppWorker', maxSessions: 4, handoffLabel: 'merge-ready' }
const withLaunch = { ...base, launch: { tmuxSession: 'team', defaults: { model: 'model-a' }, members: { TechLead: { dir: '/x' } }, ticket } }
const config = parseConfig({ ...withLaunch, sprint }) as Config
const session: TicketSession = { name: 'app-42', ticket: { repo: 'app', number: 42 }, branch: 'ticket/app-42', base: 'main', worktree: '/w/app-42', startedAt: NOW.toISOString() }
const unpointed = snapshot([issue(42, { status: 'In Progress' })])
const pointed = snapshot([issue(42, { status: 'In Progress', points: 3 })])

describe('pointsGateReason', () => {
  const held = (command: string, over: { session?: TicketSession | undefined; board?: ReturnType<typeof snapshot> | null; on?: Config } = {}): string | null =>
    pointsGateReason(command, 'session' in over ? over.session : session, 'board' in over ? (over.board ?? null) : unpointed, over.on ?? config)

  it('holds a commit, a push, a pull request and the hand-over label while the ticket has no points', () => {
    for (const command of ['git commit -m x', 'git -C /w/app-42 commit -am x', 'git push origin HEAD', 'git add . && git commit -m x', 'gh pr create --title t', 'gh pr edit 9 --add-label merge-ready', 'gh pr edit 9 --add-label=merge-ready', 'FOO=1 git push', 'env git commit -m x']) {
      assert.match(held(command) ?? '', /is held: app#42 has no story points yet/, command)
    }
  })

  it('holds every name of the command that opens a pull request, and the hand-over label, wherever the options of `gh` stand', () => {
    const places = (verb: string, rest: string): readonly string[] => [
      `gh pr ${verb} ${rest}`,
      `gh -R o/r pr ${verb} ${rest}`,
      `gh --repo o/r pr ${verb} ${rest}`,
      `gh --repo=o/r pr ${verb} ${rest}`,
      `gh -Ro/r pr ${verb} ${rest}`,
      `gh pr -R o/r ${verb} ${rest}`,
      `gh pr --repo o/r ${verb} ${rest}`,
      `gh -R o/r pr -R o/r ${verb} ${rest}`,
      `gh pr ${verb} ${rest} -R o/r`,
    ]
    for (const verb of ['create', 'new', 'revert']) {
      for (const command of places(verb, '--title t')) assert.match(held(command) ?? '', new RegExp(`^gh pr ${verb} is held`), command)
    }
    for (const command of places('edit 9', '--add-label merge-ready')) assert.match(held(command) ?? '', /^gh pr edit --add-label merge-ready is held/, command)
    for (const command of ['gh --add-label merge-ready pr edit 9', 'gh pr --add-label=merge-ready edit 9']) assert.match(held(command) ?? '', /is held/, command)
    for (const command of places('edit 9', '--add-label bug')) assert.equal(held(command), null, command)
    for (const command of places('view 9', '--json title')) assert.equal(held(command), null, command)
    for (const command of ['gh -X POST api repos/example-org/app/pulls', 'gh --method POST api repos/example-org/app/pulls', 'gh -f title=t api repos/example-org/app/pulls']) assert.match(held(command) ?? '', /^gh api POST pulls is held/, command)
  })

  it('holds the call wherever the owner rule finds it: behind what runs it, in the words of a shell, in a text handed on and in one a shell reads from its input', () => {
    const ways = (call: string): readonly string[] => [
      `GH_HOST=h ${call}`,
      `env GH_HOST=h ${call}`,
      `timeout -s KILL 5s ${call}`,
      `nohup ${call}`,
      `sudo -u alice ${call}`,
      `command ${call}`,
      `! ${call}`,
      `noglob ${call}`,
      `repeat 2 ${call}`,
      `noglob env A=1 ${call}`,
      `if true; then ${call}; fi`,
      `for i in 1; do ${call}; done`,
      `( ${call} )`,
      `echo $(${call})`,
      `bash -c '${call}'`,
      `eval '${call}'`,
      `ssh host '${call}'`,
      `su alice -c '${call}'`,
      `echo x | xargs ${call}`,
      `find . -name x -exec ${call} \\;`,
      `bash <<E\n${call}\nE`,
      `echo '${call}' | sh`,
      `bash <<< '${call}'`,
    ]
    for (const call of ['gh pr create --title t', 'gh pr new', 'gh pr edit 9 --add-label merge-ready', 'gh api repos/example-org/app/pulls -f title=t']) {
      for (const command of ways(call)) assert.match(held(command) ?? '', /is held/, command)
    }
    // The last is `gh` where the shell is zsh, which the guard does not know: it reads the line in each way a shell may.
    for (const command of ['g\\h pr create', '"gh" pr create', "$'g\\h' pr create", 'echo "pr create" | xargs gh']) assert.match(held(command) ?? '', /is held/, command)
  })

  it('does not hold a call that only asks for its help text, as the owner rule does not', () => {
    for (const command of [
      'gh pr create --help',
      'gh pr new --help | grep -i attach',
      'gh pr revert --help',
      'gh --help pr create',
      'gh -R o/r pr create --help',
      'gh pr edit 9 --add-label merge-ready --repo=o/r --help',
      'gh pr edit --help',
      'gh api repos/example-org/app/pulls -f title=t --help',
      'GH_HOST="$H" gh pr create --help',
      'bash -c \'gh pr create --help\'',
    ]) assert.equal(held(command), null, command)
    for (const command of [
      'gh pr create --title --help',
      'gh pr create --draft --help',
      'gh pr create -- --help',
      'gh pr create --help --help=false',
      'gh pr create $A x --help',
      'gh -R* pr create --title t --help',
      'gh pr edit 9 --add-label merge-ready -b --help',
      'gh api repos/example-org/app/pulls -f --help -f title=t',
      'gh pr create --help && gh pr create --title t',
    ]) assert.match(held(command) ?? '', /is held/, command)
  })

  it('does not take for a call a command line that is only shown or read, nor one whose words `gh` reads otherwise', () => {
    for (const command of [
      'echo gh pr create --fill',
      'grep -r "gh pr create" docs',
      'git log --grep "gh pr new"',
      'stat bash -c \'gh pr create --title t\'',
      'gh -R pr create',
      'gh pr -d create',
      'gh -- pr create',
      'gh pr view create',
      'gh issue create --body Why',
      'gh pr comment 5 --body revert',
    ]) assert.equal(held(command), null, command)
  })

  it('reads the subcommand past every global option that takes a value, in both forms', () => {
    for (const command of ['git --git-dir /w/g commit -m x', 'git --work-tree /w/app-42 push', 'git --namespace n commit -m x', 'git --attr-source HEAD commit -m x', 'git --super-prefix p push', 'git --config-env core.x=VAR commit -m x', 'git --git-dir=/w/g --no-pager -c a.b=c -C /w commit -m x', 'git -C /w --git-dir /g --work-tree /w commit -m x']) {
      assert.match(held(command) ?? '', /^git (commit|push) is held/, command)
    }
    for (const command of ['git --git-dir /w/g status', 'git --work-tree /w/commit log', 'git --git-dir commit status', 'git -C push status']) assert.equal(held(command), null, command)
  })

  it('holds the opening of a pull request through gh api, and the hand-over label put on one that way', () => {
    for (const command of [
      'gh api repos/example-org/app/pulls -f title=t -f head=h -f base=main',
      'gh api /repos/example-org/app/pulls/ --method POST --input body.json',
      'gh api repos/{owner}/{repo}/pulls -XPOST -F title=t',
      'gh api --method=post repos/example-org/app/pulls',
      'gh api repos/example-org/app/pulls?draft=true -f title=t',
      'gh api graphql -f query="mutation { createPullRequest(input: {}) { pullRequest { id } } }"',
      'gh api repos/example-org/app/issues/9/labels -f "labels[]=merge-ready"',
      'gh api repos/example-org/app/issues/9/labels -f "labels[]=Merge-Ready"',
      'gh api -X PATCH repos/example-org/app/issues/9 -f "labels[]=merge-ready"',
      'gh api repos/example-org/app/issues/9/labels --input labels.json',
      'gh api graphql --input query.json',
      'gh api graphql --input=query.json',
      'gh api graphql -F query=@query.graphql',
      'gh api graphql --field query=@query.graphql',
      'gh api graphql --field=query=@query.graphql',
    ]) assert.match(held(command) ?? '', /^gh api .* is held|^gh api .*is held/, command)
  })

  it('leaves reading through gh api, and other writes, alone', () => {
    for (const command of ['gh api repos/example-org/app/pulls', 'gh api repos/example-org/app/pulls -X GET -f state=open', 'gh api repos/example-org/app/pulls/9', 'gh api repos/example-org/app/issues/9/comments -f body=x', 'gh api repos/example-org/app/issues/9/labels -f "labels[]=bug"', 'gh api graphql -f query="query { viewer { login } }"', 'gh api graphql -F owner=example-org -f query="query { viewer { login } }"', 'gh api repos/example-org/app/issues/9/labels']) {
      assert.equal(held(command), null, command)
    }
  })

  it('holds the program under any spelling of its name where the disk counts the spellings as one name', () => {
    const real = process.platform
    try {
      Object.defineProperty(process, 'platform', { value: 'darwin' })
      for (const command of ['GIT commit -m x', 'Git push origin HEAD', '/usr/bin/GH pr create --title t', 'env Gh pr edit 9 --add-label merge-ready']) assert.match(held(command) ?? '', /is held/, command)
      assert.equal(held('GIT status'), null)
      Object.defineProperty(process, 'platform', { value: 'linux' })
      for (const command of ['GIT commit -m x', 'Gh pr create --title t']) assert.equal(held(command), null, command)
    } finally {
      Object.defineProperty(process, 'platform', { value: real })
    }
  })

  it('compares the hand-over label as GitHub does: without case, and inside a comma-separated list', () => {
    for (const command of ['gh pr edit 9 --add-label Merge-Ready', 'gh pr edit 9 --add-label=MERGE-READY', 'gh pr edit 9 --add-label bug,merge-ready', 'gh pr edit 9 --add-label "bug, Merge-Ready"', 'gh pr edit 9 --add-label=bug,merge-ready,docs']) {
      assert.match(held(command) ?? '', /is held/, command)
    }
    for (const command of ['gh pr edit 9 --add-label merge-ready-not', 'gh pr edit 9 --add-label bug,docs', 'gh pr edit 9 --remove-label merge-ready']) assert.equal(held(command), null, command)
  })

  it('holds no label of a team that hands over without one, and still the pull request itself', () => {
    const { handoffLabel: _, ...unlabelled } = ticket
    const on = parseConfig({ ...withLaunch, launch: { ...withLaunch.launch, ticket: unlabelled }, sprint }) as Config
    assert.equal(held('gh pr edit 9 --add-label merge-ready', { on }), null)
    assert.match(held('gh pr create --title t', { on }) ?? '', /^gh pr create is held/)
  })

  it('says how to set the points: the command, the tiers and the basis', () => {
    const reason = held('git commit -m x') ?? ''
    assert.match(reason, /points set <repo>#<number> <points> --basis "<one line: why this number>" \(points: one of 1, 2, 3, 5, 8\)/)
    assert.match(reason, /writes the board's Points field and a comment on the issue/)
    assert.match(reason, /^git commit is held/)
  })

  it('holds nothing else: reading, running tests, adding files, other labels, other git commands', () => {
    for (const command of ['git status', 'git add .', 'git diff', 'pnpm test', 'gh pr view 9', 'gh pr edit 9 --add-label bug', 'gh issue comment 42 --body x', 'git log --oneline', 'scrum points set app#42 3 --basis "x"', 'echo git commit']) {
      assert.equal(held(command), null, command)
    }
  })

  it('holds nothing once the ticket has points, whatever the number', () => {
    assert.equal(held('git commit -m x', { board: pointed }), null)
    assert.equal(held('git commit -m x', { board: snapshot([issue(42, { points: 4 })]) }), null)
  })

  it('holds nothing for a session without a record, a board copy without the ticket or without a copy, or a team without a sprint section', () => {
    assert.equal(held('git commit -m x', { session: undefined }), null)
    assert.equal(held('git commit -m x', { board: snapshot([issue(7)]) }), null)
    assert.equal(held('git commit -m x', { board: null }), null)
    assert.equal(held('git commit -m x', { on: parseConfig(withLaunch) as Config }), null)
  })

  it('finds the item by the repository of the record, short or in full', () => {
    assert.match(held('git push', { session: { ...session, ticket: { repo: 'other', number: 42 }, repo: 'example-org/app' } }) ?? '', /app#42/)
    assert.equal(held('git push', { session: { ...session, ticket: { repo: 'other', number: 42 } } }), null)
  })
})

describe('the gate in the hooks', () => {
  let p: Paths
  const deps = (name: string): HookDeps => ({
    p, config, now: NOW, identity: { sessionId: `sid-${name}`, name, pid: null },
    ports: { actions: bashActionReader(config), code: fakePorts().code, sessions: fakePorts().sessions },
    spawnRefresh: () => undefined, spawnCheckpoint: () => undefined, spawnMoveRefused: () => undefined,
  })
  const call = (command: string) => ({ tool_name: 'Bash', tool_use_id: 'c1', tool_input: { command } })
  const reason = (result: ReturnType<typeof handleHook>): string => ((result.stdout as { hookSpecificOutput?: { permissionDecisionReason?: string } } | undefined)?.hookSpecificOutput?.permissionDecisionReason) ?? ''

  beforeEach(() => {
    p = paths(mkdtempSync(join(tmpdir(), 'scrum-points-gate-')))
    saveTicketSessions(p.ticketSessions, [session])
    saveSnapshot(p, unpointed)
  })

  it('refuses the commit of a ticket session whose ticket has no points, and lets it through once the copy has them', () => {
    assert.match(reason(handleHook('PreToolUse', call('git commit -m x'), deps('app-42'))), /scrum-harness: git commit is held: app#42 has no story points yet/)
    saveSnapshot(p, pointed)
    assert.equal(reason(handleHook('PreToolUse', call('git commit -m x'), deps('app-42'))), '')
  })

  it('does not hold a session that is not a ticket session', () => {
    assert.equal(reason(handleHook('PreToolUse', call('git commit -m x'), deps('SWE1'))), '')
  })

  it('does not hold the command that sets the points', () => {
    assert.equal(reason(handleHook('PreToolUse', call('scrum points set app#42 3 --basis "one query more"'), deps('app-42'))), '')
  })
})

describe('the first message of a session of a team that estimates', () => {
  const facts = { ticket: { ref: { repo: 'app', number: 5 }, title: 't', body: 'b', comments: [] }, branch: 'ticket/app-5', base: 'main' }

  it('tells it to estimate before it commits, with the command and a reason, and not to take the middle value by habit', () => {
    const text = firstPrompt({ ...facts, estimate: { command: 'scrum points set <repo>#<number> <points> --basis "<why>"', field: 'Points' } })
    assert.match(text, /Before you commit, push or open a pull request, estimate this ticket: .*scrum points set <repo>#<number> <points> --basis "<why>"/)
    assert.match(text, /writes the board's Points field and a comment on the issue/)
    assert.match(text, /refused until the ticket has points/)
    assert.match(text, /or the middle one by habit, is not an estimate/)
    assert.ok(text.indexOf('estimate this ticket') < text.indexOf('The ticket, as written'))
  })

  it('says nothing of estimating when the team does not', () => {
    assert.doesNotMatch(firstPrompt(facts), /estimate/)
  })
})
