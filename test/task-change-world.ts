import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runRuntime, type RuntimeDeps } from '../src/agency-runtime/handle.ts'
import { saveSnapshot } from '../src/board/snapshot.ts'
import type { BoardItem } from '../src/board/types.ts'
import type { Config } from '../src/config.ts'
import type { BoardSource } from '../src/ports/index.ts'
import { paths } from '../src/store.ts'
import { fakePorts } from './fake-ports.ts'
import { config as base, issue, NOW, snapshot } from './helpers.ts'

export const config: Config = { ...base, team: { field: 'Team', value: 'Harness', adoptsUnassigned: false } }
export const own = (number: number, overrides: Partial<BoardItem> = {}): BoardItem => issue(number, { team: 'Harness', ...overrides })
export const other = (number: number, overrides: Partial<BoardItem> = {}): BoardItem => issue(number, { team: 'Web', ...overrides })
export const ID = '0123456789abcdef0123456789abcdef'
export const ID2 = 'fedcba9876543210fedcba9876543210'

export type Options = {
  readonly config?: Config
  readonly now?: Date
  readonly canSetStatus?: boolean
  readonly canAssign?: boolean
  /** Which write throws */
  readonly fail?: 'setStatus' | 'assign'
  /** Names the board's Assigned to field has no option for: the write is taken and not kept */
  readonly unknown?: readonly string[]
}

type Body = { result?: Record<string, unknown>; error?: { status: number; message: string } }

/** A board that keeps what is written to it, as the harness reads it: every team's items in one shared copy. */
export function world(items: readonly BoardItem[]) {
  const shared = mkdtempSync(join(tmpdir(), 'scrum-change-shared-'))
  process.env.SCRUM_SHARED_DIR = shared
  const p = paths(mkdtempSync(join(tmpdir(), 'scrum-change-')))
  let held: readonly BoardItem[] = items
  const written: string[] = []
  let reads = 0
  const ofTeam = (all: readonly BoardItem[]) => snapshot(all.filter((item) => item.team === 'Harness'))
  const source: BoardSource = {
    fetchSnapshot: () => {
      reads += 1
      return ofTeam(held)
    },
    statusEvents: () => new Map(),
    shared: {
      key: 'k1',
      readWhole: () => {
        reads += 1
        return { items: held, openIssues: [] }
      },
      scope: (whole) => ofTeam(whole.items),
    },
  }
  const change = (target: BoardItem, patch: Partial<BoardItem>) => {
    held = held.map((item) => (item.itemId === target.itemId ? { ...item, ...patch } : item))
  }
  mkdirSync(shared, { recursive: true })
  writeFileSync(join(shared, 'board-k1.json'), JSON.stringify({ version: 1, key: 'k1', fetchedAt: NOW.toISOString(), board: { items, openIssues: [] } }))
  saveSnapshot(p, ofTeam(items))

  const deps = (options: Options = {}): RuntimeDeps => {
    const ports = fakePorts({ board: source })
    const writer = {
      ...ports.writer,
      canSetStatus: options.canSetStatus !== false,
      canAssign: options.canAssign !== false,
      setStatus: (item: BoardItem, status: string) => {
        if (options.fail === 'setStatus') throw new Error('the board refused')
        written.push(`status ${item.number} ${status}`)
        change(item, { status })
      },
      assign: (item: BoardItem, member: string) => {
        if (options.fail === 'assign') throw new Error('the board refused')
        written.push(`assign ${item.number} ${member}`)
        if (options.unknown?.includes(member) !== true) change(item, { assignee: member === 'None' ? null : member })
      },
    }
    return { p, config: options.config ?? config, now: options.now ?? NOW, ports: { ...ports, writer }, spawnRefresh: () => undefined, spawnUsageIndex: () => undefined }
  }
  const run = (request: object, options: Options = {}): Body => JSON.parse(runRuntime(JSON.stringify({ runtime: 'agency-runtime/1', org: 'acme', team: 'app', ...request }), deps(options)).stdout) as Body
  return {
    p,
    deps,
    run,
    written,
    reads: () => reads,
    item: (number: number): BoardItem => held.find((one) => one.number === number) as BoardItem,
    /** A change made on the board itself, by someone else */
    move: (number: number, patch: Partial<BoardItem>) => change(held.find((one) => one.number === number) as BoardItem, patch),
    board: () => held,
  }
}

export const setStatus = (target: string, status: string, seen: object, extra: object = {}) => ({ op: 'setStatus', id: ID, target, status, seen, by: 'owner', ...extra })
export const assign = (target: string, assignee: string | null, seen: object, extra: object = {}) => ({ op: 'assign', id: ID, target, ...(assignee === null ? {} : { assignee }), seen, by: 'owner', ...extra })
