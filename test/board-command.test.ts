import { beforeEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { githubBoardWriter } from '../src/adapters/github/board-writer.ts'
import { addIssueToBoard, addNewIssueToBoard, setItemTeam } from '../src/adapters/github/team-writer.ts'
import { boardCommand } from '../src/board/board-command.ts'
import { lintBoard } from '../src/board/rules.ts'
import { saveSnapshot } from '../src/board/snapshot.ts'
import type { BoardItem } from '../src/board/types.ts'
import type { Config } from '../src/config.ts'
import { paths, type Paths } from '../src/store.ts'
import { fakePorts } from './fake-ports.ts'
import { config as base, issue, NOW, REPO, snapshot } from './helpers.ts'

const config: Config = { ...base, team: { field: 'Team', value: 'node', adoptsUnassigned: true } }
let p: Paths
let added: { repo: string; number: number }[]
let moved: { label: string; team: string }[]

const ports = (failOn?: number) => {
  const base = fakePorts()
  return {
    ...base,
    writer: {
      ...base.writer,
      addToBoard: (repo: string, number: number) => void added.push({ repo, number }),
      setTeam: (item: BoardItem, team: string) => {
        if (item.number === failOn) throw new Error('gh failed')
        moved.push({ label: `${item.number}`, team })
      },
    },
  }
}

beforeEach(() => {
  p = paths(mkdtempSync(join(tmpdir(), 'scrum-board-command-')))
  added = []
  moved = []
  saveSnapshot(p, snapshot([issue(1, { team: 'node' }), issue(2, { team: null }), issue(3, { team: null })]))
})

describe('scrum board add', () => {
  it('adds an issue of the default repository by its number, and one of another repository by its short name', () => {
    assert.match(boardCommand(p, config, ports(), ['add', '7'], {}), /^added app#7\./)
    assert.match(boardCommand(p, config, ports(), ['add', 'app-mobile#9'], {}), /^added app-mobile#9\./)
    assert.deepEqual(added, [{ repo: REPO, number: 7 }, { repo: 'example-org/app-mobile', number: 9 }])
  })

  it('refuses what is not an issue of a configured repository, and says what it could not do', () => {
    for (const ref of ['', 'x', 'other#1', '1.5', '#4']) assert.match(boardCommand(p, config, ports(), ['add', ref], {}), /pass an issue as/, ref)
    assert.deepEqual(added, [])
    const failing = { ...ports(), writer: { ...ports().writer, addToBoard: () => { throw new Error('no access') } } }
    assert.match(boardCommand(p, config, failing, ['add', '7'], {}), /could not add app#7: no access/)
  })
})

describe('scrum board move', () => {
  it('hands one of this team\'s items to another team', () => {
    assert.match(boardCommand(p, config, ports(), ['move', '1'], { team: 'clients' }), /app#1 -> clients\n1 moved, 0 failed/)
    assert.deepEqual(moved, [{ label: '1', team: 'clients' }])
  })

  it('gives every item with no team to a team with --unassigned, and goes on after a failure', () => {
    const text = boardCommand(p, config, ports(2), ['move'], { unassigned: true, team: 'node' })
    assert.match(text, /app#2: gh failed/)
    assert.match(text, /1 moved, 1 failed/)
    assert.deepEqual(moved, [{ label: '3', team: 'node' }])
  })

  it('does not move an item that is not in this team\'s part of the board copy', () => {
    assert.match(boardCommand(p, config, ports(), ['move', '99'], { team: 'clients' }), /not in this team's part/)
    assert.deepEqual(moved, [])
  })

  it('needs a team section and a team name', () => {
    assert.match(boardCommand(p, base, ports(), ['move', '1'], { team: 'clients' }), /no team section/)
    assert.match(boardCommand(p, config, ports(), ['move', '1'], {}), /pass --team/)
    assert.deepEqual(moved, [])
  })

  it('shows the usage for anything else', () => {
    assert.match(boardCommand(p, config, ports(), [], {}), /scrum board: /)
  })
})

describe('B-NO-TEAM and the off-board fix on a shared board', () => {
  const rules = (cfg: Config, items: readonly BoardItem[], open?: Parameters<typeof snapshot>[1]) => lintBoard(snapshot(items, open), cfg, NOW)

  it('is raised for an open issue with no team, for the team that adopts unassigned work only', () => {
    const items = [issue(1, { team: 'node' }), issue(2, { team: null }), issue(3, { team: null, state: 'CLOSED', status: 'Done' })]
    assert.deepEqual(rules(config, items).map((f) => `${f.rule} ${f.subject}`), ['B-NO-TEAM app#2'])
    assert.match(rules(config, items)[0]?.fix ?? '', /board move app#2 --team <name>$/)
    assert.deepEqual(rules({ ...config, team: { ...config.team!, adoptsUnassigned: false } }, items), [])
    assert.deepEqual(rules(base, [issue(2)]), [])
  })

  it('names `scrum board add` as the fix for an issue that is not on the board', () => {
    const [finding] = rules(config, [issue(1, { team: 'node' })], [{ repo: REPO, number: 5, author: 'owner' }])
    assert.deepEqual([finding?.rule, finding?.fix?.endsWith('board add app#5')], ['B-OFF-BOARD', true])
    assert.match(rules(base, [issue(1)], [{ repo: REPO, number: 5, author: 'owner' }])[0]?.fix ?? '', /^set-status 5 Backlog$/)
  })
})

/** A fake gh for the GraphQL calls the writer makes: one answer per recognizable query. */
function fakeGh(options: { status: string | null; team?: string | null; reason?: string | null; assignees?: readonly string[]; state?: string; isPullRequest?: boolean; fields?: Record<string, readonly string[]> }) {
  const calls: string[][] = []
  const fields = options.fields ?? { Status: ['Backlog', 'Next'], Team: ['node', 'clients'] }
  const run = (args: readonly string[]): string => {
    calls.push([...args])
    const query = args.find((arg) => arg.startsWith('query='))?.slice(6) ?? ''
    if (args[0] === 'api' && args[1]?.startsWith('repos/')) return JSON.stringify({ node_id: 'I_node', title: 'A title', state: options.state ?? 'open', user: { login: 'alice' }, assignees: (options.assignees ?? []).map((login) => ({ login })), ...(options.isPullRequest === true ? { pull_request: { url: 'x' } } : {}) })
    if (query.includes('addProjectV2ItemById')) return JSON.stringify({ data: { addProjectV2ItemById: { item: { id: 'PVTI_new' } } } })
    if (query.includes('fieldValueByName')) {
      const value = query.includes('fieldValueByName(name:"Team")') ? (options.team ?? null) : query.includes('fieldValueByName(name:"Blocked reason")') ? (options.reason ?? null) : options.status
      return JSON.stringify({ data: { node: { status: value === null ? null : { name: value } } } })
    }
    const name = args[args.indexOf('-f', args.indexOf('-F') + 1) + 1]?.replace(/^name=/, '') ?? ''
    const names = fields[name]
    return JSON.stringify({ data: { node: { field: names === undefined ? null : { id: `F_${name}`, options: names.map((one) => ({ id: `O_${one}`, name: one })) } } } })
  }
  const edits = () => calls.filter((call) => call[1] === 'item-edit').map((call) => `${call[call.indexOf('--field-id') + 1]}=${call[call.indexOf('--single-select-option-id') + 1]}`)
  return { run, edits, calls }
}

describe('adding to the board with gh', () => {
  it('sets Backlog on a new item and this team\'s value in the team field', () => {
    const gh = fakeGh({ status: null })
    addIssueToBoard(gh.run, config, REPO, 7)
    assert.deepEqual(gh.edits(), ['F_Status=O_Backlog', 'F_Team=O_node'])
  })

  it('keeps the Status of an item that is already on the board', () => {
    const gh = fakeGh({ status: 'Next' })
    addIssueToBoard(gh.run, config, REPO, 7)
    assert.deepEqual(gh.edits(), ['F_Team=O_node'])
  })

  it('writes no team without a team section, and refuses what is not an issue', () => {
    const gh = fakeGh({ status: null })
    addIssueToBoard(gh.run, base, REPO, 7)
    assert.deepEqual(gh.edits(), ['F_Status=O_Backlog'])
    assert.throws(() => addIssueToBoard(gh.run, config, 'not a repo', 7), /not an issue/)
    assert.throws(() => addIssueToBoard(gh.run, config, REPO, 1.5), /not an issue/)
  })

  it('sets the team of an item, and names the options when the team is not one of them', () => {
    const gh = fakeGh({ status: null })
    setItemTeam(gh.run, config, issue(4), 'clients')
    assert.deepEqual(gh.edits(), ['F_Team=O_clients'])
    assert.throws(() => setItemTeam(gh.run, config, issue(4), 'clinets'), /"clinets" is not an option of the board's "Team" field \(node, clients\)/)
    assert.throws(() => setItemTeam(fakeGh({ status: null, fields: {} }).run, config, issue(4), 'node'), /no single-select field "Team"/)
  })
})

describe('adding a new issue to the board with gh, for a member who takes it', () => {
  it('adds an open issue that is on no board: Backlog, this team\'s value and the reason None, and says what it added', () => {
    const gh = fakeGh({ status: null, fields: { Status: ['Backlog', 'Next'], Team: ['node', 'clients'], 'Blocked reason': ['None', 'Waiting'] } })
    assert.deepEqual(addNewIssueToBoard(gh.run, config, REPO, 7), { itemId: 'PVTI_new', title: 'A title', author: 'alice' })
    assert.deepEqual(gh.edits(), ['F_Status=O_Backlog', 'F_Team=O_node', 'F_Blocked reason=O_None'])
  })

  it('writes no reason when the board has no such choice field, and none for an issue that is on the board already', () => {
    const without = fakeGh({ status: null })
    addNewIssueToBoard(without.run, config, REPO, 7)
    assert.deepEqual(without.edits(), ['F_Status=O_Backlog', 'F_Team=O_node'])
    const there = fakeGh({ status: 'Next', team: 'node', fields: { Status: ['Backlog', 'Next'], Team: ['node'], 'Blocked reason': ['None'] } })
    assert.deepEqual(addNewIssueToBoard(there.run, config, REPO, 7), { onBoard: { team: 'node' } })
    assert.deepEqual(there.edits(), [])
  })

  it('leaves an issue that has a team value alone, this team\'s or another\'s, with a Status or without one', () => {
    for (const options of [{ status: 'Next', team: 'clients' }, { status: 'Next', team: 'node' }, { status: null, team: 'clients' }, { status: null, team: 'node' }]) {
      const gh = fakeGh(options)
      assert.deepEqual(addNewIssueToBoard(gh.run, config, REPO, 7), { onBoard: { team: options.team } }, JSON.stringify(options))
      assert.deepEqual(gh.edits(), [], JSON.stringify(options))
    }
  })

  it('writes this team\'s value, and only that, for an issue that has a Status and no team value, and says what the board held of it', () => {
    const gh = fakeGh({ status: 'Next', team: null, reason: 'Waiting', assignees: ['bob'] })
    assert.deepEqual(addNewIssueToBoard(gh.run, config, REPO, 7), { itemId: 'PVTI_new', title: 'A title', author: 'alice', existing: { status: 'Next', reason: 'Waiting', assignee: 'bob' } })
    assert.deepEqual(gh.edits(), ['F_Team=O_node'])
    const bare = fakeGh({ status: 'Backlog', team: null })
    assert.deepEqual(addNewIssueToBoard(bare.run, config, REPO, 7), { itemId: 'PVTI_new', title: 'A title', author: 'alice', existing: { status: 'Backlog', reason: null, assignee: null } })
  })

  it('property: the team value is written only where there is none and the issue is on the board, and never over one', () => {
    for (const status of [null, 'Backlog', 'Next', 'In Progress']) {
      for (const team of [null, 'node', 'clients']) {
        const gh = fakeGh({ status, team })
        const answer = addNewIssueToBoard(gh.run, config, REPO, 7)
        const teamEdits = gh.edits().filter((edit) => edit.startsWith('F_Team='))
        const claimed = team === null && status !== null
        const isNew = team === null && status === null
        assert.deepEqual(teamEdits, claimed || isNew ? ['F_Team=O_node'] : [], `${status} ${team}`)
        assert.equal(typeof answer === 'object' && 'existing' in answer && answer.existing !== undefined, claimed, `${status} ${team}`)
        assert.equal(typeof answer === 'object' && 'onBoard' in answer, !claimed && !isNew, `${status} ${team}`)
      }
    }
  })

  it('does not add an issue that is not open, and refuses what is not an issue', () => {
    const gh = fakeGh({ status: null, state: 'closed' })
    assert.equal(addNewIssueToBoard(gh.run, config, REPO, 7), 'not-open')
    assert.equal(gh.edits().length, 0)
    assert.throws(() => addNewIssueToBoard(gh.run, config, 'not a repo', 7), /not an issue/)
  })
})

describe('adding what is not an open issue', () => {
  it('does not add a pull request, merged or open, or a closed issue, and writes nothing for them', () => {
    for (const options of [{ isPullRequest: true, state: 'closed' }, { isPullRequest: true, state: 'open' }, { state: 'closed' }]) {
      const gh = fakeGh({ status: null, ...options })
      const answer = addNewIssueToBoard(gh.run, config, REPO, 7)
      assert.equal(answer, options.isPullRequest === true ? 'not-issue' : 'not-open', JSON.stringify(options))
      assert.deepEqual([gh.edits(), gh.calls.some((call) => call.some((arg) => arg.includes('addProjectV2ItemById')))], [[], false], JSON.stringify(options))
    }
  })
})

describe('the scripts that write the assignee and the Status', () => {
  const OTHER = 'example-org/other'
  const item = (repo: string, number: number | null = 5) => ({ itemId: 'PVTI_x', kind: 'issue', repo, number, title: 't', state: 'OPEN', author: null, status: 'Next', reason: 'None', since: null, owner: null, assignee: null }) as unknown as BoardItem
  const withScripts = (extra: Partial<Config>): Config => ({ ...config, scripts: { setStatus: 'set.sh', setReason: 'reason.sh', setAssignee: 'who.sh', clearValue: 'None' }, ...extra }) as Config
  const writerOf = (cfg: Config) => {
    const calls: string[][] = []
    return { calls, writer: githubBoardWriter(cfg, (script, args) => { calls.push([script, ...args]) }, fakeGh({ status: null }).run) }
  }

  it('gives a bare number only for an item of the default repository, and refuses the number of an item of another repository', () => {
    const { calls, writer } = writerOf(withScripts({ defaultRepo: REPO, repos: [REPO, OTHER] }))
    writer.assign(item(REPO), 'Alice')
    writer.setStatus(item(REPO), 'In Progress')
    writer.setReason(item(REPO), 'None')
    assert.deepEqual(calls, [['who.sh', '5', 'Alice'], ['set.sh', '5', 'In Progress'], ['reason.sh', '5', 'None']])
    for (const write of [() => writer.assign(item(OTHER), 'Alice'), () => writer.setStatus(item(OTHER), 'In Progress'), () => writer.setReason(item(OTHER), 'None')]) {
      assert.throws(write, /the scripts take only a number of .*cannot write to other#5/)
    }
    assert.equal(calls.length, 3, 'nothing was run for the other repository')
  })

  it('gives <repository name>#<number> for every item when the scripts take the repository, and refuses an item with no number', () => {
    const { calls, writer } = writerOf(withScripts({ defaultRepo: REPO, repos: [REPO, OTHER], scriptsTakeRepo: true }))
    writer.assign(item(OTHER), 'Alice')
    writer.setStatus(item(REPO), 'Next')
    assert.deepEqual(calls, [['who.sh', 'other#5', 'Alice'], ['set.sh', 'app#5', 'Next']])
    assert.throws(() => writer.assign(item(REPO, null), 'Alice'), /without a number/)
  })
})
