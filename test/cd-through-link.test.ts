import { after, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { allCommands } from '../src/hooks/command-reach.ts'
import { selfGuardReason } from '../src/hooks/self-guard.ts'
import { fromSureFolder, goesByPerProcess } from '../src/hooks/sure-folder.ts'
import { paths } from '../src/store.ts'

const ROOT = realpathSync(mkdtempSync(join(tmpdir(), 'scrum-cd-link-')))
const DEV = join(ROOT, 'disk', 'dev')
const KEYS = join(DEV, 'keys')
const START = join(DEV, 'codex')
const UI = 'wt/web/src/ui'
const NEAR = join(ROOT, 'near')
const NEAR_KEYS = join(NEAR, 'keys')
const HOME = join(ROOT, 'home')
const LINK = join(HOME, 'dev')
const TWICE = join(ROOT, 'other', 'dev')
const ABOVE = join(HOME, 'above')
const ABOVE_TWICE = join(ROOT, 'other', 'above')
const CLOSED = join(DEV, 'closed')
for (const dir of [KEYS, START, join(DEV, UI), NEAR_KEYS, join(HOME, 'sub'), join(ROOT, 'other'), CLOSED]) mkdirSync(dir, { recursive: true })
symlinkSync(DEV, LINK)
symlinkSync(LINK, TWICE)
symlinkSync(DEV, ABOVE)
symlinkSync(ABOVE, ABOVE_TWICE)
symlinkSync(join(DEV, UI), join(NEAR, 'ui'))
symlinkSync(join(HOME, 'loop-b'), join(HOME, 'loop-a'))
symlinkSync(join(HOME, 'loop-a'), join(HOME, 'loop-b'))
symlinkSync(join(ROOT, 'nowhere'), join(HOME, 'gone'))
symlinkSync(join(DEV, UI), join(DEV, 'wt', 'web', 'jump'))
symlinkSync('/proc/self/cwd', join(HOME, 'own'))
symlinkSync(join(HOME, 'own'), join(HOME, 'own-twice'))
symlinkSync('/dev/fd', join(HOME, 'handles'))
// The way to this folder is not the same for every process, though both its names are plain.
symlinkSync(`/dev/..${DEV}`, join(HOME, 'round'))
chmodSync(CLOSED, 0o000)
after(() => chmodSync(CLOSED, 0o700))

const reasonOf = (command: string): string | null =>
  selfGuardReason({ tool_name: 'Bash', cwd: START, tool_input: { command } }, paths(join(ROOT, 'state')), { isStoreGuarded: true, isRuntimeGuarded: true, keys: { dirs: [KEYS, NEAR_KEYS], launchers: [] }, refusesUnknownTargets: true })

const passes = (commands: readonly string[]): void => {
  for (const command of commands) assert.equal(reasonOf(command), null, command)
}
const refused = (commands: readonly string[]): void => {
  for (const command of commands) assert.notEqual(reasonOf(command), null, command)
}

/** A search that stays below the keys from the folder it moves to, and reaches them from the folder of the session. */
const search = (folder: string): string => `cd ${folder} && cat a; grep -rn x .. ../..`

describe('a line that moves through a link is judged from where it moves, by both names of the folder', () => {
  it('passes a line that reads only below the folder, through one link or two', () => {
    passes([search(join(DEV, UI)), search(join(LINK, UI)), search(join(TWICE, UI)), search(`"${join(LINK, UI)}"`)])
  })

  it('judges only a short line with few patterns through a link', () => {
    // One command each, so that the time to judge them stays small on a busy machine.
    const long = (folder: string): string => `${search(folder)}; cat ${'a'.repeat(2000)}`
    const many = (folder: string, count = 21): string => `${search(folder)}; cat ${'a* '.repeat(count)}`
    passes([long(join(DEV, UI)), many(join(DEV, UI)), many(join(LINK, UI), 20)])
    refused([long(join(LINK, UI)), many(join(LINK, UI))])
  })

  it('refuses a link, or two of them, that leads above the keys', () => {
    refused([
      `cd ${ABOVE} && cat a; grep -rn x .`,
      `cd ${ABOVE_TWICE} && cat a; grep -rn x .`,
      `cd ${ABOVE}/codex && cat a; grep -rn x ..`,
    ])
  })

  it('is judged from the written name and from the real one, and refused by either', () => {
    const line = `cd ${join(LINK, UI)} && cat a`
    for (const refusedFrom of [join(LINK, UI), join(DEV, UI)])
      assert.equal(fromSureFolder(line, allCommands(line), START, (_, cwd) => (cwd === START || cwd === refusedFrom ? cwd : null)), refusedFrom)
    assert.equal(fromSureFolder(line, allCommands(line), START, (_, cwd) => (cwd === START ? cwd : null)), null)
  })

  it('refuses a line that reaches keys from the name it is written with alone', () => {
    refused([`cd ${NEAR}/ui && cat a; grep -rn x ..`])
  })

  it('stays with the folder of the session beside a second move, or a way up in the name', () => {
    refused([
      `cd ${LINK}/wt && cd web/src/ui && cat a; grep -rn x .. ../..`,
      `cd ${LINK}/${UI} && cat a; cd ${LINK}/${UI} && grep -rn x .. ../..`,
      search(`${HOME}/sub/../dev/${UI}`),
      `cd ${DEV}/wt/web && cd jump && cat a; grep -rn x ..`,
    ])
  })

  it('stays with the folder of the session where the line may name it, through a link or not', () => {
    for (const folder of [join(DEV, UI), join(LINK, UI)])
      refused(['echo $OLDPWD', 'echo "${OLDPWD}"', 'echo ~-', 'cd -'].map((more) => `${search(folder)}; ${more}`))
  })

  it('stays with the folder of the session where the move is not a plain one, or another program runs', () => {
    const folder = join(LINK, UI)
    refused([
      `builtin ${search(folder)}`,
      `command ${search(folder)}`,
      `pushd ${folder} && cat a; grep -rn x .. ../..`,
      `true; ${search(folder)}`,
      `cd ${folder} & cat a; grep -rn x .. ../..`,
      `${search(folder)}; touch made`,
      `${search(folder)}; ln -sfn ${DEV} ${join(LINK, UI)}`,
    ])
  })

  it('is not sure of a way that each process sees as its own: as written, by a link on the way, or at the end', () => {
    for (const folder of ['/proc/self/cwd', '/proc/thread-self', '/proc/123/cwd', '/dev/fd', join(HOME, 'own'), join(HOME, 'own-twice', 'sub'), join(HOME, 'handles'), join(HOME, 'round', UI)])
      assert.equal(goesByPerProcess(folder), true, folder)
    for (const folder of [join(LINK, UI), join(TWICE, UI), DEV, '/']) assert.equal(goesByPerProcess(folder), false, folder)
    refused([search(join(HOME, 'round', UI))])
  })

  it('stays with the folder of the session where the folder cannot be told or entered', () => {
    refused([search(join(HOME, 'loop-a')), search(join(HOME, 'gone')), search(join(LINK, 'closed')), search(join(LINK, 'no-such'))])
  })
})
