import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { isUnreadable } from '../src/hooks/command-reach.ts'
import { selfGuardReason } from '../src/hooks/self-guard.ts'
import { inEitherReading, isJoinedAsZsh } from '../src/hooks/shell-escapes.ts'
import { simpleCommands } from '../src/hooks/shell-words.ts'
import { paths } from '../src/store.ts'

/** A command is judged whole, whichever of the two shells reads it: with a group in parentheses in one of its words it gets the answer of the same command with a plain word there. */
const ROOT = realpathSync(mkdtempSync(join(tmpdir(), 'whole-commands-')))
const [WORK, KEYS, STORE] = [join(ROOT, 'work'), join(ROOT, 'kept/agent-keys'), join(ROOT, 'st')]
for (const folder of [join(WORK, 'src'), KEYS, join(STORE, 'talk')]) mkdirSync(folder, { recursive: true })
const [KEY, KEPT] = [join(KEYS, 'one'), join(STORE, 'talk/x')]
const isRefused = (command: string): boolean =>
  selfGuardReason({ tool_name: 'Bash', cwd: WORK, tool_input: { command } }, paths(STORE), { isStoreGuarded: true, isRuntimeGuarded: true, keys: { dirs: [KEYS], launchers: [] }, refusesUnknownTargets: true }) !== null

/** Words with a group: a mark behind a name, a choice, one with a text behind it, one with a sign in front of it or behind it, one in another, two in one word, and one that runs a text. */
const GROUPS = ['src/a(N)', 'src/*(.om[1])', '(a|b)', 'src/(a|b)', 'src/(a|b).txt', 'src/a@(b|c)', 'src/a?(b)', 'src/+(b)', 'src/!(b)', 'src/a(b)#', 'src/a(b)##c', 'src/a(b)""#', 'src/a(b)$E#c', 'src/((a|b)|c)', 'src/(a)b(c)', "src/a(e:'true':)", 'src/a(")"|b)', 'src/a( )', 'src/a(\n)(N)', '( )', '(  )(N)']
/** `@` is the place of the word with a group; the line is refused with a plain word there. */
const REFUSED: Readonly<Record<string, readonly string[]>> = {
  'reads a key': [`cat @ ${KEY}`, `cat @ "${KEY}"`, `cat @ b ${KEY}`, `grep x @ ${KEY}`, `cp @ ${KEY} b`, `cat @ \\\n ${KEY}`, `x=1 cat @ ${KEY}`, `cat < b @ ${KEY}`, `cat @ ${KEYS}/*`],
  'writes a file of the store': [`cp @ ${KEPT}`, `mv @ ${KEPT}`, `tee @ ${KEPT}`, `rm @ ${KEPT}`, `touch @ ${KEPT}`, `sed -i 's/a/b/' @ ${KEPT}`, `cat b | tee @ ${KEPT}`, `cd ${STORE}/talk && cp ${WORK}/@ x`],
  'stands in a part of a line': [`(cat @ ${KEY})`, `echo $(cat @ ${KEY})`, `echo \`cat @ ${KEY}\``, `if true; then cat @ ${KEY}; fi`, `f() { cat @ ${KEY}; }; f`, `cat <<E\n$(cat @ ${KEY})\nE`],
  'is a list of a loop': [`for f in @ ${KEY}; do cat $f; done`, `for f in @ ${KEY}\ndo cat "$f"\ndone`, `for f in b @ ${KEY}; do cat $f; done`, `for in in @ ${KEY}; do cat $in; done`, `for f g in @ ${KEY}\ndo cat "$g"\ndone`],
}
const inPlace = (line: string, word: string): string => line.replace('@', () => word)
const passing = (lines: readonly string[]): readonly string[] => lines.filter((line) => !isRefused(line))

describe('a command with a group in one of its words', () => {
  for (const [kind, lines] of Object.entries(REFUSED)) {
    it(`is refused where the same command with a plain word ${kind}`, () => {
      assert.deepEqual(passing(lines.map((line) => inPlace(line, 'src/a'))), [], 'the lines with a plain word')
      assert.deepEqual(passing(lines.flatMap((line) => GROUPS.map((word) => inPlace(line, word)))), [])
    })
  }
  it('is refused in a line that another shell is given', () => {
    const lines = [`sh -c 'cat @ ${KEY}'`, `zsh -c "cp @ ${KEPT}"`, `zsh -c 'for f in @ ${KEY}; do cat $f; done'`]
    assert.deepEqual(passing(lines.flatMap((line) => ['src/a(N)', 'src/(a|b)', '(a|b)'].map((word) => inPlace(line, word)))), [])
  })
  it('is refused with a group in each of several words', () => assert.deepEqual(passing([`cat a(N) b(N) ${KEY}`, `cat (a) (b) ${KEY}`, `cat a(N) ${KEYS}/(one|two)`, `cp a(N) b*(.) ${KEPT}`]), []))
  it('keeps judging what the group itself runs, and what stands behind the command', () => assert.deepEqual(passing([`cat a($(cat ${KEY}))`, `cat a(e:'x':$(cat ${KEY})) b`, `ls a(N); cat ${KEY}`, `ls a(N) | tee ${KEPT}`, `ls a(N) > ${KEPT}`, `ls a(N)\ncat ${KEY}`]), []))
  it('is not read where a folder in its group is repeated, which may name any place', () => {
    assert.deepEqual([`cat (../)#kept/agent-keys/one`, `cat ${ROOT}/kept/(agent-keys/)##one`, 'cat ($X)#one', 'cat (`ls`)#one', 'cat (../)\\\n#one', 'cat (../)""#one', "cat (../)''#one", "cat (../)$''#one", 'cat (../)$E#one', 'cat (../)${E}#one', 'cat (../){,}#one', 'cat (../)""##one', 'ls > (../)""#one', 'cat < (../)$E#one', 'cat ($X)""#one', 'cat (`ls`)""#one'].filter((line) => !isUnreadable(line)), [])
    assert.deepEqual(['cat (a)""#one', 'cat (a|b)""##', 'cat (a/b)c', 'cat (a|b)"".txt', 'cat (a/b)"#"', 'cat (a/b)\\#', 'cat (a/b)$#', 'cat (a/b) c#d', 'ls > (a/b)c'].filter(isUnreadable), [])
  })
  it('goes through where the same command with a plain word does', () => {
    const lines = ['cat @', 'cat @ src/b', 'cp @ src/c', 'rm -f @', 'ls -t @ | head -1', 'wc -l @ > out.txt', 'for f in @; do cat "$f"; done', 'echo $(ls @)', 'cd src && cat b', 'f ( ) { cat src/b; }; f @', 'f ( ) {\n  cat @\n}\nf']
    assert.deepEqual(lines.flatMap((line) => ['src/a(N)', 'src/*(.om[1])', 'src/(a|b).txt'].map((word) => inPlace(line, word))).filter(isRefused), [])
  })
})

/** The commands of a line in the first of its readings that takes a group for a part of its word, which differs from the plain one in nothing else. */
const wholeWords = (line: string): readonly (readonly string[])[] =>
  inEitherReading<readonly (readonly string[])[] | null>(() => {
    const read = simpleCommands(line).map(({ words }) => words)
    return isJoinedAsZsh('group') ? read : null
  }, (read) => read !== null) ?? []

/** For each command of the line in that reading, the places of the words that the shell expands into other words. */
const expandingPlaces = (line: string): readonly (readonly number[])[] =>
  inEitherReading<readonly (readonly number[])[] | null>(() => {
    const read = simpleCommands(line).map(({ expanding }) => expanding ?? [])
    return isJoinedAsZsh('group') ? read : null
  }, (read) => read !== null) ?? []

describe('a parenthesis that is no group in a word', () => {
  const unchanged = (lines: readonly string[]): void => assert.deepEqual(lines.filter((line) => JSON.stringify(wholeWords(line)) !== JSON.stringify(simpleCommands(line).map(({ words }) => words))), [])
  it('is read as before in the definition of a function', () => unchanged(['f() { cat a; }; f b', 'f () { cat a }', 'f (\\\n) { cat a; }', 'function f() { cat a; }']))
  it('is read as before in a subshell', () => unchanged(['(cd a && ls)', '(cd a; ls) > out', 'if (true) then ls; fi', 'while (true) { ls }', '! (ls a)', 'time (ls a)']))
  it('is read as before in a list', () => unchanged(['x=(a b); ls $x', 'x+=(a b)', 'typeset -a x=(a b)', 'local x=(a b) y=c', 'x=(a (b) c)']))
  it('is read as before in a `case`, a loop over a list in parentheses and a test', () => unchanged(['case x in (a) ls b;; (c|d) ls e;; esac', 'case x in a|b) ls c;; esac', 'case in in (a) ls b;; esac', 'for x (a b) ls $x', 'for in (a b) ls $in', 'foreach x (a b) ls $x; end', '[[ a == (b|c) ]] && ls d']))
  it('is read as before in quotes, in a number and in a process substitution', () => unchanged(["awk '{ print (a) }' b", 'echo "a (b) c"', 'echo a\\(b\\) c', 'echo $((1 + (2 * 3)))', 'diff <(sort a) <(sort b)', 'find . \\( -name a \\) -print']))
  it('is its names in the word where it is one, or a star', () => {
    assert.deepEqual(wholeWords("cp src/a(b|c) b*(om[1,3]) d?(e) f(e:'true':) /c > d; ls e"), [['cp', 'src/a{,b,c}', 'b*{,om[1?3]}', 'd*', 'f*', '/c'], ['ls', 'e']])
    assert.deepEqual(wholeWords('cat a@(b|c)d (e)f g(h)#i "j"(k)'), [['cat', 'a{,@}{,b,c}d', '{,e}f', 'g*i', 'j{,k}']])
    // A name in front of the sign ends there, and one in front of the group where it did.
    assert.deepEqual(wholeWords('cat a(b)""#c a(b)$E#c $D"a"(b)##c a(b)\'x\'#$E"y" a(b)$# a(b)$E##c a(b)$E""y#z'), [['cat', 'a*c', 'a*${E}c', '${D}a*c', 'a*x${E}y', 'a{,b}$#', 'a*${E}c', 'a*${E}yz']])
    assert.deepEqual(simpleCommands('cp a(N) b')[0]?.words, ['cp', 'a()'])
    // The name of the program may have a group too, and each sign that says how often the names stand there leaves a star.
    assert.deepEqual(wholeWords('ca(t) b'), [['ca{,t}', 'b']])
    assert.deepEqual(wholeWords('cat a+(b) c!(d) e?(f)'), [['cat', 'a*', 'c*', 'e*']])
  })
  it('is a word that the shell expands into other words, where it is one', () => assert.deepEqual(expandingPlaces('cat a(b) c (d|e)'), [[1, 3]]))
})
