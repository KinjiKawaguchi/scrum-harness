import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { configPath } from '../src/config.ts'
import { isUnreadable, TEXT_TOOLS } from '../src/hooks/command-reach.ts'
import { selfGuardReason } from '../src/hooks/self-guard.ts'
import { paths } from '../src/store.ts'

const root = mkdtempSync(join(tmpdir(), 'rp-'))
const state = join(root, 'st')
const p = paths(state)
mkdirSync(dirname(p.shellPatterns), { recursive: true })
writeFileSync(p.shellPatterns, 'x\n')
const target = configPath(state)
const guard = (command: string, cwd = '/work/app'): boolean =>
  isUnreadable(command) || selfGuardReason({ tool_name: 'Bash', cwd, tool_input: { command } }, p, { isStoreGuarded: true, isRuntimeGuarded: true, keys: null, refusesUnknownTargets: true }) !== null
const refused = (command: string, cwd?: string): boolean => guard(command, cwd)

describe('a redirection of a command that changes the working folder', () => {
  it('is opened where the folder was before, so it names the file there', () => {
    for (const mover of ['cd', 'pushd']) for (const operator of ['>', '>>', '2>', '&>']) {
      assert.equal(refused(`cd ${state}; ${mover} /work/app ${operator} config.json`), true, `${mover} ${operator}`)
      assert.equal(refused(`${mover} ${state} ${operator} config.json`), false, `${mover} ${operator} (the folder before is another)`)
    }
  })

  it('does not change what the commands after it are judged in', () => {
    assert.equal(refused(`cd ${state}; cd /work/app; echo x > config.json`), false)
    assert.equal(refused(`cd /work/app; cd ${state}; echo x > config.json`), true)
  })
})

describe('a word that zsh takes for the path of a program', () => {
  it('names that program, in front of the line and behind what runs it', () => {
    for (const front of ['', 'sudo ', 'env ', 'noglob ', 'FOO=1 ', 'nice -n 1 ', '=sudo ', '=env FOO=1 ', '=nice -n 1 ']) for (const program of ['tee', 'cp x', 'mv x', 'rm']) {
      const line = `${front}=${program} ${target}`
      assert.equal(refused(line), true, line)
    }
  })

  it('leaves the words that only look like it alone', () => {
    for (const line of ['echo =x', 'ls =tmp', 'grep =tee notes.txt']) assert.equal(refused(line), false, line)
  })
})

describe('code of awk that opens a file by its own redirection or pipe', () => {
  const PROGRAMS = ['awk', 'gawk', 'mawk', 'nawk']
  const OPENING = [`'{print > "FILE"}'`, `'{print >> "FILE"}'`, `'{print | "cat > FILE"}'`, `'{print | "tee FILE"}'`, `'BEGIN{system("cp x FILE")}'`, `'{printf "%s", $1 > "FILE"}'`]

  it('is refused when it names a file the guard keeps', () => {
    for (const program of PROGRAMS) for (const code of OPENING) {
      const line = `${program} ${code.replaceAll('FILE', target)} input.txt`
      assert.equal(refused(line), true, line)
    }
    for (const program of PROGRAMS) assert.equal(refused(`${program} -i inplace '{print}' ${target}`), true, program)
  })

  it('is refused when the line is run from the folder of the file and names it as it is called', () => {
    for (const code of OPENING) assert.equal(refused(`cd ${state}; awk ${code.replaceAll('FILE', 'config.json')} input.txt`), true, code)
  })

  it('stays allowed when it only reads, or writes another file', () => {
    for (const program of PROGRAMS) {
      assert.equal(refused(`${program} '{print $1}' ${target}`), false, program)
      assert.equal(refused(`${program} '{print > "out.txt"}' input.txt`), false, program)
      assert.equal(refused(`${program} -F, '$1 > 5' input.txt`), false, program)
    }
  })
})

describe('a guarded program under another name', () => {
  const PROGRAMS = ['agency', 'scrum', 'scrum.sh', 'cli.ts', 'socat']
  const FOLDERS = ['', '/usr/local/bin/', './', '../bin/']

  it('is not made by a link, a copy or a move', () => {
    for (const maker of ['ln -s', 'ln', 'cp', 'cp -p', 'mv', 'install -m 755', 'rsync -a']) for (const program of PROGRAMS) for (const folder of FOLDERS) {
      const line = `${maker} ${folder}${program} ./tool`
      assert.equal(refused(line), true, line)
    }
    for (const maker of ['ln -s', 'cp']) assert.equal(refused(`${maker} "$(command -v agency)" ./tool`), true, maker)
  })

  it('leaves links and copies of other things alone', () => {
    for (const line of ['ln -s a b', 'cp notes.txt backup.txt', 'mv old.log new.log', 'cp -r src dist', 'cp scrum-notes.txt backup.txt']) assert.equal(refused(line), false, line)
  })

  it('is judged by what a path to it is, when the path is a link to one', () => {
    const bin = join(root, 'bin')
    mkdirSync(bin, { recursive: true })
    writeFileSync(join(bin, 'scrum'), '')
    symlinkSync(join(bin, 'scrum'), join(bin, 'LINKED'))
    symlinkSync(join(bin, 'scrum'), join(bin, 'ls'))
    writeFileSync(join(bin, 'plain'), '')
    for (const line of [`${join(bin, 'LINKED')} runtime serve`, `${join(bin, 'ls')} runtime serve`, `FOO=1 ${join(bin, 'LINKED')} runtime serve`]) assert.equal(refused(line), true, line)
    assert.equal(refused(`cd ${bin}; ./LINKED runtime serve`), true)
    assert.equal(refused(`${join(bin, 'plain')} runtime serve`), false)
    assert.equal(refused(`${join(bin, 'LINKED')} board list`), false)
  })
})

describe('a name of a tool that only shows text', () => {
  const DEFINITIONS: readonly ((name: string) => string)[] = [
    (name) => `${name}() { "$@"; }`,
    (name) => `${name} () { "$@"; }`,
    (name) => `function ${name} { "$@"; }`,
    (name) => `function ${name}() { "$@"; }`,
    (name) => `"${name}"() { "$@"; }`,
    (name) => `alias ${name}='x'`,
  ]

  it('is not given to a function or an alias, so the tool stays what the guard takes it for', () => {
    for (const name of TEXT_TOOLS) for (const define of DEFINITIONS) {
      const line = `${define(name)}; ${name} some words`
      assert.equal(refused(line), true, line)
    }
  })

  it('leaves functions and aliases of other names alone', () => {
    for (const line of ['greet() { echo hi; }; greet', 'function build { make; }; build', "alias ll='ls -l'", 'echo hi', 'cat notes.txt | sort']) assert.equal(refused(line), false, line)
  })
})
