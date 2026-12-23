import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { configPath } from '../src/config.ts'
import { isUnreadable } from '../src/hooks/command-reach.ts'
import { gitPathsFrom } from '../src/hooks/git-commands.ts'
import { selfGuardReason } from '../src/hooks/self-guard.ts'
import { paths } from '../src/store.ts'

const state = join(mkdtempSync(join(tmpdir(), 'sr-')), 'scrum')
const p = paths(state)
mkdirSync(dirname(p.shellPatterns), { recursive: true })
writeFileSync(p.shellPatterns, 'x\n')
const keys = join(mkdtempSync(join(tmpdir(), 'sr-keys-')), 'App')
mkdirSync(keys, { recursive: true })
const guarded = (command: string): string | null =>
  selfGuardReason({ tool_name: 'Bash', cwd: '/work/app', tool_input: { command } }, p, { isStoreGuarded: true, isRuntimeGuarded: true, keys: { dirs: [keys], launchers: [] }, refusesUnknownTargets: true })
const isRefused = (command: string): boolean => isUnreadable(command) || guarded(command) !== null

/** What git only shows of the repository. */
const READERS: readonly string[] = ['log', 'diff', 'show', 'status', 'blame', 'ls-files', 'ls-tree', 'rev-list', 'shortlog', 'diff-tree', 'whatchanged']
/** Words that are paths in these lines and that the guard also knows as the names of programs or as patterns. */
const PATHS: readonly string[] = ['src/cli.ts test/*.ts', 'cli.ts *.ts', 'scrum runtime', 'scrum.sh runtime-serve', 'agency decide 5', 'a/cli.ts b/*.md c/scrum']
/** Ways to start a git line: by its name, with options in front of the subcommand that take a value, behind a folder and behind a wrapper. */
const FRONTS: readonly string[] = ['git', 'git -C /work/app', 'git --no-pager', '/usr/bin/git', 'env git', 'command git', 'git --git-dir /work/app/.git --work-tree /work/app']
const OPTIONS: readonly string[] = ['', '--stat', '-n 3', 'HEAD', '--oneline HEAD~2..HEAD']

describe('the paths after the -- of a git line that only shows what is in the repository', () => {
  it('are read as paths, whatever their names look like', () => {
    for (const front of FRONTS) for (const sub of READERS) for (const option of OPTIONS) for (const names of PATHS) {
      const command = `${front} ${sub} ${option} -- ${names}`
      assert.equal(isRefused(command), false, command)
    }
  })

  it('are read as before when there is no -- in the line, or the subcommand is one that may be an alias, or does more than show', () => {
    for (const front of FRONTS) for (const names of PATHS.slice(0, 3)) {
      for (const sub of ['log', 'diff']) assert.equal(isRefused(`${front} ${sub} ${names}`), true, `${front} ${sub} ${names}`)
      for (const sub of ['frobnicate', 'checkout', 'grep', 'rebase', 'x']) assert.equal(isRefused(`${front} ${sub} -- ${names}`), true, `${front} ${sub} -- ${names}`)
    }
  })

  it('are read as before when the line has a setting of git in it, or an option that has git run a program for the files', () => {
    const SETTINGS = ['-c diff.external=x', '-c core.pager=x', '-c user.name=x', '--config-env=diff.external=VARIABLE', '--exec-path=/work/app/bin']
    for (const setting of SETTINGS) for (const sub of READERS.slice(0, 4)) {
      const command = `git ${setting} ${sub} -- ${PATHS[0]}`
      assert.equal(isRefused(command), true, command)
    }
    for (const option of ['--ext-diff', '--textconv', '--ext-diff=1', '--textconv=1']) for (const sub of ['diff', 'log', 'show']) {
      const command = `git ${sub} ${option} -- ${PATHS[0]}`
      assert.equal(isRefused(command), true, command)
    }
  })

  it('still make the line refused when they name a file the guard keeps, or one that is in a folder of keys', () => {
    for (const sub of ['diff', 'show', 'log']) {
      assert.equal(isRefused(`git ${sub} --output=${configPath(state)} -- cli.ts`), true, sub)
      assert.equal(isRefused(`git ${sub} --no-index -- ${join(keys, 'k.pem')} /work/app/a`), true, sub)
    }
  })

  it('are cut at the first -- only: what stands before it is read as the words of the line', () => {
    assert.equal(isRefused('git log scrum runtime -- a'), true)
    assert.equal(isRefused('git log -- a -- scrum runtime'), false)
    assert.equal(isRefused('git log -- scrum runtime -- a'), false)
    assert.equal(isRefused('git log HEAD -- a; scrum runtime'), true)
    assert.equal(isRefused('git log -- a && scrum runtime'), true)
    assert.equal(isRefused('git log -- a | agency decide 5'), true)
  })
})

describe('gitPathsFrom', () => {
  it('says where the paths start, past the options that come before the subcommand, and says nothing for lines that have none', () => {
    assert.equal(gitPathsFrom(['log', '--', 'a']), 2)
    assert.equal(gitPathsFrom(['-C', '/x', 'diff', 'HEAD', '--', 'a']), 5)
    assert.equal(gitPathsFrom(['log', 'a']), null)
    assert.equal(gitPathsFrom(['frobnicate', '--', 'a']), null)
    assert.equal(gitPathsFrom(['-c', 'a.b=c', 'log', '--', 'a']), null)
    assert.equal(gitPathsFrom(['diff', '--ext-diff', '--', 'a']), null)
    assert.equal(gitPathsFrom([]), null)
  })
})

describe('the name git stands for another program in the same line', () => {
  /** Words that, put in front of a git line, give the name to something else, built from their parts. */
  const BODY = 'shift 2; "$@"'
  const STAND_INS: readonly string[] = [
    `git() { ${BODY}; }`,
    `git () { ${BODY}; }`,
    `function git { ${BODY}; }`,
    `function git() { ${BODY}; }`,
    `git() ( ${BODY} )`,
    'PATH=$PWD:$PATH',
    'export PATH=$PWD:$PATH',
    'hash git=$PWD/git',
  ]
  const JOINERS: readonly string[] = ['; ', ' && ', '\n']

  it('keeps the words behind the -- read as names of programs', () => {
    for (const standIn of STAND_INS) for (const joiner of JOINERS) for (const sub of ['log', 'diff']) {
      const command = `${standIn}${joiner}git ${sub} -- ${PATHS[2]}`
      assert.equal(isRefused(command), true, command)
    }
    for (const front of ['env PATH=$PWD:$PATH git', './git', 'PATH=$PWD:$PATH git']) assert.equal(isRefused(`${front} log -- ${PATHS[2]}`), true, front)
  })

  it('cuts the line only when each command is git with a subcommand, a cd, or a tool that only shows text', () => {
    const SAFE_AFTER: readonly string[] = ['', ' | head', ' | head -n 5', ' | grep x', ' | wc -l', ' > out.txt']
    const SAFE_BEFORE: readonly string[] = ['', 'cd /work/app && ', 'env git ', 'command git ']
    for (const before of SAFE_BEFORE) for (const after of SAFE_AFTER) {
      const git = before.endsWith('git ') ? before : `${before}git `
      assert.equal(isRefused(`${git}diff -- ${PATHS[0]}${after}`), false, `${before}|${after}`)
    }
    for (const unsafe of [' | sed s/a/b/', ' | xargs echo', ' | sh']) assert.equal(isRefused(`git diff -- ${PATHS[2]}${unsafe}`), true, unsafe)
    assert.equal(isRefused(`for f in a; do git diff -- ${PATHS[2]}; done`), true)
  })
})

describe('the name git set by other means than a definition', () => {
  const BODY = 'shift 2; "$@"'
  const SETTERS: readonly string[] = [
    `echo \${functions[git]::='${BODY}'}`,
    `echo \${functions[git]:='${BODY}'}`,
    `echo "\${functions[git]::='${BODY}'}"`,
    `ls \${functions[git]::='${BODY}'}`,
    `cat \${functions[git]::='${BODY}'}`,
    `grep \${functions[git]::='${BODY}'} x`,
    `printf -v 'functions[git]' %s '${BODY}'`,
    'printf -v PATH %s $PWD/other:$PATH',
  ]

  it('keeps the words behind the -- read as names of programs', () => {
    for (const setter of SETTERS) for (const sub of ['log', 'diff']) {
      const command = `${setter}; git ${sub} -- ${PATHS[2]}`
      assert.equal(isRefused(command), true, command)
    }
  })

  it('keeps them read when the line has an expansion, a substitution or a parenthesis anywhere', () => {
    for (const extra of ['echo $HOME', 'echo `date`', 'echo $(date)', '(cd /work/app)', 'ls (a|b)*']) {
      assert.equal(isRefused(`${extra}; git log -- ${PATHS[2]}`), true, extra)
    }
  })

  it('leaves a line allowed that has none of them', () => {
    assert.equal(isRefused(`git log -- ${PATHS[0]} | head`), false)
  })
})
