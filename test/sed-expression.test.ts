import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { allCommands, effective } from '../src/hooks/command-reach.ts'
import { canRedefine, expressionAt } from '../src/hooks/sed-expression.ts'
import { isPlainScript } from '../src/hooks/sed-script.ts'
import { selfGuardReason } from '../src/hooks/self-guard.ts'
import { paths } from '../src/store.ts'

const STORE = paths(mkdtempSync(join(tmpdir(), 'scrum-sed-expression-')))
const CONFIG = join(STORE.dir, 'config.json')
const WORK = '/work/app'
/** A relative way from the root to the configuration, for a path that is also the text of a `sed` command. */
const BEHIND_ADDRESS = `/q/a/../../..${CONFIG}`

const reasonOf = (command: string, refusesUnknownTargets: boolean, cwd = WORK): string | null =>
  selfGuardReason({ tool_name: 'Bash', cwd, tool_input: { command } }, STORE, { isStoreGuarded: true, isRuntimeGuarded: true, keys: null, refusesUnknownTargets })

const passes = (commands: readonly string[]): void => {
  for (const refuses of [true, false])
    for (const command of commands) assert.equal(reasonOf(command, refuses), null, `${refuses} ${command}`)
}
const refused = (commands: readonly string[]): void => {
  for (const refuses of [true, false])
    for (const command of commands) assert.notEqual(reasonOf(command, refuses), null, `${refuses} ${command}`)
}

describe('the expression of a sed that edits in place is not read as a pattern of file names', () => {
  it('passes a quoted expression whose brackets would stand for any name', () => {
    passes([
      "sed -i 's/\\[x/y/' notes.md",
      "sed -i '/names\\[/,/\\]/d' data.json",
      "sed -i 's#\"list\": \\[\"a\"\\]#\"list\": []#; s#old#new#' data.json",
      "sed -i \"s#const NAMES = \\['x'#const NAMES = ['y', 'x'#\" src/names.ts",
      "sed -i 's#see \\[here\\]#see [there](a/b.md)#' notes.md",
      "sed -i '1a - [a link](file.md) (of two / three)' notes.md",
      "sed -i '/^\\[x$/d' notes.md",
      "sed -i '' 's/\\[x/y/' notes.md",
      "sed -i.bak 's/\\[x/y/' notes.md",
      "sed -ni 's/\\[x/y/p' notes.md",
      "sed -E -i 's/\\[x/y/' notes.md",
      "cd /work/app && sed -i 's/\\[x/y/' notes.md && git add notes.md",
      "env LANG=C sed -i 's/\\[x/y/' notes.md",
    ])
  })

  it('still judges the files behind the expression, written out or by a pattern', () => {
    refused([
      `sed -i 's/a/b/' ${CONFIG}`,
      `sed -i 's/\\[x/y/' notes.md ${CONFIG}`,
      `sed -i 's/a/b/' ${join(STORE.dir, 'conf*')}`,
      `sed -i 's/a/b/' '${join(STORE.dir, 'conf*')}'`,
      `sed -i '' 's/a/b/' ${CONFIG}`,
      `sed -i 's/\\[x/y/' '${join(STORE.dir, 'conf*')}'`,
      `sed -i 's/\\[x/y/' notes.md ${join(STORE.dir, 'conf*')}`,
    ])
  })

  it('still judges the expression as the path it is written as, where one sed would take it for a file', () => {
    refused([
      `sed -i '' '${BEHIND_ADDRESS}' notes.md`,
      `sed -i '' '${CONFIG}' notes.md`,
      "sed -i '1a see talk/inbox' notes.md",
      "sed -i '1a see [talk/inbox]' notes.md",
      `sed -i '' '/q*/a/../../..${CONFIG}' notes.md`,
    ])
  })

  it('judges an expression with a command or a flag that writes, reads a file or runs as any word', () => {
    refused([
      `sed -i 's/a/b/w ${CONFIG}' notes.md`,
      `sed -i 'w ${CONFIG}' notes.md`,
      "sed -i 's/\\[x/y/w out' notes.md",
      "sed -i 's/\\[x/y/e' notes.md",
      "sed -i 'W o[ut' notes.md",
      "sed -i 'r in[' notes.md",
      "sed -i 'e run [' notes.md",
    ])
  })

  it('judges the word as any other where which word is the expression cannot be told', () => {
    refused([
      "sed -i -e 's/\\[x/y/' notes.md",
      "sed -i --expression 's/\\[x/y/' notes.md",
      "sed -i 's/\\[x/y/' notes.md -e d",
      "sed -i -f 's/\\[x/y/' notes.md",
      "sed -i 's/\\[x/y/' notes.md -f script.sed",
      "sed -ie 's/\\[x/y/' notes.md",
      "sed -i -- 's/\\[x/y/' notes.md",
      "sed -i -s 's/\\[x/y/' notes.md",
    ])
  })

  it('judges an expression that is not quoted, or that a value is put into, as any word', () => {
    refused([
      'sed -i s/\\[x/y/ notes.md',
      "sed -i 's/\\['x/y/ notes.md",
      'sed -i "s/\\[$A/y/" notes.md',
      'sed -i "s/\\[x/$(date)/" notes.md',
      'sed -i "s/\\[x/`date`/" notes.md',
      "echo '*[' && sed -i *[ notes.md",
      // The same text stands between quotes elsewhere in the line, and the expression itself does not.
      "echo 's/[a]/[/' && sed -i s/[a]/[/ notes.md",
      "echo 's/\\[x/$A/' && sed -i \"s/\\[x/$A/\" notes.md",
    ])
  })

  it('judges an expression that the two readings of a bracket part at, or a very long one, as any word', () => {
    refused([
      "sed -i 's/[^/]\\[//' notes.md",
      `sed -i 's/\\[x/${'y'.repeat(5_000)}/' notes.md`,
    ])
  })

  it('reads the word as a pattern where the folder it is written in is in or above what is guarded', () => {
    // Each word is a `sed` command and, expanded from the folder beside it, a guarded file.
    for (const [word, folder] of [['c*', STORE.dir], ['s*/c*g*', dirname(STORE.dir)]] as const) {
      assert.notEqual(reasonOf(`sed -i '${word}' notes.md`, false, folder), null, folder)
      assert.notEqual(reasonOf(`cd ${folder} && sed -i '${word}' notes.md`, false), null, folder)
      assert.equal(reasonOf(`sed -i '${word}' notes.md`, false), null, word)
    }
    const link = join(mkdtempSync(join(tmpdir(), 'scrum-sed-link-')), 'state')
    symlinkSync(STORE.dir, link)
    assert.notEqual(reasonOf("sed -i 'c*' notes.md", false, link), null, link)
  })

  it('refuses the word where it is kept in a list, made by braces or joined for a shell', () => {
    const braces = "echo 'c*'; {sed,-i,c*,notes.md}"
    const lines = [
      "a=(sed -i 'c*' notes.md); ${a[@]}",
      "a=(sed -i 'c*' notes.md); ${a[*]}",
      "declare -a a=(sed -i 'c*' notes.md); ${a[@]}",
      "f() { local -a a=(sed -i 'c*' notes.md); ${a[@]}; }; f",
      braces,
      "{sed,-i,c*,notes.md} # 'c*'",
      `echo "c*"; env {sed,-i,c*,notes.md}`,
      "echo 'c*'; {sed,-i.bak,c*,notes.md}",
      `sh -c "${braces}"`,
      "env-cmd sed -i 'c*' notes.md",
      "env-cmd -f .env sed -i 'c*' notes.md",
      `eval sed -i "''" 'c*' notes.md`,
      `watch sed -i "''" 'c*' notes.md`,
    ]
    for (const line of lines) assert.notEqual(reasonOf(line, false, STORE.dir), null, line)
  })
})

/** The words of the line that are taken for an expression, over all the commands that are read in it. */
const taken = (line: string): readonly string[] => {
  const commands = allCommands(line)
  const isRedefining = canRedefine(commands)
  return commands.flatMap((command) => {
    const words = effective(command.words)
    const at = expressionAt(command, words, line, isRedefining)
    return at === null ? [] : [words[at] as string]
  })
}

describe('the word that is read as no pattern', () => {
  it('is one that the line has in quotes, in a command that runs as it is written', () => {
    const lines = [
      "sed -i 's/[a]/b/' f",
      "cd /work/app && sed -i 's/[a]/b/' f",
      "env A=1 sed -i 's/[a]/b/' f",
      "nohup sed -i 's/[a]/b/' f",
      "nice -n 5 sed -i 's/[a]/b/' f",
      "timeout 5 sed -i 's/[a]/b/' f",
      "time sed -i 's/[a]/b/' f",
      "command sed -i 's/[a]/b/' f",
      // The signs of a definition in an expression, in code and in a value define nothing.
      "N=$(cat n); sed -i 's/[a]/b/' f",
      "grep -n 'x()' src; sed -i 's/[a]/b/' f",
      "grep -rn path . && sed -i 's/[a]/b/' f",
      "export A=1; ls ./functions; sed -i 's/[a]/b/' f",
    ]
    for (const line of lines) assert.deepEqual(taken(line), ['s/[a]/b/'], line)
  })

  it('is none where the quotes are elsewhere in the line, or the command is read out of another', () => {
    const lines = [
      "echo 's/[a]/b/'; sed -i s/[a]/b/ f",
      "sed -i s/[a]/b/ f # 's/[a]/b/'",
      "sed -i s/\[a]/b/ f; echo 's/[a]/b/'",
      "sed -i 's/[a]'/b/ f",
      "sed -i s/'[a]/b/' f",
      "sed -i 's/[a]/b/'g f",
      "sed -i 1'a[x' f",
      'sed -i 1"a[x" f',
      'sed -i "s/[a]/$X/" f',
      'sed -i "s/[a]/${X}/" f',
      'sed -i "s/[a]/$(x)/" f',
      'sed -i "s/[a]/`x`/" f',
      'sed -i "s/[a]/$@/" f',
      "a=(sed -i 's/[a]/b/' f); ${a[@]}",
      "echo 's/[a]/b/'; {sed,-i,s/[a]/b/,f}",
      "env-cmd sed -i 's/[a]/b/' f",
      "sudo sed -i 's/[a]/b/' f",
      "xargs sed -i 's/[a]/b/'",
      "env -S 'sed -i' 's/[a]/b/' f",
      "env -iS x sed -i 's/[a]/b/' f",
      "noglob sed -i 's/[a]/b/' f",
      "mytool sed -i 's/[a]/b/' f",
      "find . -exec sed -i 's/[a]/b/' {} +",
      `sh -c "sed -i 's/[a]/b/' f"`,
      `eval "sed -i 's/[a]/b/' f"`,
    ]
    for (const line of lines) assert.deepEqual(taken(line), [], line)
  })

  it('is none in a line that can give a name another meaning, or for a program that is not named sed alone', () => {
    const lines = [
      "function sed { true; }; sed -i 's/[a]/b/' f",
      "function env { true; }; env sed -i 's/[a]/b/' f",
      "sed() { true; }; sed -i 's/[a]/b/' f",
      "sed () { true; }; sed -i 's/[a]/b/' f",
      "eval 'function sed { true; }'; sed -i 's/[a]/b/' f",
      "if true; then function sed { true; }; fi; sed -i 's/[a]/b/' f",
      "x=alias; $x sed=true; sed -i 's/[a]/b/' f",
      "builtin alias sed=true; sed -i 's/[a]/b/' f",
      "hash sed=x; sed -i 's/[a]/b/' f",
      "source ./x; sed -i 's/[a]/b/' f",
      ". ./x; sed -i 's/[a]/b/' f",
      "functions[sed]=true; sed -i 's/[a]/b/' f",
      "path=(bin); sed -i 's/[a]/b/' f",
      "path+=(bin); sed -i 's/[a]/b/' f",
      "read PATH < x; sed -i 's/[a]/b/' f",
      "printf -v PATH x; sed -i 's/[a]/b/' f",
      "export $N=bin; sed -i 's/[a]/b/' f",
      "() { true; }; sed -i 's/[a]/b/' f",
      "alias sed=true; sed -i 's/[a]/b/' f",
      "PATH=bin sed -i 's/[a]/b/' f",
      "export PATH=bin; sed -i 's/[a]/b/' f",
      "env PATH=bin sed -i 's/[a]/b/' f",
      "./sed -i 's/[a]/b/' f",
      "/usr/bin/sed -i 's/[a]/b/' f",
      "gsed -i 's/[a]/b/' f",
      "./env sed -i 's/[a]/b/' f",
      "/usr/bin/nice sed -i 's/[a]/b/' f",
    ]
    for (const line of lines) assert.deepEqual(taken(line), [], line)
  })

  it('takes a label only where its name is plain and the command ends behind it', () => {
    for (const script of [':a;s/x/y/;ta', 'b', '/x/ b end\np', ':a\nN\n$!ba\ns/\\n/ /g', '{s/x/y/;b;}']) assert.equal(isPlainScript(script), true, script)
    for (const script of ['b a.b', ':a-b', 'b x y']) assert.equal(isPlainScript(script), false, script)
    assert.equal(isPlainScript(':a;$!{N;ba}'), true)
  })
})
