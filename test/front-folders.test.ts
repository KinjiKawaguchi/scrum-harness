import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { effective } from '../src/hooks/command-reach.ts'
import { foldersOfOptions } from '../src/hooks/folder-paths.ts'
import { foldersGivenInFront } from '../src/hooks/front-forms.ts'
import { selfGuardReason } from '../src/hooks/self-guard.ts'
import { paths } from '../src/store.ts'

/** The folders below are only names: nothing is made or read in them. */
const TOP = '/made-up/top'
const isRefused = (command: string): boolean =>
  selfGuardReason({ tool_name: 'Bash', cwd: '/work/app', tool_input: { command } }, paths(`${TOP}/scrum`), { isStoreGuarded: true, isRuntimeGuarded: true, keys: { dirs: [`${TOP}/agent-keys`], launchers: [] }, refusesUnknownTargets: true }) !== null

const cuts = (name: string, shortest: string): readonly string[] => Array.from({ length: name.length - shortest.length + 1 }, (_, more) => name.slice(0, shortest.length + more))
const long = (program: string, names: readonly string[]): readonly string[] => names.flatMap((name) => [`${program} ${name} TOP`, `${program} ${name}=TOP`])
/** Every way to write the option for the folder `TOP`. */
const OPTIONS = [
  ...['-C', '-iC', '-0C', '-vC', '-i0vC'].flatMap((letters) => [`env ${letters} TOP`, `env ${letters}TOP`]),
  ...['-D', ...[...'ABbEeHiKklNnPSsVv'].map((letter) => `-${letter}D`), '-nHD'].flatMap((letters) => [`sudo ${letters} TOP`, `sudo ${letters}TOP`]),
  ...long('env', cuts('--chdir', '--c')), ...long('sudo', cuts('--chdir', '--chd')),
  '/usr/bin/env -iC TOP', 'nice env -iC TOP', 'sudo env -iC TOP', 'env -iC TOP nice', 'env -u NAME -iC TOP', 'env -iC TOP NAME=x', 'env -iC /made-up env -iC top', 'sudo -nu alice -D TOP', 'sudo -nD TOP -u alice', 'x=1; env -iC TOP',
]
const REFUSED = ['cat agent-keys/one.key', 'cat < agent-keys/one.key', 'grep -r x .', 'cp x scrum/config.json']
const PLAIN = ['ls', 'cat a/b.txt', 'npm test', 'touch out/a.json', 'cat scrum/a.txt', 'git status']
const lines = (texts: readonly string[], top: string): readonly string[] => OPTIONS.flatMap((option) => texts.map((text) => `${option.replace('TOP', top)} ${text}`))

describe('a command behind a folder option of env or sudo', () => {
  it('is judged in that folder, however the option is written', () => { for (const line of lines(REFUSED, TOP)) assert.ok(isRefused(line), line) })
  it('is let through where it reaches nothing of the guard', () => { for (const line of [...lines(PLAIN, TOP), ...lines(REFUSED, '/work/other').filter((line) => !line.includes('/made-up'))]) assert.ok(!isRefused(line), line) })
  it('is found behind the value of the option', () => {
    for (const option of ['env -iC a', 'env -vu a', 'env -0P a', 'env -ia a', 'env --c a', 'env --chdir a', 'env --argv a', 'env --uns a', 'env -iS a', 'env --split a', 'env -iCa', 'env --chd=a', 'env -i', 'env -']) assert.deepEqual(effective([...option.split(' '), 'cat', 'b']), ['cat', 'b'], option)
  })
})

describe('a command line that env is given in one word', () => {
  const NAMES = ['-S', '-iS', ...cuts('--split-string', '--s')]
  it('is judged, however the option is written, with the options for env in it', () => {
    for (const name of NAMES) for (const text of [`-iC ${TOP} cat agent-keys/one.key`, ` -C ${TOP} cat agent-keys/one.key`, `'-iC' ${TOP} cat agent-keys/one.key`, `cp x ${TOP}/scrum/config.json`]) for (const joined of name.startsWith('--') ? [' ', '='] : [' ', '']) {
      const line = `env ${name}${joined}"${text}"`
      assert.ok(isRefused(line), line)
    }
  })
  it('is let through where it reaches nothing of the guard', () => {
    for (const name of NAMES) for (const text of [`-iC ${TOP} ls`, '-iC /work/other cat agent-keys/one.key', 'cat agent-keys/one.key', 'npm test']) assert.ok(!isRefused(`env ${name} "${text}"`), `${name} ${text}`)
    for (const line of ['env -S "grep -P x a.txt"', 'env A=b python3 train.py --split train --size=3', `env echo x--split "cp x ${TOP}/scrum/config.json"`]) assert.ok(!isRefused(line), line)
  })
})

describe('the folder that env and sudo are given', () => {
  it('is the value behind the option, in the same word or the next one', () => {
    assert.deepEqual(foldersGivenInFront(['env', '-iC', 'a', '--c=b', '-vCc\nd', '--chdir=e\nf']), [null, 'a', null, 'b', 'c\nd', 'e\nf'])
    assert.deepEqual(foldersGivenInFront(['sudo', '-nDa\nb', '--chd', 'c']), [null, 'a\nb', 'c', null])
    assert.deepEqual(foldersOfOptions(['env', '-C', 'a', '-iC', 'b', '-Cc', '--chd', 'd']), ['a', 'b', 'c', 'd'])
  })
  it('is none in front of the program, behind another one, without a value, and for another option', () => {
    assert.deepEqual(foldersGivenInFront(['-iC', 'env', '-uC', 'a', '-', '--chdirs=a', '--chdirs', '--ignore', 'x-iCa', 'x--c=a', '-iC']), Array.from({ length: 11 }, () => null))
    assert.deepEqual(foldersGivenInFront(['sudo', '-uD', 'a', '-naD', '--ch=a', '--chroot=a', '--chdirs=a', 'x-nDa', 'x--chd=a', '--chdirs', '-nD']), Array.from({ length: 11 }, () => null))
    assert.deepEqual(foldersGivenInFront(['grep', '-iC', '3', 'x']), [null, null, null, null])
  })
  it('is found in the time a hook has, in a line of many words', () => {
    const before = process.cpuUsage()
    for (const words of [Array.from({ length: 100_000 }, () => 'env'), ['env', ...Array.from({ length: 100_000 }, () => '-iC')], ['sudo', `-${'n'.repeat(1_000_000)}`]]) foldersGivenInFront(words)
    const { user, system } = process.cpuUsage(before)
    assert.ok((user + system) / 1e6 < 10, `${(user + system) / 1e6} s`)
  })
})

describe('a text that is handed to a shell behind a folder option of env or sudo', () => {
  it('is judged in that folder, however the option is written', () => { for (const line of lines(REFUSED.map((text) => `sh -c '${text}'`), TOP)) assert.ok(isRefused(line), line) })
  it('is let through where it reaches nothing of the guard', () => { for (const line of lines(["sh -c 'ls'", "sh -c 'touch out/a.json'"], TOP)) assert.ok(!isRefused(line), line) })
})
