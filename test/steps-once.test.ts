import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { selfGuardReason } from '../src/hooks/self-guard.ts'
import { paths } from '../src/store.ts'

const TOP = realpathSync(mkdtempSync(join(tmpdir(), 'steps-once-')))
const WORK = join(TOP, 'work')
for (const folder of ['web', 'a/b', 'b', 'sub']) mkdirSync(join(WORK, folder), { recursive: true })
delete process.env.CDPATH
after(() => rmSync(TOP, { recursive: true, force: true }))

/** Made-up key folders away from every folder of the lines, whose names are names in the lines. */
const away = (name: string): string => join(TOP, 'away', name)
const refuses = (command: string, key: string = away('app'), store: string = join(TOP, 'scrum')): boolean =>
  selfGuardReason({ tool_name: 'Bash', cwd: WORK, tool_input: { command } }, paths(store), { isStoreGuarded: true, keys: { dirs: [key], launchers: [], isPathsOnly: true }, refusesUnknownTargets: true }) !== null

const LOOP = 'for c in one two; do echo "$c"; done'
const ADDS = 'git add web/src/app/a.ts web/e2e/b.spec.ts'
const RUNS = 'python3 scripts/ci/check.py | tail -1'

describe('a `cd` in front of the `for` of a line, which runs once', () => {
  it('does not leave the folder of the line unknown, whatever name the key folder has', () => {
    for (const [first, names] of [[ADDS, ['app', 'web', 'src', 'e2e']], [RUNS, ['scripts', 'ci']]] as const) {
      for (const name of names) {
        for (const line of [`${first}; cd web; ${LOOP}`, `${first}; cd web && ${LOOP}`, `${first}; cd web || exit 1; ${LOOP}`, `${first}; cd ${WORK}; cd web >/dev/null; ${LOOP}`, `cd web; ${LOOP}; ${first}`]) {
          assert.equal(refuses(line, away(name)), false, `${name}: ${line}`)
        }
      }
    }
  })

  it('is read from every folder the shell may be in, since each `cd` may fail', () => {
    for (const steps of ['cd a; cd b;', 'cd a && cd b &&', 'cd a || cd b;']) {
      const line = `git commit -qm x; ${steps} ${LOOP}; cat app/k`
      for (const folder of ['', 'a', 'b', ...(steps.includes('||') ? [] : ['a/b'])]) assert.equal(refuses(line, join(WORK, folder, 'app')), true, `${folder}: ${line}`)
      assert.equal(refuses(line), false, line)
    }
  })

  it('keeps a relative write to the store refused where the step leads there', () => {
    assert.equal(refuses(`cd sub; ${LOOP}; echo hi > state/config.json`, away('app'), join(WORK, 'sub', 'state')), true)
    assert.equal(refuses(`cd sub; cd state; ${LOOP}; echo hi > config.json`, away('app'), join(WORK, 'sub', 'state')), true)
  })
})

describe('a line in which a step may run again, or is not the plain one, is read as before', () => {
  const stays = (lines: readonly string[]): void => {
    for (const line of lines) assert.equal(refuses(line), true, line)
  }

  it('has a `cd` in the loop, in what it loops over, or behind it', () => {
    stays([
      `${ADDS}; for c in one two; do cd web; done`,
      `${ADDS}; for c in $(cd web; ls); do echo "$c"; done`,
      `${ADDS}; ${LOOP}; cd web`,
      `${ADDS}; cd web; ${LOOP}; cd sub`,
    ])
  })

  it('has a loop whose text order is not the order the shell runs, as in the short forms of zsh', () => {
    stays([
      'for x (one two) cd web',
      'cd web; for x (one two) { cd sub }',
      'cd web; for x in one; { cd sub; }',
      'cd web; for x\nin one two\ndo cd sub\ndone',
      'foreach x (one two) cd sub; end',
      `cd web; repeat 3 cd sub; ${LOOP}`,
      `cd web; ${LOOP} < <(cd sub; pwd)`,
      `cd web; bash <<E\ncd sub\nE\n${LOOP}`,
      'cd web; for x in one; do bash -c "cd sub"; done',
    ].map((part) => `${ADDS}; ${part}`))
  })

  it('has another part that runs out of the order of the text', () => {
    stays(['while false; do :; done', 'until true; do :; done', 'f() { :; }', 'eval "$x"', 'source x.sh', 'trap : EXIT'].map((part) => `${ADDS}; cd web; ${part}; ${LOOP}`))
  })

  it('has a `cd` that may not run, or runs apart', () => {
    stays(['(cd web)', 'cd web | cat', 'echo x | cd web', 'cd web & wait', '! cd web', 'if true; then :; cd web; fi', '{ cd web; }', 'builtin cd web', 'command cd web'].map((step) => `${ADDS}; ${step}; ${LOOP}`))
  })

  it('has a step to a folder that is not written out, or a step of another kind', () => {
    stays(['cd', 'cd -', 'cd "$d"', 'cd $(pwd)', 'cd ~alice', 'cd we*', 'cd ..', 'cd -P web', 'pushd web', 'popd', 'chdir web'].map((step) => `${ADDS}; cd web; ${step}; ${LOOP}`))
  })

  it('may change where a `cd` looks, or what a word stands for', () => {
    stays(['CDPATH=/x', 'export CDPATH=/x', 'cdpath=(/x)', 'shopt -s cdable_vars', 'setopt chase_links', 'alias cd=pushd', 'alias pushd=cd', 'cd() { :; }', 'function cd { :; }', 'read name', 'printf -v name x', '$tool web'].map((part) => `${ADDS}; ${part}; cd web; ${LOOP}`))
  })

  it('has a `for` that sets a name with a meaning, or one whose names cannot be told', () => {
    stays(['for NAME in a; do :; done', 'for N\\\nAME in a; do :; done', 'for dirstack in a; do :; done', 'for c NAME in a b; do :; done', 'for c; do :; done', 'for c\nin a; do :; done'].map((loop) => `${ADDS}; cd web; ${loop}`))
  })

  it('names CDPATH in joined words, or sets a variable by an option of a command that prints', () => {
    stays(['echo CDP\\\nATH', 'printf -vname x', 'print -v name x', 'print -rv name x'].map((part) => `${ADDS}; ${part}; cd web; ${LOOP}`))
  })

  it('has a CDPATH from outside the line', () => {
    process.env.CDPATH = TOP
    try {
      stays([`${ADDS}; cd web; ${LOOP}`])
    } finally {
      delete process.env.CDPATH
    }
  })
})
