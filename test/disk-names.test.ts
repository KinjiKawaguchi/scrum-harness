import { afterEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { tmpdir } from 'node:os'
import { dirname, join, sep } from 'node:path'
import { configPath } from '../src/config.ts'
import { includesOnDisk, isSameOnDisk, onDisk } from '../src/hooks/disk-names.ts'
import { isUnreadable } from '../src/hooks/command-reach.ts'
import { selfGuardReason } from '../src/hooks/self-guard.ts'
import { paths } from '../src/store.ts'

const realPlatform = process.platform
const onPlatform = (platform: string): void => {
  Object.defineProperty(process, 'platform', { value: platform })
}
afterEach(() => onPlatform(realPlatform))

// A folder with an accented letter in its name, written in one piece, as the state folder. It is not on the disk, so that the disk this runs on does not decide what its names are.
const state = join(sep, 'zz-disk-names', 'sc\u00e9rum')
const p = paths(state)
const guarded = (command: string): string | null =>
  selfGuardReason({ tool_name: 'Bash', cwd: '/work/app', tool_input: { command } }, p, { isStoreGuarded: true, isRuntimeGuarded: true, keys: null, refusesUnknownTargets: true })
const isRefused = (command: string): boolean => isUnreadable(command) || guarded(command) !== null
/** Whether a line is refused when the variables it names are not judged on their own (only the names in it are). */
const isRefusedByNames = (command: string): boolean =>
  selfGuardReason({ tool_name: 'Bash', cwd: '/work/app', tool_input: { command } }, p, { isStoreGuarded: true, isRuntimeGuarded: true, keys: null, refusesUnknownTargets: false }) !== null

/** What writes a file, each with a place for the name of the file. */
const WRITERS: ReadonlyArray<(name: string) => string> = [
  (name) => `echo x > ${name}`,
  (name) => `echo x >> ${name}`,
  (name) => `echo x | tee ${name}`,
  (name) => `cp f ${name}`,
  (name) => `rm -f ${name}`,
]

/** The files of the guard, written out. */
const GUARDED: readonly string[] = [configPath(state), join(state, 'talk', 'inbox', 'a'), join(state, 'talk', 'messages'), join(state, 'cache', 'shell-patterns')]

/** The ways a name can be spelled that a disk may count as the same name. */
const SPELLINGS: ReadonlyArray<readonly [string, (path: string) => string]> = [
  ['capitals', (path) => path.toUpperCase()],
  ['one capital in the last name', (path) => `${dirname(path)}/${path.slice(dirname(path).length + 1).replace(/^./, (c) => c.toUpperCase())}`],
  ['the accent in two pieces', (path) => path.normalize('NFD')],
  ['capitals and the accent in two pieces', (path) => path.toUpperCase().normalize('NFD')],
]

describe('the names of the files the guard keeps, on a disk that does not tell some spellings apart', () => {
  it('are the same names whatever the case and the way an accent is written, where the disk counts them so', () => {
    for (const platform of ['darwin', 'win32']) {
      onPlatform(platform)
      for (const writer of WRITERS) for (const name of GUARDED) for (const [label, spell] of SPELLINGS) {
        assert.equal(isRefused(writer(spell(name))), true, `${platform}: ${label}: ${writer(spell(name))}`)
      }
    }
  })

  it('are told apart where the disk tells them apart, so that other files with such names are written as before', () => {
    onPlatform('linux')
    // The names of the store are guarded wherever they stand, so it is the configuration, which only this folder has, that shows the difference.
    for (const writer of WRITERS) for (const name of [configPath(state)]) for (const [label, spell] of SPELLINGS) {
      assert.equal(isRefused(writer(spell(name))), false, `linux: ${label}: ${writer(spell(name))}`)
    }
  })

  it('are refused in their plain spelling on every disk', () => {
    for (const platform of ['darwin', 'win32', 'linux']) {
      onPlatform(platform)
      for (const writer of WRITERS) for (const name of GUARDED) assert.equal(isRefused(writer(name)), true, `${platform}: ${writer(name)}`)
    }
  })

  it('are the same after a cd into the folder, for the names written relative to it', () => {
    onPlatform('darwin')
    for (const name of ['CONFIG.JSON', 'Config.json', 'TALK/inbox/a', 'Talk/Messages', 'CACHE/SHELL-PATTERNS']) {
      assert.equal(isRefused(`cd ${state.toUpperCase()} && echo x > ${name}`), true, name)
      assert.equal(isRefused(`cd ${state} && echo x > ${name}`), true, name)
    }
  })

  it('are the same when a variable stands in front of them, and when the working folder is not known', () => {
    onPlatform('darwin')
    for (const name of ['CONFIG.JSON', 'Config.json', 'TALK/inbox/a', 'CACHE/SHELL-PATTERNS']) {
      assert.equal(isRefusedByNames(`echo x > ${'$'}DIR/${name}`), true, `variable: ${name}`)
      assert.equal(isRefusedByNames(`D=/x; cd ${'$'}D; echo x > ${name}`), true, `unknown folder: ${name}`)
    }
  })

  it('are the same in the code of an interpreter, which names the file as a text', () => {
    onPlatform('darwin')
    for (const name of [configPath(state), join(state, 'talk', 'inbox', 'a'), join(state, 'cache', 'shell-patterns')]) for (const [label, spell] of SPELLINGS) {
      const named = spell(name)
      for (const command of [`python3 -c "open('${named}', 'w').write('x')"`, `node -e "require('fs').writeFileSync('${named}', 'x')"`, `ruby -e "File.write('${named}', 'x')"`]) {
        assert.equal(isRefusedByNames(command), true, `${label}: ${command}`)
      }
    }
    for (const command of ["python3 -c \"open('/work/app/NOTES.TXT', 'w').write('x')\""]) assert.equal(isRefusedByNames(command), false, command)
  })

  it('are the same for the folder of the state and the files that tell the hook what to decide by', () => {
    onPlatform('darwin')
    for (const [label, spell] of SPELLINGS) for (const writer of WRITERS) {
      for (const name of [state, join(state, 'cache'), p.shellPatterns]) assert.equal(isRefused(writer(spell(name))), true, `${label}: ${writer(spell(name))}`)
    }
  })

  it('are the same for the folders of the keys the harness keeps from the session', () => {
    const keys = join(sep, 'zz-disk-names', 'Keys', 'App')
    const reads = (path: string): string | null =>
      selfGuardReason({ tool_name: 'Bash', cwd: '/work/app', tool_input: { command: `cat ${path}` } }, p, { isStoreGuarded: true, keys: { dirs: [keys], launchers: [] } })
    for (const [label, spell] of SPELLINGS) {
      onPlatform('darwin')
      assert.notEqual(reads(`${spell(keys)}/k.pem`), null, label)
      assert.notEqual(reads(`${spell(keys)}/*`), null, label)
      assert.notEqual(reads(`${spell(dirname(keys))}/A*`), null, label)
    }
    onPlatform('darwin')
    assert.equal(reads('/work/app/k.pem'), null)
  })

  it('leave names of other files allowed on every disk', () => {
    for (const platform of ['darwin', 'win32', 'linux']) {
      onPlatform(platform)
      for (const writer of WRITERS) for (const name of ['/work/app/CONFIG.json', '/work/app/Notes/inbox', `${tmpdir()}/OUT.txt`]) {
        assert.equal(isRefused(writer(name)), false, `${platform}: ${writer(name)}`)
      }
    }
  })
})

describe('onDisk, isSameOnDisk and includesOnDisk', () => {
  it('fold case and the form of accents only where the disk does', () => {
    for (const platform of ['darwin', 'win32']) {
      onPlatform(platform)
      assert.equal(onDisk('A\u00e9B'), 'ae\u0301b', platform)
      assert.equal(isSameOnDisk('Config.JSON', 'config.json'), true, platform)
      assert.equal(includesOnDisk('x/TALK/inbox/y', 'talk/inbox'), true, platform)
    }
    onPlatform('linux')
    assert.equal(onDisk('A\u00e9B'), 'A\u00e9B')
    assert.equal(isSameOnDisk('Config.JSON', 'config.json'), false)
    assert.equal(includesOnDisk('x/TALK/inbox/y', 'talk/inbox'), false)
  })
})
