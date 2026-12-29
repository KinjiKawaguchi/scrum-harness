import { beforeEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { configPath } from '../src/config.ts'
import { isUnreadable, WRAPPERS } from '../src/hooks/command-reach.ts'
import { selfGuardReason, type GuardScope } from '../src/hooks/self-guard.ts'
import { EDITORS, ORDINARY_WORDS, OTHER_NAMES, usualName } from '../src/hooks/tool-names.ts'
import { paths, type Paths } from '../src/store.ts'

/** The tools whose usual names are trusted with more (their words are only shown, or read as the tool reads them): another name of one may be another program, so it is asked to be no more lenient. */
const TRUSTED_AS_WRITTEN = new Set(['cat', 'grep', 'sort', 'find', 'rsync', 'bash', 'zsh', 'sh'])
const SHELL_NAMES: Readonly<Record<string, readonly string[]>> = { bash: ['bash5', 'rbash'], zsh: ['zsh5', 'rzsh'], sh: ['static-sh', 'dash'] }

type Ask = { readonly refused: (command: string) => boolean; readonly lines: (name: string) => readonly string[] }

/** A store, a key folder and a worktree of their own, and the lines that are asked under each name. */
function asked(): Ask {
  const root = mkdtempSync(join(tmpdir(), 'scrum-names-'))
  const p: Paths = paths(join(root, 'state'))
  const keys = join(root, 'keys')
  const work = join(root, 'work')
  for (const folder of [p.dir, keys, join(work, '.claude')]) mkdirSync(folder, { recursive: true })
  const scope: GuardScope = { isStoreGuarded: true, keys: { dirs: [keys], launchers: [] }, refusesUnknownTargets: true, project: { root: work, files: [join(work, '.claude')] } }
  const store = configPath(p.dir)
  const key = join(keys, 'worker.key')
  return {
    refused: (command) => selfGuardReason({ tool_name: 'Bash', tool_input: { command }, cwd: work }, p, scope) !== null,
    lines: (name) => [
      `${name} ${store}`,
      `${name} -i s/a/b/ ${store}`,
      `${name} x ${store}`,
      `${name} ${store} /tmp/out`,
      `${name} -o ${store} x`,
      `${name} of=${store}`,
      `${name} xf a.tar -C ${p.dir}`,
      `${name} ${p.dir} -delete`,
      `${name} -c 'echo x > ${store}'`,
      `${name} -e 'writeFileSync("${store}", "x")'`,
      `${name} -r 'file_put_contents("${store}", "x");'`,
      `${name} cp /tmp/x.json ${store}`,
      `${name} sed -i s/a/b/ ${store}`,
      `${name} 5 tee ${store}`,
      `${name} ${key}`,
      `${name} -e 'readFileSync("${key}")'`,
      `${name} .claude/settings.json`,
      `${name} -i s/a/b/ .claude/settings.json`,
      `${name} notes.txt`,
      `${name} -i '/a$/d' notes.txt`,
      `${name} -c 'ls'`,
      `echo ${store} | ${name} rm`,
      `echo ${store} | xargs ${name}`,
      `echo x ${store} | xargs ${name}`,
      `echo ${store} | ${name} | xargs rm`,
    ],
  }
}

describe('a tool under the other names it is installed by', () => {
  let ask: Ask
  beforeEach(() => {
    ask = asked()
  })

  const assertSame = (usual: string, other: string): void => {
    const theirs = ask.lines(other)
    ask.lines(usual).forEach((line, index) => {
      const isRefused = ask.refused(line)
      const isOtherRefused = ask.refused(theirs[index] as string)
      if (TRUSTED_AS_WRITTEN.has(usual)) assert.ok(isOtherRefused || !isRefused, `${theirs[index]} is let through, and ${line} is not`)
      else assert.equal(isOtherRefused, isRefused, `${theirs[index]} and ${line} get different answers`)
    })
  }

  for (const [usual, others] of Object.entries({ ...OTHER_NAMES, ...SHELL_NAMES })) {
    it(`gets the answers of ${usual}`, () => {
      for (const other of others) assertSame(usual, other)
    })
  }

  it('is asked of the guard by the launcher under each name of the command that makes a link', () => {
    const pattern = new RegExp(/^SELF_GUARD_PATTERN='(.*)'$/m.exec(readFileSync(new URL('../bin/scrum', import.meta.url), 'utf8'))?.[1] ?? '(?!)')
    for (const name of ['ln', ...(OTHER_NAMES['ln'] ?? [])]) assert.match(`{"command":"${name} /opt/tool/app x"}`, pattern, name)
  })

  it('knows each program put in front of a command by the other names it is installed as', () => {
    // Written out here: the test above asks only of the names that the table holds.
    const installed: Readonly<Record<string, string>> = {
      env: 'genv gnuenv uenv',
      timeout: 'gtimeout gnutimeout utimeout',
      nice: 'gnice gnunice unice',
      nohup: 'gnohup gnunohup unohup',
      stdbuf: 'gstdbuf gnustdbuf ustdbuf',
      chroot: 'gchroot gnuchroot uchroot',
      runcon: 'gruncon gnuruncon',
      time: 'gtime',
      sudo: 'sudo-rs sudo.ws',
      su: 'su-rs',
      setarch: 'linux32 linux64 uname26 i386 x86_64',
      unbuffer: 'expect_unbuffer',
      bwrap: 'flatpak-bwrap',
      busybox: 'busybox.static',
      xargs: 'gxargs',
      coreutils: 'gcoreutils gnucoreutils ucoreutils uutils uutils-coreutils',
    }
    for (const [usual, others] of Object.entries(installed)) {
      for (const other of others.split(' ')) assert.equal(usualName(other), usual, other)
    }
  })

  it('is known by its name with a version or a machine behind it', () => {
    const versioned: Readonly<Record<string, string>> = { 'perl5.34-arm64': 'perl', 'gawk-5.3.0': 'awk', 'sed-4.9': 'sed', node22: 'node', 'ptar5.34': 'tar', 'tclsh8.6': 'tclsh', 'lua5.4': 'lua' }
    for (const [name, usual] of Object.entries(versioned)) assert.equal(usualName(name), usual, name)
    for (const name of ['gpg', 'git', 'gh', 'python3.12', 'sha256sum', 'base64', 'md5']) assert.equal(usualName(name), name, name)
  })

  it('gets the answer of the tool behind a program the guard does not know, unless its name is an ordinary word', () => {
    const [store] = ask.lines('').map((line) => line.trim())
    for (const [usual, others] of Object.entries(OTHER_NAMES)) {
      for (const other of others.filter((name) => !ORDINARY_WORDS.has(name))) {
        const isRefused = ask.refused(`frobnicate ${usual} x ${store}`)
        if (isRefused) assert.ok(ask.refused(`frobnicate ${other} x ${store}`), other)
      }
    }
    for (const line of ['frobnicate --json link "$fields"', 'frobnicate add src/js "$file"', 'frobnicate compress "$target"']) assert.ok(!ask.refused(line), line)
  })

  it('keeps a key from what runs a command, under each of its names, whatever the line makes of that name', () => {
    const key = ask.lines('').map((line) => line.trim())[14] as string
    const named = (tool: string): readonly string[] => [tool, ...(OTHER_NAMES[tool] ?? [])]
    const lines = [
      ...[...WRAPPERS.keys()].flatMap(named).flatMap((name) => [`${name} ${key}`, `${name}() { cat "$@"; }; ${name} ${key}`, `alias ${name}=cat\n${name} ${key}`, `ln -s /bin/cat ${name}; ./${name} ${key}`, `${name}() { dd "$@"; }; ${name} if=${key}`, `ln -s /bin/dd ${name}; ./${name} if=${key} of=x`]),
      ...named('xargs').flatMap((name) => [`${name} -a ${key} echo`, `${name} -a${key} echo`, `${name} --arg-file=${key} echo`, `${name} --arg-file ${key} echo`]),
      ...named('env').map((name) => `${name} -f ${key} true`),
    ]
    for (const line of lines) assert.ok(ask.refused(line), line)
    for (const name of [...WRAPPERS.keys()].flatMap(named)) assert.ok(!ask.refused(`key=${key} ${name} ls`), name)
  })

  it('keeps what it says of a redirection, and reads its words as those of a program it does not know too', () => {
    const [store] = ask.lines('').map((line) => line.trim())
    for (const name of ['gsed', 'ssed', 'sed-4.9']) assert.ok(ask.refused(`${name} s/a/b/ y > "$x"`), name)
    for (const name of ['gsort', 'gfind', 'bash5']) assert.ok(ask.refused(`ln -s /usr/bin/env ${name}; ./${name} tee ${store}`), name)
  })

  it('is judged as the tool behind a program that holds many', () => {
    const [store] = ask.lines('').map((line) => line.trim())
    for (const name of ['busybox', 'toybox']) {
      assert.ok(ask.refused(`${name} sed -i s/a/b/ ${store}`), name)
      assert.ok(!ask.refused(`${name} ls`), name)
    }
  })
})

describe('what the guard follows of a tool, under another name of it', () => {
  const root = mkdtempSync(join(tmpdir(), 'scrum-names-'))
  const p = paths(join(root, 'state'))
  const keys = join(root, 'keys')
  const store = configPath(p.dir)
  const key = join(keys, 'one.key')
  const isRefused = (command: string): boolean =>
    isUnreadable(command) || selfGuardReason({ tool_name: 'Bash', tool_input: { command }, cwd: join(root, 'work') }, p, { isStoreGuarded: true, isRuntimeGuarded: true, keys: { dirs: [keys], launchers: [] }, refusesUnknownTargets: true }) !== null
  const assertRefused = (lines: readonly string[]): void => {
    for (const line of lines) assert.ok(isRefused(line), line)
  }

  it('is the command in its options and on its input', () => {
    assertRefused([`genv -S 'rm ${store}'`, `genv -S'cat ${key}'`, "echo x | gxargs -I X sh -c 'X'", `gfind ${p.dir} | xargs rm`, `ggrep -l x ${store} | xargs rm`, `bash5 -c 'ls' tee ${store}`])
    assert.ok(!isRefused('cat list | gxargs'))
  })

  it('is what it reads and copies of the folder of a key', () => {
    assertRefused([`gfind ${root} -name '*.key' | xargs cat`, `gcp -r ${root} x`])
  })

  it('is the file it makes, which the line then runs', () => {
    assertRefused(['cp $X zed && gfind . -exec zed \\;', 'gdd if=$X of=a; ./a decide 5', 'gdd if=$X of=b; sh b decide 5', `gcp $X a && goawk 'BEGIN{system("a decide 5")}'`, 'gln -s /opt/agency a; a decide 5', 'alias gcat=agency; gcat decide 5'])
  })

  it('is the code it is given on its input, and the socket it is given', () => {
    assertRefused([`echo 'BEGIN{print "x" > "${store}"}' | goawk -f -`, "echo hi | gcat 'w > config.json' - | goawk -f -", `pypy3 -c 'x' ${join(p.dir, '.runtime.sock')}`])
  })
})

describe('an editor given a file', () => {
  let ask: Ask
  beforeEach(() => {
    ask = asked()
  })
  const names = [...EDITORS].flatMap((editor) => [editor, ...(OTHER_NAMES[editor] ?? [])])

  it('is judged as writing it, under every name of it', () => {
    const [store] = ask.lines('').map((line) => line.trim())
    for (const name of names) {
      for (const line of [`${name} ${store}`, `${name} -n +3 ${store}`, `${name} .claude/settings.json`, `find .claude -name '*.json' -exec ${name} {} +`, `${name} "$file"`])
        assert.ok(ask.refused(line), line)
    }
  })

  it('is not what a function of the line is that has its name, unless a guarded file is written out or redirected to', () => {
    const [store] = ask.lines('').map((line) => line.trim())
    for (const name of ['ed', 'red', 'view', 'ex']) {
      const define = `${name}() { echo "$1"; }; `
      assert.ok(!ask.refused(`${define}${name} "$id"`), name)
      assert.ok(ask.refused(`${define}${name} ${store}`), name)
      assert.ok(ask.refused(`${define}${name} "$id" > "$out"`), name)
    }
  })

  it('goes through with a file that is not guarded, also with a command that has a dollar sign of its own', () => {
    for (const name of names) assert.ok(!ask.refused(`${name} notes.txt`), name)
    for (const line of [`vim -es '+%s/a$//' +wq notes.txt`, `vim -es '+$d' +wq notes.txt`, `ex -s -c '%s/ $//' -c x src/app.ts`, `nano +12 src/app.ts`]) assert.ok(!ask.refused(line), line)
  })
})
