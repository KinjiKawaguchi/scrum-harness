import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { allCommands } from '../src/hooks/command-reach.ts'
import { withPathspecsWritten } from '../src/hooks/git-pathspecs.ts'
import { selfGuardReason } from '../src/hooks/self-guard.ts'
import { paths } from '../src/store.ts'

const ROOT = realpathSync(mkdtempSync(join(tmpdir(), 'scrum-pathspecs-')))
const repository = (at: string): string => {
  mkdirSync(join(at, '.git'), { recursive: true })
  return at
}
const REPO = repository(join(ROOT, 'dev', 'work'))
const KEYS = join(ROOT, 'dev', 'keys')
const HOLDER = repository(join(ROOT, 'holder'))
const INSIDE = repository(join(ROOT, 'vault', 'keys', 'work'))
for (const dir of [KEYS, join(HOLDER, 'keys')]) mkdirSync(dir, { recursive: true })

const reasonOf = (command: string, cwd = REPO): string | null =>
  selfGuardReason({ tool_name: 'Bash', cwd, tool_input: { command } }, paths(join(ROOT, 'state')), { isStoreGuarded: true, isRuntimeGuarded: true, keys: { dirs: [KEYS, join(HOLDER, 'keys'), join(ROOT, 'vault', 'keys')], launchers: [] }, refusesUnknownTargets: true })

const passes = (commands: readonly string[]): void => {
  for (const command of commands) assert.equal(reasonOf(command), null, command)
}
const refused = (commands: readonly string[], cwd?: string): void => {
  for (const command of commands) assert.notEqual(reasonOf(command, cwd), null, command)
}

/** A pathspec whose plain path stays in the repository. */
const SPEC = `':(glob)app/*/src/**'`
const SEARCH = `git grep -n x HEAD -- ${SPEC}`

describe('a magic pathspec of git grep in a revision is judged as the plain path it stands for', () => {
  it('passes a search of a revision, with each magic and the options that only say how to search', () => {
    passes([
      SEARCH,
      `git grep -niE "a|b" origin/main -- src ':(glob)app/*/src/**' docs ':!*test*' | cut -c1-200 | head -40`,
      `git grep -e x HEAD -- ${SPEC}`,
      `git grep -e x -e y HEAD main -- ${SPEC}`,
      `git --no-pager grep -P -A 3 -C2 --heading x HEAD -- ${SPEC}`,
      `git grep x HEAD -- ':(top)app/*/src'`,
      `git grep x HEAD -- ':(icase)app/*'`,
      `git grep x HEAD -- ':(literal)app/*'`,
      `git grep x HEAD -- ':(exclude)app/*/src'`,
      `git grep x HEAD -- ':(top,glob)app/*/src/**'`,
    ])
  })

  it('refuses where a revision is not surely what is searched', () => {
    refused([
      `git grep x -- ${SPEC}`,
      `git grep -e HEAD -- ${SPEC}`,
      `git grep x HEAD ${SPEC}`,
      `git grep x ${SPEC} HEAD --`,
      `git grep x HEAD -- -- ${SPEC}`,
      `git grep x :/fix -- ${SPEC}`,
      `git grep x "$rev" -- ${SPEC}`,
      `git grep x $rev -- ${SPEC}`,
    ])
  })

  it('refuses an option that runs a program, reads the disk or searches elsewhere, and any other that is not listed', () => {
    const options = ['--no-index', '--untracked', '--recurse-submodules', '-O', '-Oless', '--open-files-in-pager', '-f patterns', '--textconv', '--ext-grep', '-ne', '-A x', '--and', '--unknown']
    refused(options.map((option) => `git grep ${option} x HEAD -- ${SPEC}`))
  })

  it('refuses where git is told of another place, or may be another thing', () => {
    refused([
      ...['-C /work/other', '--git-dir=/work/other/.git', '--work-tree /work/other', '-c core.worktree=/work/other'].map((option) => `git ${option} grep x HEAD -- ${SPEC}`),
      `GIT_DIR=/work/other/.git ${SEARCH}`,
      `export GIT_WORK_TREE=/work/other; ${SEARCH}`,
      `cd /work/other && ${SEARCH}`,
      `pushd /work/other; ${SEARCH}`,
      `git() { true; }; ${SEARCH}`,
      `alias git=true; ${SEARCH}`,
      `PATH=bin; ${SEARCH}`,
      `/work/other/${SEARCH}`,
      `${SEARCH}; /work/other/${SEARCH}`,
      `env ${SEARCH}`,
    ])
  })

  it('refuses a word that the shell may change, other magic, and other subcommands', () => {
    refused([
      String.raw`git grep x HEAD -- :\(glob\)app/*/src/**`,
      `git grep x HEAD -- ":(glob)app/*/$x"`,
      `git grep x HEAD -- ':(attr:text)app/*'`,
      ...['log', 'diff', 'ls-files'].map((name) => `git ${name} HEAD -- ${SPEC}`),
    ])
  })

  it('refuses where an excluded word names what is guarded, or the line takes the words of a command back', () => {
    refused([`git grep -n x HEAD -- ':(exclude)../keys/*'`, `git grep -n x HEAD -- ':(top,exclude)../k*/*'`])
    // An excluded word is judged from the root as well.
    mkdirSync(join(REPO, 'sub'), { recursive: true })
    refused([`git grep -n x HEAD -- ':(exclude)../keys/*'`], join(REPO, 'sub'))
    refused(['echo $_', 'echo "${_}"', 'cat ${_#*)}', 'echo ${#_}', 'echo $BASH_COMMAND', 'echo ${BASH_ARGV[0]}'].map((more) => `${SEARCH}; ${more}`))
    passes([`${SEARCH}; echo $_name \${_other}`])
  })

  it('refuses beside the signs that group the patterns', () => {
    refused([`git grep \\( -e x \\) -- ${SPEC}`, `git grep \\( -e x \\) HEAD -- ${SPEC}`, `git grep -e x '!' HEAD -- ${SPEC}`, `git grep '!' -e x HEAD -- ${SPEC}`])
  })

  /** Whether the pathspecs of a line are written out, asked of the step itself: what it takes to judge the line does not come into it. */
  const isWritten = (line: string, cwd = REPO): boolean => {
    const keyDirs = [KEYS, join(HOLDER, 'keys'), join(ROOT, 'vault', 'keys')]
    return withPathspecsWritten(allCommands(line), { source: line, cwd, isRedefining: false, p: paths(join(ROOT, 'state')), keyDirs }).some(({ words }) => words.includes('app/*/src/**'))
  }

  it('writes out only a few magic words of a line', () => {
    const many = (count: number): string => `git grep x HEAD -- ${`${SPEC} `.repeat(count)}`
    assert.equal(isWritten(many(20)), true)
    for (const line of [many(21), `${many(20)}; ${SEARCH}`]) assert.equal(isWritten(line), false, line)
    refused([many(21)])
  })

  it('writes nothing out where the repository holds a key folder or stands in one', () => {
    assert.equal(isWritten(SEARCH), true)
    for (const cwd of [HOLDER, INSIDE, ROOT]) assert.equal(isWritten(SEARCH, cwd), false, cwd)
  })

  it('refuses a path that reaches the keys, and any in a repository that holds them or stands in them', () => {
    refused([`git grep x HEAD -- ':(glob)../keys/*'`, `git grep x HEAD -- ':(top)../k*/*'`])
    refused([SEARCH], HOLDER)
    refused([SEARCH], INSIDE)
    refused([SEARCH], ROOT)
  })
})
