import assert from 'node:assert/strict'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { describe, it } from 'node:test'
import { simpleCommands } from '../src/hooks/shell-words.ts'
import { foldersWritten, isBalanced, isHomeOrAbove, pathsWritten, withNamesEnded, writtenPart } from '../src/hooks/written-part.ts'

const HOME = homedir()
const GUARDED = join(HOME, 'made-up', 'holder', 'keys')

describe('the part of a word that is written out', () => {
  const emptied = (word: string): readonly string[] => writtenPart(word).paths

  it('is the word without its values', () => {
    const words: readonly (readonly [string, string])[] = [
      ['a$X', 'a'], ['a/$X/b', 'a//b'], ['a${X}b', 'ab'], ['a$()b', 'ab'], ['a${X:-${Y}}b', 'ab'], ['a$X[1]/b', 'a/b'], ['a$X[1][2]/b', 'a/b'], ['a$X[$Y[1]]/b', 'a/b'], ['a$=X/b', 'a/b'], ['a$~~X/b', 'a/b'],
      ['a$1b', 'ab'], ['a$10b', 'ab'], ['a$@b', 'ab'], ['a$$b', 'ab'], ['a$-b', 'ab'], ['a$@[b]c', 'a[b]c'], ['a$\u00e9/b', 'a/b'], ['a$${X}b', 'ab'], ['$X/$Y/a', '//a'],
    ]
    for (const [word, written] of words) assert.deepEqual(emptied(word), [written], word)
  })

  it('has two readings where a colon stands behind a value', () => {
    assert.deepEqual(emptied('a$X:t/b'), ['a:t/b', 'a/b'])
    assert.deepEqual(emptied('a$X:t2:r/b'), ['a:t2:r/b', 'a/b'])
    assert.deepEqual(emptied('a$X:s/c/d/b'), ['a:s/c/d/b', 'ab'])
    assert.deepEqual(emptied('a$X:gs,c,d,b'), ['a:gs,c,d,b', 'ab'])
    assert.deepEqual(emptied('a:t$X'), ['a:t'])
    assert.deepEqual(emptied(':t/b$X'), [':t/b'])
  })

  it('keeps a dollar that stands for itself, and ends at one whose end is not there', () => {
    assert.deepEqual(emptied('a$/b'), ['a$/b'])
    assert.deepEqual(emptied('a$'), ['a$'])
    assert.deepEqual(emptied('a${X/b'), ['a'])
  })

  it('has a name in the place of a value that a way back leads out of', () => {
    assert.deepEqual(emptied('a/$X/../b$Y'), ['a//../b', 'a/_/../b'])
    assert.deepEqual(emptied('$X/$Y/../../a$Z/$X'), ['//../../a/', '_/_/../../a/'])
    assert.deepEqual(emptied('$X/../$Y/../b'), ['/..//../b', '_/../_/../b'])
    assert.deepEqual(emptied('a$X/..'), ['a/..', 'a_/..'])
    for (const word of ['../a$X/b', '../$X', 'a/$X..', 'a/$X/..b']) assert.equal(emptied(word).length, 1, word)
  })

  it('has one star at its end where a value stands between two', () => {
    for (const [word, written] of [['a/*$X*', 'a/*'], ['*$X$Y*', '*'], ['*$X*/a', '**/a'], ['**$X', '**'], ['a$X*', 'a*'], ['*$Xa*', '*'], ['*$X.a*', '*.a*']] as const) assert.deepEqual(emptied(word), [written], word)
  })

  it('is nothing where nothing is written out', () => {
    assert.deepEqual(emptied('$X${Y}'), [])
  })

  it('has a front that ends at the first value', () => {
    assert.equal(writtenPart('a/b$X/c$Y').front, 'a/b')
    assert.equal(writtenPart('$X/c').front, '')
    assert.equal(writtenPart('a$/b$X').front, 'a$/b')
  })
})

describe('a folder that is written out in front of a value', () => {
  it('names nothing yet where it is the home folder or one above it', () => {
    for (const folder of ['', '/', dirname(HOME), HOME]) assert.equal(isHomeOrAbove(folder), true, folder)
    for (const folder of [join(HOME, 'a'), '/a', `${HOME}a`]) assert.equal(isHomeOrAbove(folder), false, folder)
  })

  it('has no pattern that would stand for every folder', () => {
    assert.deepEqual(pathsWritten(`${HOME}/$X*`), [])
    assert.deepEqual(pathsWritten('$X/*'), [])
    assert.deepEqual(pathsWritten(`${HOME}/$X{a,b}`), [])
    assert.deepEqual(pathsWritten(`${HOME}/a/$X*`), [`${HOME}/a/*`])
    assert.deepEqual(pathsWritten(`${HOME}/*$X`), [`${HOME}/*`])
    assert.deepEqual(pathsWritten(`${HOME}/$X`), [`${HOME}/`])
  })

  it('is gone to where it is on the way to a guarded folder, or in one', () => {
    const folders = (path: string, from: string | null = '/a'): readonly string[] => foldersWritten(path, from, [GUARDED])
    assert.deepEqual(folders(`${dirname(GUARDED)}$X`), [dirname(GUARDED)])
    assert.deepEqual(folders(`${GUARDED}/a$X`), [join(GUARDED, 'a')])
    assert.deepEqual(folders('keys$X', dirname(GUARDED)), [GUARDED])
    assert.deepEqual(folders('keys$X', null), [])
    assert.deepEqual(foldersWritten('a$X', null, ['/a/keys']), [])
    assert.deepEqual(foldersWritten('../a$X', '\u0000unknown', ['/a/keys']), [])
    assert.deepEqual(foldersWritten('/a$X', '\u0000unknown', ['/a/keys']), ['/a'])
    assert.deepEqual(folders(`${GUARDED}$X`, null), [GUARDED])
    assert.deepEqual(folders(`${HOME}/$X`), [])
    assert.deepEqual(folders(`${HOME}/other$X`), [])
    assert.deepEqual(folders(`${dirname(GUARDED)}/k*$X`), [])
    assert.deepEqual(foldersWritten(`${dirname(GUARDED)}/k*$X`, '/a', [GUARDED], (one) => [GUARDED, `${one} is asked about`]), [GUARDED])
  })
})

describe('code or an expression with a mark of a pattern in it', () => {
  it('names no path', () => {
    for (const word of ['{print $2}', '{print $1"/"$3}', 's/[a-z]$/b/', '^a|[bc]$|d', 'a?$']) assert.deepEqual(writtenPart(word).paths, [], word)
  })
  it('is told by the space that is written out, or by a dollar that stands for itself', () => {
    assert.deepEqual(writtenPart('/a/[bc]$X').paths, ['/a/[bc]'])
    assert.deepEqual(writtenPart('/a/*/$(b c)').paths, ['/a/*/'])
    assert.deepEqual(writtenPart('/a b/$X').paths, ['/a b/'])
    assert.deepEqual(writtenPart('/a/b$').paths, ['/a/b$'])
  })
})

describe('the name of a variable that a quote ends', () => {
  const wordOf = (line: string): string | undefined => simpleCommands(line)[0]?.words[1]

  it('stands in braces, so that what is behind the quote is no part of it', () => {
    const lines: readonly (readonly [string, string])[] = [
      ['cat "$X"a', '${X}a'], ["cat $X''a", '${X}a'], ["cat $X'a'", '${X}a'], ["cat $X$'a'", '${X}a'], ['cat $X\\a', '${X}a'], ['cat $X"a"', '${X}a'], ['cat "$X"a"$Y"b', '${X}a${Y}b'], ['cat "$X""$Y"a', '$X${Y}a'], ['cat "$X"[1]', '${X}[1]'], ['cat "$=X"a', '${=X}a'], ['cat "$#X"a', '${#X}a'], ['cat b"$X""a""$Y"a', 'b${X}a${Y}a'], ['cat "a""$X"a', 'a${X}a'],
    ]
    for (const [line, word] of lines) assert.equal(wordOf(line), word, line)
  })

  it('stays as it is where nothing behind the quote could be a part of it', () => {
    for (const [line, word] of [['cat "$X"/a', '$X/a'], ['cat "$X"', '$X'], ['cat "$Xa"', '$Xa'], ['cat "a"b', 'ab'], ['cat "$X"-a', '$X-a'], ['cat "$X/b"a', '$X/ba'], ['cat "$X""/""b"c', '$X/bc']] as const) assert.equal(wordOf(line), word, line)
  })

  it('is not looked for by the quotes of a sum in front of the command', () => {
    assert.deepEqual(simpleCommands('(( "$1" )); $Abcd e').at(-1)?.words, ['$Abcd', 'e'])
    assert.deepEqual(simpleCommands('(( 1+"$1" )); $Abcd e').at(-1)?.words, ['$Abcd', 'e'])
  })

  it('is not looked for by the quotes of the word in front', () => {
    assert.deepEqual(simpleCommands('cat "$X"a $Ybc')[0]?.words, ['cat', '${X}a', '$Ybc'])
  })

  it('stays as it is in single quotes, for the shell that reads the text', () => {
    assert.equal(wordOf("cat '$X'a"), '$Xa')
  })

  it('is as long as it is written', () => {
    const name = 'x'.repeat(5000)
    assert.equal(wordOf(`cat "$${name}"a`), `\${${name}}a`)
  })

  it('is looked for between two quotes, and not behind a NUL', () => {
    assert.equal(withNamesEnded('$Xab', [2, 3]), '${X}ab')
    assert.equal(withNamesEnded('a\u0000$Xb', [4]), 'a')
    assert.equal(withNamesEnded('${Y}\u0000$Xb', [7]), '${Y}\u0000${X}b')
  })
})

describe('the braces of a value', () => {
  const wordOf = (line: string): string | undefined => simpleCommands(line)[0]?.words[1]

  it('hold no brace that has no other one', () => {
    for (const inner of ['X', 'X:-${Y}', 'X:-{}']) assert.equal(isBalanced(inner), true, inner)
    for (const inner of ['X:-}', 'X:-{', 'X:-}{', '}{']) assert.equal(isBalanced(inner), false, inner)
  })

  it('end where the shell ends them, also where a brace in them is text', () => {
    for (const [line, word] of [['cat a${X:-"}"}b', 'a${X:-}b'], ['cat a${X:-"{"}b', 'a${X:-}b'], ['cat a${X:-${Y}}b', 'a${X:-${Y}}b'], ['cat "a"${X:-"$Y"b"}"}"c"', 'a${X:-$Yb}c']] as const) assert.equal(wordOf(line), word, line)
  })
})

describe('an index of zsh with flags', () => {
  it('is a part of the word where it stands behind a name', () => {
    assert.deepEqual(simpleCommands('cat a$X[(r)b]/c d').map(({ words }) => words), [['cat', 'a$X[rb]/c', 'd']])
  })

  it('is read as before where more than a plain text is in it, or where the name was ended', () => {
    for (const line of ['cat $X[(r)b; ls]', 'cat $X[(r)b c]', 'cat "$X"[(r)b]', 'cat a[(r)b]']) assert.ok(simpleCommands(line).length > 1, line)
  })
})
