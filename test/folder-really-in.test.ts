import { afterEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { isUnreadable } from '../src/hooks/command-reach.ts'
import { selfGuardReason } from '../src/hooks/self-guard.ts'
import { paths } from '../src/store.ts'

const realPlatform = process.platform
afterEach(() => Object.defineProperty(process, 'platform', { value: realPlatform }))

// The folders are not on the disk, so that the disk this runs on does not decide what their names are.
const state = join('/zz-really', 'st')
const p = paths(state)
const refuses = (command: string, cwd = '/work/app'): boolean =>
  isUnreadable(command) || selfGuardReason({ tool_name: 'Bash', cwd, tool_input: { command } }, p, { isStoreGuarded: true, isRuntimeGuarded: true, keys: null, refusesUnknownTargets: true }) !== null

const messages = join(state, 'talk', 'messages')
const FILE = ['config', 'json'].join('.')
/** Parts of a line that hold a change of folder that does not take place, or that the shell reads another way. */
const NOT_TAKEN: readonly string[] = [
  'cd /no/such/folder',
  'false && cd /elsewhere',
  'true || cd /elsewhere',
  'if false; then cd /elsewhere; fi',
  'while false; do cd /elsewhere; done',
  'cd /elsewhere &',
  'cd /elsewhere | cat',
  '(cd /elsewhere)',
  'cd /elsewhere a',
  'cd old new',
  'command cd /elsewhere',
  'noglob cd /elsewhere',
]
const WRITES: readonly ((name: string) => string)[] = [(name) => `echo x > ${name}`, (name) => `rm -rf ${name}`, (name) => `tee ${name}`, (name) => `cp x ${name}`]
const GUARDED: ReadonlyArray<readonly [string, string]> = [[state, FILE], [messages, 'a'], [join(state, 'talk'), 'messages'], ['/zz-really', 'st']]

describe('a line that holds a change of folder that may not take place', () => {
  it('is judged in each folder the shell may be in, so a write there is refused', () => {
    for (const platform of ['darwin', 'linux']) {
      Object.defineProperty(process, 'platform', { value: platform })
      for (const [folder, name] of GUARDED) for (const move of NOT_TAKEN) for (const write of WRITES) {
        const line = `cd ${folder}; ${move}; ${write(name)}`
        assert.equal(refuses(line), true, `${platform}: ${line}`)
      }
    }
  })

  it('is judged where it started when what changes the folder is itself disabled or given another meaning', () => {
    const DISABLERS = ['functions[cd]=:', 'functions[pushd]=:', 'aliases[cd]=:', 'disable cd', 'disable -r cd', 'enable -n cd', 'enable -n pushd', 'alias cd=:', 'cd() { :; }', 'function cd { :; }']
    for (const disabler of DISABLERS) for (const mover of ['cd', 'pushd']) {
      assert.equal(refuses(`${disabler}; ${mover} /work/app; echo x > ${FILE}`, state), true, disabler)
      assert.equal(refuses(`${disabler}\n${mover} /work/app\necho x > ${FILE}`, state), true, disabler)
      assert.equal(refuses(`${disabler}; ${mover} /work/app; echo x > notes.txt`, state), false, disabler)
    }
  })

  it('is judged in any folder when zsh is given two words, which puts the second in the place of the first in the path of the folder', () => {
    for (const mover of ['cd', 'pushd']) {
      assert.equal(refuses(`${mover} xx st; echo x > ${FILE}`, '/zz-really/xx'), true, mover)
      assert.equal(refuses(`${mover} xx st; echo x > notes.txt`, '/zz-really/xx'), false, mover)
    }
  })

  it('is judged the same when the parts stand on lines of their own, and in a group', () => {
    for (const move of NOT_TAKEN) {
      assert.equal(refuses(`cd ${state}\n${move}\necho x > ${FILE}`), true, move)
      assert.equal(refuses(`{ cd ${state}; ${move}; echo x > ${FILE}; }`), true, move)
    }
  })

  it('leaves an ordinary line allowed whose folders are not guarded', () => {
    for (const move of NOT_TAKEN) for (const write of WRITES) assert.equal(refuses(`cd /work/app; ${move}; ${write('notes.txt')}`), false, `${move} ${write('notes.txt')}`)
    assert.equal(refuses('cd /work/app && make > out.log; cd /work/other && echo x > notes.txt'), false)
  })

  it('keeps what a subshell does to the folder in the subshell, and judges the lines after it where the shell is', () => {
    assert.equal(refuses(`(cd ${state}); echo x > ${FILE}`), false)
    assert.equal(refuses(`(cd ${state}; echo x > ${FILE})`), true)
  })

  it('judges in the folders it kept and where nothing is known when a line moves among more folders than it keeps', () => {
    const many = Array.from({ length: 30 }, (_, index) => `cd /w${index}`).join('; ')
    assert.equal(refuses(`${many}; echo x > ${FILE}`), true)
    assert.equal(refuses(`${many}; echo x > notes.txt`), false)
  })
})
