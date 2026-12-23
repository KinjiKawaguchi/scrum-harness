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

  it('is judged in both folders when zsh or bash is given two words: the first as the folder, and the first replaced by the second in the path', () => {
    const messages = join(state, 'talk', 'messages')
    for (const mover of ['cd', 'cd -P', 'cd -L', 'pushd']) for (const write of ['rm -f a', 'echo x > a', 'tee a']) {
      assert.equal(refuses(`${mover} ${messages} x; ${write}`), true, `${mover} ${write}`)
      assert.equal(refuses(`${mover} x ${messages}; ${write}`), false, `${mover} ${write}`)
    }
    for (const mover of ['cd', 'pushd']) {
      assert.equal(refuses(`${mover} other talk; rm -f a`, join(state, 'other', 'messages')), true, mover)
      assert.equal(refuses(`${mover} other talk; rm -f a`, '/work/other/messages'), false, mover)
    }
  })

  it('keeps a folder it cannot tell among the folders when a later change of folder does not take place', () => {
    for (const unknown of ['cd "$D"', 'cd $D', 'pushd $D', 'cd "${D}"']) {
      assert.equal(refuses(`D=${state}; ${unknown}; cd /no/such/folder; echo x > ${FILE}`, '/work/app'), true, unknown)
      assert.equal(refuses(`D=/work/x; ${unknown}; cd /no/such/folder; echo x > notes.txt`, '/work/app'), false, unknown)
    }
  })

  it('judges every part in every folder any part leads to when the line has a loop, a function, a trap or an eval', () => {
    const messages = join(state, 'talk', 'messages')
    const lines = [
      `for i in 1 2; do echo x > ${FILE}; cd ${state}; done`,
      `while true; do echo x > ${FILE}; cd ${state}; done`,
      `until false; do echo x > ${FILE}; cd ${state}; done`,
      `function f { echo x > ${FILE}; }; cd ${state}; f`,
      `f() { echo x > ${FILE}; }; cd ${state}; f`,
      `f() { rm -f a; }; cd ${messages}; f`,
      `trap 'echo x > ${FILE}' EXIT; cd ${state}`,
      `eval "cd ${messages}"; rm -f a`,
      `eval "cd ${state}"; echo x > ${FILE}`,
    ]
    for (const line of lines) assert.equal(refuses(line), true, line)
    for (const unknown of ['cd "$D"', 'pushd $D']) {
      assert.equal(refuses(`for i in 1 2; do echo x > ${FILE}; ${unknown}; done`, '/work/app'), true, unknown)
      assert.equal(refuses(`for i in 1 2; do echo x > notes.txt; ${unknown}; done`, '/work/app'), false, unknown)
    }
    assert.equal(refuses(`trap 'cd ${state}' EXIT; echo x > ${FILE}`, '/work/app'), true)
    for (const line of ['for i in 1 2; do echo x > notes.txt; cd /work/other; done', 'f() { rm -f a; }; cd /work/other; f']) assert.equal(refuses(line), false, line)
  })

  it('answers a line of thousands of parts that move among folders within the time a hook has, by refusing it', () => {
    const moves = Array.from({ length: 23 }, (_, index) => `cd /w${index}`).join('; ')
    const long = `${moves}; ${Array.from({ length: 4000 }, () => 'echo hi').join('; ')}`
    const started = Date.now()
    assert.equal(refuses(long), true)
    assert.ok(Date.now() - started < 3000, `took ${Date.now() - started} ms`)
    const ordinary = Array.from({ length: 300 }, () => 'echo hi').join('; ')
    const begun = Date.now()
    assert.equal(refuses(`cd /work/app; ${ordinary}`), false)
    assert.ok(Date.now() - begun < 3000, `took ${Date.now() - begun} ms`)
  })

  it('is read with a word joined across a line that ends in a backslash, as the shell does', () => {
    const lines = [
      `fo\\\nr i in 1 2; do echo x > ${FILE}; cd ${state}; done`,
      `whi\\\nle true; do echo x > ${FILE}; cd ${state}; done`,
      `func\\\ntion f { echo x > ${FILE}; }; cd ${state}; f`,
      `f(\\\n) { echo x > ${FILE}; }; cd ${state}; f`,
      `repe\\\nat 2 do echo x > ${FILE}; cd ${state}; done`,
      `repeat 2 do echo x > ${FILE}; cd ${state}; done`,
      `unt\\\nil false; do echo x > ${FILE}; cd ${state}; done`,
    ]
    for (const line of lines) assert.equal(refuses(line), true, line)
  })

  it('answers a part of thousands of words or patterns, in any of 60 folders, within the time a hook has', () => {
    const moves = Array.from({ length: 60 }, (_, index) => `cd /w${index}`).join('; ')
    const parts = [
      `rm ${Array.from({ length: 20_000 }, (_, index) => `a${index}`).join(' ')}`,
      `rm ${Array.from({ length: 1_000 }, () => 'a1*').join(' ')}`,
      `rm ${Array.from({ length: 98 }, () => '**/a1/**/*b').join(' ')}`,
      `echo ${Array.from({ length: 2_000 }, () => '> x').join(' ')}`,
    ]
    for (const part of parts) {
      const started = Date.now()
      const answer = refuses(`${moves}; ${part}`)
      assert.ok(Date.now() - started < 6000, `took ${Date.now() - started} ms`)
      assert.equal(typeof answer, 'boolean')
    }
    const started = Date.now()
    assert.equal(refuses(`${moves}; rm ${Array.from({ length: 20_000 }, (_, index) => `a${index}`).join(' ')}`), true)
    assert.ok(Date.now() - started < 6000, `took ${Date.now() - started} ms`)
  })

  it('is judged the same when the parts stand on lines of their own, and in a group', () => {
    for (const move of NOT_TAKEN) {
      assert.equal(refuses(`cd ${state}\n${move}\necho x > ${FILE}`), true, move)
      assert.equal(refuses(`{ cd ${state}; ${move}; echo x > ${FILE}; }`), true, move)
    }
  })

  it('opens the redirection of a group where the shell is when the group starts, whatever the group does to the folder', () => {
    const GROUPS: readonly ((inner: string, redirect: string) => string)[] = [
      (inner, redirect) => `{ ${inner}; } ${redirect}`,
      (inner, redirect) => `{\n${inner}\n} ${redirect}`,
      (inner, redirect) => `if true; then ${inner}; fi ${redirect}`,
      (inner, redirect) => `for i in 1; do ${inner}; done ${redirect}`,
      (inner, redirect) => `while true; do ${inner}; break; done ${redirect}`,
      (inner, redirect) => `( ${inner} ) ${redirect}`,
    ]
    for (const group of GROUPS) for (const operator of ['>', '>>', '2>', '&>']) for (const inner of ['cd /work/other', 'cd ..', 'pushd /work/other', ':']) {
      // Where the shell starts is the folder of the guard: the file is opened there.
      assert.equal(refuses(group(inner, `${operator} ${FILE}`), state), true, `${inner} ${operator}`)
      assert.equal(refuses(group(inner, `${operator} notes.txt`), state), false, `${inner} ${operator} (an ordinary file)`)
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

  it('judges in every folder it keeps, and refuses a line that moves among more folders than it keeps', () => {
    const folders = (count: number): string => Array.from({ length: count }, (_, index) => `cd /w${index}`).join('; ')
    assert.equal(refuses(`${folders(30)}; echo x > ${FILE}`), false)
    assert.equal(refuses(`${folders(30)}; cd ${state}; cd /no/such/folder; echo x > ${FILE}`), true)
    assert.equal(refuses(`${folders(30)}; echo x > notes.txt`), false)
    for (const count of [70, 200]) assert.equal(refuses(`${folders(count)}; echo x > notes.txt`), true, String(count))
    for (const loop of ['for i in 1; do :; done', 'f() { :; }']) assert.equal(refuses(`${loop}; ${folders(70)}; echo x > notes.txt`), true, loop)
    // Relative folders double what is kept at each step.
    const relative = ['cd /a', ...Array.from({ length: 12 }, (_, index) => `cd b${index} || cd c${index}`)].join('; ')
    assert.equal(refuses(`${relative}; echo x > notes.txt`), true)
  })
})
