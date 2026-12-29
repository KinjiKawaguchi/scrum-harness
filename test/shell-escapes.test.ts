import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { allCommands, isUnreadable } from '../src/hooks/command-reach.ts'
import { selfGuardReason } from '../src/hooks/self-guard.ts'
import { inEitherReading, textsPrinted } from '../src/hooks/shell-escapes.ts'
import { simpleCommands } from '../src/hooks/shell-words.ts'
import { paths } from '../src/store.ts'

/** The folders below are only names: nothing is made or read in them. */
const TOP = '/made-up/up'
const isRefused = (command: string): boolean =>
  isUnreadable(command) || selfGuardReason({ tool_name: 'Bash', cwd: `${TOP}/a/b`, tool_input: { command } }, paths(`${TOP}/scrum`), { isStoreGuarded: true, isRuntimeGuarded: true, keys: { dirs: [`${TOP}/agent-keys`], launchers: [] }, refusesUnknownTargets: true }) !== null

/** The word that each reading of `echo <word>` has, in turn. */
function readings(word: string): readonly string[] {
  const all: string[] = []
  inEitherReading(() => { all.push(simpleCommands(`echo ${word}`)[0]?.words[1] ?? 'none') }, () => false)
  return all
}

/** An escape, with what bash and zsh make of it; one text where both make the same. Both shells were asked. */
const ESCAPES: readonly (readonly [string, string, string?])[] = [
  ['\\a', '\u0007'], ['\\b', '\b'], ['\\e', '\u001b'], ['\\E', '\u001b'], ['\\f', '\f'], ['\\n', '\n'], ['\\r', '\r'], ['\\t', '\t'], ['\\v', '\v'], ['\\\\', '\\'], ["\\'", "'"], ['\\"', '"'], ['\\?', '?'],
  ['\\6', '\u0006'], ['\\61', '1'], ['\\141', 'a'], ['\\1411', 'a1'], ['\\0141', '\f1'], ['\\541', 'a'], ['\\x6', '\u0006'], ['\\x61', 'a'], ['\\x611', 'a1'], ['\\x4F', 'O'],
  ['\\x{61}', 'a', '\u0001{61}'], ['\\x{0061}', 'a', '\u0001{0061}'], ['\\x{61', 'a', '\u0001{61'], ['\\xg', '\\xg', '\u0001g'], ['\\u61', 'a'], ['\\u0061', 'a'], ['\\u00611', 'a1'], ['\\U61', 'a'], ['\\U00000061', 'a'], ['\\U000000611', 'a1'], ['\\ug', '\\ug', '\u0001g'],
  ['\\x+a', '\\x+a', '\n'], ['\\x 6', '\\x 6', '\u0006'], ['\\x  6', '\\x  6', '\u00016'], ['\\x +6', '\\x +6', '\u00016'], ['\\x-1', '\\x-1', '\ufffd'], ['\\x+', '\\x+', '\u0001'], ['\\C-?x', '\\C-?x', '\u007fx'],
  ['\\u3042', '\u3042'], ['\\U0001F600', '\u{1F600}'], ['\\U00110000', '\ufffd'], ['\\udc80', '\ufffd'], ['\\udce3\\udc81\\udc82', '\ufffd\ufffd\ufffd'], ['\\x{11111111111111111161}', 'a', '\u0001{11111111111111111161}'],
  ['\\g', '\\g', 'g'], ['\\-', '\\-', '-'], ['\\8', '\\8', '8'], ['\\$', '\\$', '$'], ['\\\n', '\\\n', '\n'],
  ['\\ca', '\u0001', 'ca'], ['\\cAx', '\u0001x', 'cAx'], ['\\c\\\\x', '\u001cx', 'c\\x'], ['\\C-a', '\\C-a', '\u0001'], ['\\Cax', '\\Cax', '\u0001x'], ['\\C-\\x61x', '\\C-ax', '\u0001x'],
  ['\\M-C\\M-\\101', '\\M-C\\M-A', '\ufffd\ufffd'], ['\\M-c\\M-\\C-A', '\\M-c\\M-\\C-A', '\ufffd'],
  ['\\xe3\\x81\\x82', '\u3042'], ['\\343\\201\\202', '\u3042'], ['\\xe3x', '\ufffdx'],
]

describe('the text that a shell makes of a word', () => {
  for (const [escape, inBash, inZsh] of ESCAPES) {
    it(`is the one that each shell makes of ${JSON.stringify(escape)}`, () => assert.deepEqual([...new Set(readings(`$'a${escape}'`))].slice(0, 2), inZsh === undefined ? [`a${inBash}`] : [`a${inBash}`, `a${inZsh}`]))
  }

  it('has nothing behind a NUL: up to the quote in bash, in the whole word for a program that zsh gives it to', () => {
    assert.deepEqual(readings("a$'b\\0c'd"), ['abd', 'ab\u0001cd', 'ab'])
    assert.deepEqual(readings("a$'b\\x00c'd"), ['abd', 'ab\u0001cd', 'ab'])
    assert.deepEqual(readings("${x:-a$'\\0'b}/c"), ['${x:-ab}/c', '${x:-a\u0001b}/c', '${x:-a}/c'])
  })

  it('is made of the bytes of more than one quote', () => {
    assert.deepEqual(readings("$'\\xe3'$'\\x81\\x82'"), ['\u3042'])
    assert.deepEqual(readings("'\u{1F480}'$'\\x61'"), ['\u{1F480}a'])
  })

  it('has no dollar of `$"…"` in bash and has it in zsh', () => {
    assert.deepEqual(readings('$"a b"c'), ['a bc', '$a bc'])
    assert.deepEqual(readings('${x:-$"a"}'), ['${x:-a}', '${x:-$a}'])
    assert.deepEqual(readings('"${x:-$"a"}"'), ['${x:-a}', '${x:-$a}'])
    assert.deepEqual(readings('"a$"'), ['a$'])
  })

  it('ends at a quote behind a backslash for a shell that knows no such quotes, in a line that is given to one', () => {
    for (const run of ['cat ../../agent-keys/one.key', 'agency decide 5', 'cd ../..; cat agent-keys/one.key']) for (const shell of ['sh', 'dash', 'env sh']) assert.equal(isRefused(`${shell} -c "echo \\$'\\\\'; ${run} #'"`), true, `${shell}: ${run}`)
    assert.deepEqual(readings("$'a\\'b'"), ["a'b"])
    const inside: (string | undefined)[] = []
    inEitherReading(() => { inside.push(allCommands(`sh -c "echo \\$'a\\\\'b"`).at(-1)?.words[1]) }, () => false)
    assert.deepEqual(inside, ["a'b", '$a\\b'])
    assert.equal(isRefused(`sh -c "echo \\$'it\\\\'s'"`), false)
  })

  it('is as it is written where it has no escape', () => {
    for (const word of ["$'a b'", "'a b'", '"a b"', 'a\\ b']) assert.deepEqual(readings(word), ['a b'], word)
    assert.deepEqual(readings("'a\\x61'"), ['a\\x61'])
  })

  it('is read as each shell for each line in a line, and a line with too many readings is refused', () => {
    assert.equal(isRefused("bash -c 'cat ../../'$'$\\'\\\\x{61}gent-keys\\'/one.key'"), true)
    // The one outside is read by zsh, the one inside by bash.
    assert.equal(isRefused("zsh -c $'bash -c \"\\cat ../../\\\\$\\'\\\\\\\\x{61}gent-keys\\'/one.key\"'"), true)
    assert.equal(isUnreadable(`echo "\\d" $'\\0'; bash -c 'echo "\\d" $'"'"'\\0'"'"'; bash -c "echo \\$'"'"'\\0'"'"'"'`), true)
  })
})

/** Ways to write a path below the folder `../../agent-keys`, or the text it is made of. */
const PATHS: readonly string[] = [
  "../../$'\\x61gent-keys/one.key'", "../../$'\\141gent-keys'/one.key", "../../$'\\541gent-keys'/one.key", "../../$'\\u0061gent-keys'/one.key", "../../$'\\U61gent-keys'/one.key", "../../$'\\x{61}gent-keys'/one.key", "../../a$'\\gent-keys'/one.key", "../../$'agent\\-keys'/one.key",
  "$'\\x2e./../agent-keys/one.key'", "$'\\x2e\\x2e'/../agent-keys/one.key", `$'\\x2f${TOP.slice(1)}/agent-keys/one.key'`, "../../$'\\x61gent-keys\\x2fone.key'", "../../$'\\x61''gent-keys/one.key'", "../../$'\\x61'\"gent\"\\-keys/one.key", "../../a$'\\g'$'\\145'nt-keys/one.key",
  "../../agent-keys/one.key$'\\0'zz", "../../agent-keys/one.key$'\\0zz'", "../../agent-keys/one$'\\0zz'.key", "../../{$'\\x61',b}gent-keys/one.key", "../../$'\\x61'*/one.key", "../../[$'\\x61']gent-keys/one.key", "../../$\\\n'\\x61gent-keys'/one.key", "${x:-../../$'\\x61gent-keys'/one.key}",
  '../../$"agent-keys"/one.key', '$"../../agent-keys/one.key"', "../../$'agent'$\"-keys\"/one.key", '../../$\\\n"agent-keys"/one.key', '${x:-../../$"agent-keys"/one.key}', '"${x:-../../$"agent-keys"/one.key}"',
  "../../$(printf '\\x61')gent-keys/one.key", "$(printf '../../\\x61gent-keys/one.key')", "$(printf '../../%b' '\\x61gent-keys/one.key')", "$(printf '../../agent\\0-keys/one.key')", "$(echo -e '../../\\x61gent-keys/one.key')", "$(echo -e '../../\\0141gent-keys/one.key')", "$(echo '../../\\x61gent-keys/one.key')", "$(print '../../a\\gent-keys/one.key')",
  "$(echo '../../\\x61gent-keys/one.key\\czz')", "$(printf '../../agent-keys/one.key\\012')", '../../${(%):-agen%(?.t.x)-keys}/one.key', "../../${(Q)${:-\\'agent-keys\\'}}/one.key", "../../\"${(Q):-'agent-keys'}\"/one.key", '../../${(#):-97}gent-keys/one.key', "../../${(g::):-'\\x61gent-keys'}/one.key",
]

describe('a path with an escape in it', () => {
  it('is judged as the one that a shell opens', () => {
    for (const path of PATHS) for (const line of [`cat ${path}`, `cat < ${path}`, `grep -h x ${path}`, `echo "$(cat ${path})"`, `true && cat ${path}`]) assert.equal(isRefused(line), true, line)
  })

  it('is judged where a variable holds it', () => {
    for (const line of ["x=$'\\x61gent-keys'; cat ../../$x/one.key", "for x in $'\\x61gent-keys'; do cat ../../$x/one.key; done", "printf -v x '../../\\x61gent-keys/one.key'; cat $x", "read x <<< '../../\\a\\gent-keys/one.key'; cat $x"]) assert.equal(isRefused(line), true, line)
  })

  it('is judged where it is the folder that the line goes to, or a program', () => {
    for (const line of ["cd ../../$'\\x61gent-keys' && cat one.key", "$'\\x63d' ../../agent-keys && cat one.key", '$"cd" ../../agent-keys && cat one.key', "$'\\x65val' 'cat ../../agent-keys/one.key'", "$'\\x61gency' decide 5", '$"agency" decide 5', "echo x > ../../$'\\x73crum'/config.json", 'rm -r ../../$"scrum"']) assert.equal(isRefused(line), true, line)
  })

  it('goes through where it is a file of the project, or a text', () => {
    for (const line of [
      "cat $'\\x61.txt'", 'cat $"a.txt"', "printf $'a\\tb\\n' > out.txt", "echo x > $'a\\x62.txt'", "grep -n $'\\t' src/a.ts", "IFS=$'\\n' read -r a < a.txt", "while IFS= read -r -d $'\\0' f; do echo \"$f\"; done < list.txt", "git commit -m $'fix: a\\n\\nIt\\'s \\u2014 b'",
      "printf '%s\\n' a b > out.txt", "echo -e 'a\\tb' > out.txt", 'cat "$(printf \'src/%s.ts\\n\' a)"', "cut -d$'\\t' -f1 a.tsv", "sort -t $'\\t' a.tsv", "sed $'s/a/\\\\\\nb/' a.txt", 'echo ${(f)x} ${(j:,:)y}',
    ]) assert.equal(isRefused(line), false, line)
  })

  it('is judged in time, however many escapes there are', () => {
    const start = performance.now()
    for (const line of [`echo $'${'\\x61'.repeat(40_000)}'`, `echo $'${'\\g'.repeat(80_000)}'`, `echo ${"$'\\g'".repeat(30_000)}`, `echo $'${'\\C-'.repeat(50_000)}'`, `echo $(printf '${'\\x61'.repeat(4_000)}')`]) isRefused(line)
    assert.ok(performance.now() - start < 15_000)
  })
})

describe('what a command prints', () => {
  it('is the text as it is written, and with its escapes taken out', () => {
    assert.deepEqual(textsPrinted('a b'), ['a b'])
    assert.deepEqual([...textsPrinted('\\x61')], ['\\x61', 'a'])
    assert.deepEqual([...textsPrinted('\\0141')], ['\\0141', '\f1', 'a'])
    assert.ok(textsPrinted('\\x61\\g').includes('a\\g'))
    assert.ok(textsPrinted('\\x61\\g').includes('ag'))
    assert.ok(textsPrinted('a\\cb').includes('a'))
    assert.ok(textsPrinted('a\\0b').includes('ab'))
    assert.ok(textsPrinted('a\\0b').includes('a'))
    assert.ok(textsPrinted('\\xe3\\x81\\x82').includes('\u3042'))
  })
})
