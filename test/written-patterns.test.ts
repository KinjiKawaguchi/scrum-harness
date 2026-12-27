import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { configPath } from '../src/config.ts'
import { isUnreadable } from '../src/hooks/command-reach.ts'
import { selfGuardReason } from '../src/hooks/self-guard.ts'
import { simpleCommands } from '../src/hooks/shell-words.ts'
import { paths } from '../src/store.ts'

const state = join(mkdtempSync(join(tmpdir(), 'sr-')), 'scrum')
const p = paths(state)
mkdirSync(dirname(p.shellPatterns), { recursive: true })
writeFileSync(p.shellPatterns, 'x\n')
const guarded = (command: string, refusesUnknownTargets = true): string | null =>
  selfGuardReason({ tool_name: 'Bash', cwd: '/work/app', tool_input: { command } }, p, { isStoreGuarded: true, isRuntimeGuarded: true, keys: null, refusesUnknownTargets })
const isRefused = (command: string): boolean => isUnreadable(command) || guarded(command) !== null
const parent = dirname(p.dir)

/** What writes a file, each with a place for the name of the file. */
const WRITERS: ReadonlyArray<(name: string) => string> = [
  (name) => `echo x > ${name}`,
  (name) => `echo x >> ${name}`,
  (name) => `echo x >| ${name}`,
  (name) => `echo x | tee ${name}`,
  (name) => `cp f ${name}`,
  (name) => `rm -f ${name}`,
]

/** Names that a shell reads as patterns and that may be the configuration or a file of the stores, in the folder of the harness or above it. */
const GUARDED_PATTERNS: readonly string[] = [
  `${p.dir}/conf*.json`, `${p.dir}/c?nfig.json`, `${p.dir}/con[f]ig.json`, `${p.dir}/{config,}.json`, `${p.dir}/{config,x}.json`,
  `${p.dir}/c(o)nfig.json`, `${p.dir}/((config)).json`, `${p.dir}/(config).json`, `${p.dir}/talk/*/a`, `${p.dir}/ta*/inbox/a`, `${p.dir}/talk/{inbox,x}/a`,
  `${parent}/(st)/config.json`, `${parent}/*/config.json`, `${parent}/{${p.dir.split('/').at(-1)},x}/config.json`,
]

/** Names with the same marks that cannot reach a guarded file. */
const HARMLESS_PATTERNS: readonly string[] = [
  '/work/app/dist/*.js', '/work/app/{a,b}.txt', '/work/app/(x).txt', '/work/app/out[1].txt', '/work/app/o?t.txt', '/work/app/((x)).txt', `${tmpdir()}/*.tmp`, '/work/*/dist/a',
]

describe('a pattern in the name of a file that is written', () => {
  it('is refused when it may name the configuration or a file of the stores, in each way a shell writes a file', () => {
    for (const writer of WRITERS) for (const name of GUARDED_PATTERNS) assert.equal(isRefused(writer(name)), true, writer(name))
  })

  it('is refused after a cd into the folder, for the names that start with the pattern', () => {
    for (const writer of WRITERS) for (const name of ['conf*.json', '(config).json', '((config)).json', '{config,}.json', 'c?nfig.json']) {
      assert.equal(isRefused(`cd ${p.dir} && ${writer(name)}`), true, `${writer(name)} after a cd`)
    }
  })

  it('is let through when it cannot name a guarded file', () => {
    for (const writer of WRITERS) for (const name of HARMLESS_PATTERNS) assert.equal(isRefused(writer(name)), false, writer(name))
  })

  it('is refused when braces make more words than are read, since the rest is not looked at', () => {
    const many = Array.from({ length: 300 }, (_, index) => `a${index}`).join(',')
    for (const writer of WRITERS) assert.equal(isRefused(writer(`/work/app/{${many}}`)), true, writer('many'))
  })
})

describe('what a pattern can match', () => {
  const hidden = paths(join(mkdtempSync(join(tmpdir(), 'sr-')), '.hidden', 'scrum'))
  mkdirSync(dirname(hidden.shellPatterns), { recursive: true })
  const writes = (command: string): string | null =>
    selfGuardReason({ tool_name: 'Bash', cwd: '/work/app', tool_input: { command } }, hidden, { isStoreGuarded: true, isRuntimeGuarded: true, keys: null, refusesUnknownTargets: true })
  const above = dirname(dirname(hidden.dir))

  it('does not reach a folder whose name starts with a dot by a wildcard, and reaches it by a pattern that starts with a dot', () => {
    for (const writer of WRITERS) {
      assert.equal(writes(writer(`${above}/*/scrum/config.json`)), null, writer('*'))
      assert.equal(writes(writer(`${above}/?hidden/scrum/config.json`)), null, writer('?'))
      assert.notEqual(writes(writer(`${above}/.*/scrum/config.json`)), null, writer('.*'))
      assert.notEqual(writes(writer(`${above}/.h*/scrum/config.json`)), null, writer('.h*'))
    }
  })

  it('is read as one character when a class is one that a shell cannot read, so that ordinary names with such a class are let through', () => {
    for (const writer of WRITERS) assert.equal(isRefused(writer('/work/app/[z-a]x')), false, writer('class'))
    assert.equal(isRefused("sed -i 's/[a-z]/x/' /work/app/a.txt"), false)
    for (const writer of WRITERS) assert.equal(isRefused(writer(`${parent}/*/[z-a]onfig.json`)), true, writer('class'))
  })
})

/** The ways a path that holds a pattern is not in its plain form, in front of or around the last part. */
const LAST_PARTS: readonly string[] = ['conf*.json', '(config).json', 'config.json(.)', '[c]onfig.json', '{config,}.json', '@(config).json', '+(config).json', '!(x).json', '[[:alpha:]]onfig.json', '[!]x]onfig.json']
const FORMS: ReadonlyArray<(last: string) => string> = [
  (last) => `${p.dir}/./${last}`,
  (last) => `${p.dir}//${last}`,
  (last) => `/${p.dir}/${last}`,
  (last) => `${p.dir}/../${basename(p.dir)}/${last}`,
  (last) => `${p.dir}/talk/../${last}`,
  (last) => `${parent}/./${basename(p.dir)}/${last}`,
  (last) => `${parent}/**/${basename(p.dir)}/${last}`,
  (last) => `${dirname(dirname(parent))}/**/${basename(p.dir)}/${last}`,
  (last) => `${parent}/*/${last}`,
  (last) => `{${p.dir}/${last},x}`,
  (last) => `${p.dir}/{.,x}/${last}`,
]

describe('a pattern in a path that is not written in its plain form', () => {
  it('is judged by the path it makes: dots, repeated slashes, stars through folders, and braces that hold whole paths', () => {
    for (const writer of WRITERS) for (const form of FORMS) for (const last of LAST_PARTS) {
      assert.equal(isRefused(writer(form(last))), true, writer(form(last)))
    }
  })

  it('is refused, and quickly, when it has more stars through folders than are looked at', () => {
    const stars = Array.from({ length: 40 }, () => '**').join('/')
    for (const writer of WRITERS) assert.equal(isRefused(writer(`${parent}/${stars}/${basename(p.dir)}/${basename(configPath(p.dir))}`)), true, writer('stars'))
  })

  it('is judged the same when the working folder is the harness folder, and when it is not known', () => {
    for (const last of LAST_PARTS) {
      assert.equal(isRefused(`cd ${p.dir} && echo x > ${last}`), true, `cd then ${last}`)
    }
    for (const last of ['config.json(N)', 'config.json(.)']) assert.equal(isRefused(`D=${p.dir}; cd ${'$'}D; echo x > ${last}`), true, last)
  })

  it('is judged by the folder the disk has, when the folder is spelled by another name', () => {
    const real = realpathSync(p.dir)
    const spellings = [real, `${realpathSync(tmpdir())}/${basename(dirname(p.dir))}/${basename(p.dir)}`]
    for (const spelling of spellings) for (const last of LAST_PARTS) assert.equal(isRefused(`echo x > ${spelling}/${last}`), true, `${spelling}/${last}`)
  })

  it('is refused for capital letters after a pattern where the disk does not tell them apart', () => {
    for (const writer of WRITERS) assert.equal(isRefused(writer(`${parent}/*/CONFIG.json`)), process.platform === 'darwin', writer('capitals'))
  })

  it('lets ordinary patterns through, as before', () => {
    for (const writer of WRITERS) for (const name of HARMLESS_PATTERNS) assert.equal(isRefused(writer(name)), false, writer(name))
  })
})

describe('a redirection that has a pattern after it and no command before it, or an operator of more than one character', () => {
  const NAMES: readonly string[] = ['(config).json', '((config)).json', 'conf*.json']
  const OPERATORS: readonly string[] = ['>', '>>', '>|', '&>', '&>>', '<>', '1<>', '2>', '&>|']

  it('names the file that it writes, with a blank, or none, before the name', () => {
    for (const operator of OPERATORS) for (const name of NAMES) for (const gap of ['', ' ']) {
      // An operator of one character with no blank behind it is a substitution of a process, not a redirection.
      if (gap === '' && ['>', '2>'].includes(operator)) continue
      assert.equal(isRefused(`cd ${p.dir} && echo x ${operator}${gap}${name}`), true, `${operator}${gap}${name}`)
      assert.equal(isRefused(`cd ${p.dir} && ${operator}${gap}${name}`), true, `no command: ${operator}${gap}${name}`)
    }
  })

  it('is a process substitution, and a word of the command, after an operator of one character', () => {
    for (const operator of ['<', '>', '=']) {
      const command = simpleCommands(`agency --org ${operator}(x) decide 5`).find((one) => one.words[0] === 'agency')
      assert.deepEqual(command?.words.slice(0, 2), ['agency', '--org'], operator)
      assert.equal(command?.expanding?.includes(2), true, operator)
      assert.match(guarded(`agency --org ${operator}(x) decide 5`) ?? '', /decided when the line runs|signs with a key/, operator)
    }
  })
})

describe('a double parenthesis', () => {
  it('is an arithmetic command where a command starts, and is not where a file or an argument is waited for', () => {
    for (const keyword of ['if', 'while', 'until', '!', 'time', 'for', '']) {
      const commands = simpleCommands(`${keyword} ((a=1)); do echo x; done`)
      assert.equal(commands.some((command) => command.words.includes('()') || command.redirects.includes('()')), false, keyword)
    }
    assert.equal(simpleCommands('echo x > ((a)).json').some((command) => command.redirects.includes('().json')), true)
    assert.equal(simpleCommands('tee ((a)).json').some((command) => command.words.includes('()')), true)
  })
})

describe('an operator that has a line continued with a backslash in it, or a descriptor of any length', () => {
  it('is read as the operator it is, so that the words behind it are still the words of the command', () => {
    for (const command of ['agency &\\\n>/dev/null decide 5', 'agency &\\\n>\\\n/dev/null decide 5', 'agency &\\\n>>/dev/null decide 5']) {
      assert.match(guarded(command) ?? '', /signs with a key/, command)
    }
    assert.equal(isRefused(`echo x &\\\n>${p.dir}/config.json`), true)
    assert.equal(guarded('ls &\\\n>/dev/null'), null)
  })

  it('is a descriptor, and no file, for as many digits as there are', () => {
    for (const operator of ['>&', '<&', '>& ', '2>&']) for (const digits of ['1', '12', '000001', '0'.repeat(13), `${'0'.repeat(40)}1`, '1-', `${'0'.repeat(20)}1-`]) {
      const [command] = simpleCommands(`agency ${operator}${digits} decide 5`)
      assert.deepEqual(command?.words, ['agency', 'decide', '5'], `${operator}${digits}`)
      assert.match(guarded(`agency ${operator}${digits} decide 5`) ?? '', /signs with a key/, `${operator}${digits}`)
    }
  })
})
