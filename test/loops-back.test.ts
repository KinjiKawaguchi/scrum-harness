import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { comesBack } from '../src/hooks/loops-back.ts'
import { selfGuardReason } from '../src/hooks/self-guard.ts'
import { paths } from '../src/store.ts'

/** A folder of the test's own, with a made-up key four folders above the one the lines start in. */
const TOP = realpathSync(mkdtempSync(join(tmpdir(), 'loops-back-')))
const WORK = join(TOP, 'm', 'n', 'a', 'b')
for (const folder of [join(TOP, 'agent-keys'), join(WORK, 'c'), join(WORK, 'd.e'), join(WORK, 'web', 'c')]) mkdirSync(folder, { recursive: true })
for (const folder of ['c', 'd.e', 'web/c']) writeFileSync(join(WORK, folder, 'text'), 'word\n')
mkdirSync(join(WORK, 'shut'), { mode: 0o600 })
process.env.HOME = WORK
symlinkSync(join(WORK, 'c'), join(WORK, 'link'))
after(() => rmSync(TOP, { recursive: true, force: true }))

const refuses = (command: string, cwd: string | null = WORK): boolean =>
  selfGuardReason({ tool_name: 'Bash', cwd, tool_input: { command } }, paths(join(TOP, 'scrum')), { isStoreGuarded: true, isRuntimeGuarded: true, keys: { dirs: [join(TOP, 'agent-keys')], launchers: [] }, refusesUnknownTargets: true }) !== null
const SHELLS = [['/bin/bash', '--norc'], ['/bin/zsh', '-f']].filter(([shell]) => existsSync(shell as string)) as [string, string][]
/** Where a shell is when it has run a line. */
const endsIn = ([shell, option]: readonly [string, string], line: string): string | undefined =>
  (spawnSync(shell, [option, '-c', `${line}\n/bin/pwd`], { cwd: WORK, env: { PATH: '/usr/bin:/bin', HOME: WORK }, input: '', encoding: 'utf8', timeout: 5000 }).stdout ?? '').trimEnd().split('\n').at(-1)

const COMES_BACK = [
  'for d in c d.e; do cd $d; grep -rn word .; cd ..; done',
  'for d in c d.e; do cd "$d" && grep -rn word .; cd ..; done',
  'for d in c; do cd ${d}\ngrep -rn word .\ncd ..\ndone',
  'for d in c d.e\ndo cd "${d}" || continue; grep -rn word . | wc -l; cd ../; done',
  'for d in c d.e; do cd $d; ls *; cd ..; done',
  'cd web && for d in c; do cd $d; grep -rn word .; cd ..; done',
  'for d in c c; do cd $d; git status; grep -rn word .; cd ..; done',
  'cd ~/web && for d in c; do cd $d; grep -rn word .; cd ..; done',
  'set -euo pipefail; for d in c d.e; do cd $d; grep -rn word . | wc -l; cd ..; done',
  'set -e; set -o pipefail; for d in c d.e; do cd $d; grep -rn word . | wc -l; cd ..; done',
  'for d in c d.e; do cd $d && ls 2>&1; grep -rn word . 2>/dev/null; cd ..; done',
  'for d in c d.e; do cd $d && echo x >&2; grep -rn word .; cd ..; done',
  'for d in c d.e; do cd $d && ls &>/dev/null; grep -rn word .; cd ..; done',
  'sleep 0; for d in c c c; do cd $d; grep -rn word .; cd ..; done',
]
/** A loop that is let through, with a part of the line changed: `STEP` is the step in, `READ` the read. */
const loop = (names: string, step: string, back = 'cd ..'): string => `for d in ${names}; do ${step}; grep -rn word .; ${back}; done`
/** Commands that leave each `cd` as it is written. */
const KEEPS = [
  'continue', 'exit', 'break', 'true', ':', '[', 'test', 'echo $(pwd)', 'sleep', 'ls', 'cat', 'head', 'tail', 'wc', 'grep', 'rg', 'sort', 'uniq', 'cut', 'tr', 'jq', 'diff', 'du', 'stat', 'file', 'mkdir', 'touch', 'make', 'tsc', 'pytest', 'x=y', 'if [ -d c ]; then ls; else pwd; fi', '{ ls; }',
  ...['status', 'log', 'diff', 'show', 'fetch', 'grep', 'rev-parse', 'ls-files', 'add', 'commit', 'blame'].map((what) => `git ${what}`),
  ...['test', 'run', 'ci', 'install', 'build', 'ls'].flatMap((what) => ['npm', 'pnpm', 'yarn'].map((tool) => `${tool} ${what}`)), ...['test', 'check', 'build', 'clippy', 'fmt'].map((what) => `cargo ${what}`),
]
/** Commands that can keep a `cd` from going where it is told. */
const CHANGES = [
  'alias', 'unalias', 'enable', 'disable', 'functions', 'hash', 'set', 'setopt', 'unsetopt', 'shopt', 'emulate', 'typeset', 'declare', 'local', 'integer', 'float', 'export', 'readonly', 'eval', 'trap', 'zmodload', 'rm', 'rmdir', 'mv', 'unlink', 'ln', 'chmod', 'chown',
  'chflags', 'install -m 000 -d', 'rsync', 'find', 'git', 'npm', 'npx', 'cargo', 'let', 'read', 'trash', 'python3', 'perl', 'node', 'tar', 'printf',
]
/** Variables that a shell gives a value of its own, or takes for how a word is cut. */
const OF_A_SHELL = ['RANDOM', 'SECONDS', 'LINENO', '_', 'SHLVL', 'COLUMNS', 'IFS', 'argv', 'path', 'status', 'signals', 'pipestatus', 'cdpath', 'fpath', 'histchars', 'mailpath', 'manpath', 'module_path', 'fignore', 'prompt', 'psvar', 'watch', 'zsh_eval_context']
/** A loop that stands only in a text or a comment. */
const TEXT = 'for d in c; do cd $d; ls; cd ..; done'
const MAY_GO_UP = [
  ...OF_A_SHELL.map((name) => `for ${name} in c c c c c c; do cd $${name}; grep -rn word .; cd ..; done`),
  ...['cd $d && sleep 0 &', 'cd $d || sleep 0 &', 'cd $d && sleep 0 | cat &', 'cd $d && { ls; } &', 'cd $d && ls 2>&1 &', 'cd $d && ls &\n', 'cd $d && ls &|', 'cd $d && ls&', 'cd $d && echo \\>&', 'cd $d && echo x\\<&', 'cd $d && echo \\&&'].map((step) => `for d in c web c web c web; do ${step} grep -rn word .; cd ..; done`),
  ...['x[IFS=1]=1', 'test -v "x[IFS=1]"', 'PS4=x', 'for IFS in e; do :; done'].map((front) => `${front}; ${loop('c c', 'cd $d')}`),
  ...['cd', 'c\\d', 'c""d', "'cd'"].flatMap((word) => [`echo '${TEXT}'; for i in 1 2 3; do ${word} ..; grep -rn word .; ${word} .; done`, `# ${TEXT}\nfor i in 1 2 3; do ${word} ..; grep -rn word .; ${word} .; done`, `cat <<E\n${TEXT}\nE\nfor i in 1 2 3; do ${word} ..; grep -rn word .; ${word} .; done`]),
  ...['for i in 1 2 3;', 'foreach i (1 2 3);', 'while ls;', 'until test -f x;', 'select i in 1 2 3;', 'repeat 3;'].map((start) => `for d in c; do cd $d; ${start} do grep -rn word .; cd ..; done; done`),
  'for d in c; do cd $d; for i in 1 2 3; do grep -rn word .; cd ..; done; done', 'for d in c; do cd $d; while [ -d . ]; do grep -rn word .; cd ..; done; done', 'for d in c c; do cd $d; while [ -d . ]; grep -rn word .; cd ..; done', 'for d in c c; do cd $d; if ls; then until ls; do ls; done; fi; grep -rn word .; cd ..; done',
  ...CHANGES.map((name) => `${name} x y; ${loop('c d.e', 'cd $d')}`),
  ...['gone c', 'c/../.. c', '.. c', '. .', 'shut c', 'link c', '*/', '$LIST', '-P c'].map((names) => loop(names, 'cd $d')),
  ...['false && cd $d', 'cd $d | :', 'cd $E', 'cd $d; cd $d', 'cd $d/..', ':'].map((step) => loop('c c', step)),
  ...['cd ..; cd ..', 'cd ../..', 'cd .. | :', 'cd ..; :'].map((back) => loop('c c', 'cd $d', back)),
  ...['git clean -fd', 'IFS=c', 'HOME=c', 'CDPATH=c', 'cdpath=(c)', 'x=y; $x :', 'echo ${d:=x}', 'echo $((d=1))', 'cd gone', 'false && cd web', 'cd web; :'].map((front) => `${front}; ${loop('c d.e', 'cd $d')}`),
  `${loop('c c', 'cd $d')}; while x; do cd ..; done`,
  "echo 'for d in c; do cd $d; x; cd ..; done'; while x; do cd .; grep -rn word .; cd ../.; done",
  "echo 'for d in c; do cd $d; ls; cd ..; done'; for d in c c; do cd .; grep -rn word .; cd ../.; done",
  `cd() { :; }; ${loop('c c', 'cd $d')}`,
  `f() { :; }; ${loop('c c', 'cd $d')}`,
  `for d in c c; do cd $d; ${loop('c c', 'cd $d')}; cd ..; done`,
  `echo 'for d in c; do cd $d; cd ..; done'; for d in c c; do grep -rn word .; cd ..; done`,
]

describe('a loop that goes into folders and back', () => {
  it('is let through where the folders are written in the line and are there, and leaves the shell where it started', () => {
    for (const line of COMES_BACK) {
      assert.equal(refuses(line), false, line)
      for (const shell of SHELLS) assert.equal(endsIn(shell, line), /^cd \S*web/.test(line) ? join(WORK, 'web') : WORK, `${shell[0]}: ${line}`)
    }
  })

  it('is let through beside a command that leaves each step as it is written', () => {
    for (const name of KEEPS) assert.equal(refuses(`${name}; ${loop('c d.e', 'cd $d')}`), false, name)
  })

  it('takes no longer to look for than a hook has, in a line of any length', () => {
    for (const line of ['for d in '.repeat(20_000), `for d in a${' '.repeat(190_000)}`, `for d in c${'\n'.repeat(190_000)}`, `cd c${' '.repeat(190_000)}`, '; cd ..'.repeat(25_000), `; cd ..${' '.repeat(190_000)}`]) {
      const from = performance.now()
      comesBack(line, [], WORK)
      assert.ok(performance.now() - from < 1000, line.slice(0, 20))
    }
  })

  it('is refused where a step in may not take place, so that each step back may go up a folder', () => {
    for (const line of MAY_GO_UP) assert.equal(refuses(line), true, line)
    assert.equal(typeof refuses(loop('c c', 'cd $d'), null), 'boolean', 'a call that says no folder')
  })
})
