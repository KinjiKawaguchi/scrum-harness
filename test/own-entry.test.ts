import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { bashActionReader } from '../src/adapters/github/action-reader.ts'
import { handleHook, type HookDeps } from '../src/hooks/handlers.ts'
import { readByNpm, readByNpx } from '../src/hooks/npm-options.ts'
import { ownEntry } from '../src/hooks/own-entry.ts'
import { asFind, foldersSearched, noFolderPlaces } from '../src/hooks/search-operands.ts'
import { selfGuardReason } from '../src/hooks/self-guard.ts'
import { paths } from '../src/store.ts'
import { fakePorts } from './fake-ports.ts'
import { config, NOW } from './helpers.ts'

/** The names that every object has: a table read without care finds something under each of them. */
const EVERY_OBJECT_HAS = Object.getOwnPropertyNames(Object.prototype)
/** A word that no table of the guard has. */
const NONE = 'zzz-none'

/** What `read` gives for `word`, with the word itself written as `NONE`: the same for a word that no table has, whatever it is. */
const as = (word: string, read: (word: string) => unknown): string => JSON.stringify(read(word) ?? null).replaceAll(word, NONE)
const sameAsNone = (read: (word: string) => unknown): void => {
  for (const word of EVERY_OBJECT_HAS) assert.equal(as(word, read), as(NONE, read), word)
}

const root = realpathSync(mkdtempSync(join(tmpdir(), 'own-')))
const KEYS = join(root, 'home', '.local', 'share', 'agency', 'agent-keys')
const STATE = join(root, 'home', '.claude', 'scrum')
for (const folder of [KEYS, join(STATE, 'talk', 'inbox')]) mkdirSync(folder, { recursive: true })
writeFileSync(join(KEYS, 'one.key'), 'made-up')
const p = paths(STATE)
const nothing = (): undefined => undefined
const deps: HookDeps = {
  p, config, now: NOW, identity: { sessionId: 'sid-alice', name: 'alice', pid: null },
  ports: { actions: bashActionReader(config), code: fakePorts().code, sessions: fakePorts().sessions },
  spawnRefresh: nothing, spawnMoveRefused: nothing, spawnCheckpoint: nothing,
}
/**
 * What the guard says of a command run in the folder that holds the made-up key folder: the answer for the keys and the guard's own files, and the answer of the
 * whole hook, which reads the line by further rules.
 */
const judged = (command: string): unknown => {
  const call = { tool_name: 'Bash', cwd: join(root, 'home'), tool_input: { command } }
  const own = selfGuardReason(call, p, { isStoreGuarded: true, isRuntimeGuarded: true, keys: { dirs: [KEYS], launchers: [] }, refusesUnknownTargets: false })
  return [own, handleHook('PreToolUse', { ...call, session_id: 'sid-alice' }, deps).stdout ?? null]
}

describe('ownEntry', () => {
  it('finds an entry that a table has, and none for a name that every object has', () => {
    const table: Readonly<Record<string, number>> = { one: 1, constructor: 2 }
    assert.equal(ownEntry(table, 'one'), 1)
    assert.equal(ownEntry(table, 'constructor'), 2)
    for (const word of EVERY_OBJECT_HAS) assert.equal(ownEntry({ one: 1 }, word), undefined, word)
  })
})

describe('a word that every object has, where a table of the guard is read by it', () => {
  it('is a search program like any other that is none: the folders it looks in', () => {
    sameAsNone((word) => foldersSearched(word, ['-r', 'x', 'src']))
  })

  it('is a search program like any other that is none: the words that name no folder', () => {
    sameAsNone((word) => noFolderPlaces(word, ['-r', 'x', 'src']))
  })

  it('is a search program like any other that is none: the find it stands for', () => {
    sameAsNone((word) => asFind(word, ['-r', 'x', 'src']))
  })

  it('is an option of npm like any other that npm does not list', () => {
    for (const isUnknownValued of [false, true]) sameAsNone((word) => readByNpm(['npm', `--${word}`, 'run', 'x'], isUnknownValued))
  })

  it('is an option of npx like any other that npx does not rename', () => {
    for (const isUnknownValued of [false, true]) sameAsNone((word) => readByNpx([`--${word}`, 'a', '-c', 'b'], isUnknownValued))
  })

  /** The places of a line where the guard reads a word as a program, a subcommand or an option. */
  const LINES: readonly ((word: string) => string)[] = [
    (word) => `${word} made`, (word) => `${word} -r made`, (word) => `xargs ${word}`, (word) => `sudo ${word} made`, (word) => `find . -exec ${word} {} \\;`,
    (word) => `git ${word}`, (word) => `git --${word} status`, (word) => `npm ${word}`, (word) => `npm --${word} run x`, (word) => `npm exec --${word} a`,
    (word) => `npx --${word} a`, (word) => `docker ${word}`, (word) => `docker --${word} ps`, (word) => `kubectl ${word}`, (word) => `gh ${word}`,
    (word) => `rg --${word} made`, (word) => `grep -r --${word} made`, (word) => `fd --${word}`, (word) => `sudo --${word} ls`,
    (word) => `sh -c ${word}`, (word) => `${word} grep -r made`, (word) => `ls | ${word}`,
  ]

  it('gets the same answer in a line as a word that no table has', () => {
    for (const line of LINES) sameAsNone((word) => judged(line(word)))
  })
})
