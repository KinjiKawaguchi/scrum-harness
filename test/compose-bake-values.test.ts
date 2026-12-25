import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { bakeTexts } from '../src/hooks/compose-bake.ts'
import { scanCompose } from '../src/hooks/compose-yaml.ts'
import { bakeKind, blanked, blockAt, endOfExpression, endOfString, endOfTemplate, hintOfName, readBakeValues } from '../src/hooks/compose-bake-values.ts'

const MASK = '\u0001'
/** The names that a text gives, each with the expressions it gives it, as the reading of the text finds them. */
const valuesOf = (text: string, hint: 'hcl' | 'json' | 'sniff' = 'hcl'): Readonly<Record<string, readonly string[]>> =>
  Object.fromEntries(readBakeValues(text, hint)?.values ?? [])

describe('the kind of a file of builds that a name says it is', () => {
  it('is told by the end of the name, in any case', () => {
    const kinds: readonly (readonly [string, string])[] = [
      ['x.hcl', 'hcl'],
      ['X.HCL', 'hcl'],
      ['x.json', 'json'],
      ['X.JSON', 'json'],
      ['x.yaml', 'none'],
      ['x.yml', 'none'],
      ['X.YAML', 'none'],
      ['X.YML', 'none'],
      ['x.txt', 'sniff'],
      ['x', 'sniff'],
      ['x.hcl.txt', 'sniff'],
      ['x.yaml.hcl', 'hcl'],
    ]
    for (const [name, kind] of kinds) assert.equal(hintOfName(name), kind, name)
  })
})

describe('the kind of a file of builds that a text is', () => {
  it('is json where the text names a block of builds, and hcl where it holds a block or an assignment', () => {
    for (const key of ['target', 'variable', 'group', 'function']) assert.equal(bakeKind(`{"${key}": {}}`), 'json', key)
    assert.equal(bakeKind('{"other": 1}'), null)
    assert.equal(bakeKind('{"target": '), null)
    for (const block of ['target', 'variable', 'group', 'function']) assert.equal(bakeKind(`${block} "a" {\n}\n`), 'hcl', block)
    assert.equal(bakeKind('x = 1\n'), 'hcl')
    assert.equal(bakeKind('  x=1\n'), 'hcl')
    assert.equal(bakeKind('plain words\n'), null)
    assert.equal(bakeKind('x =\n'), null)
  })
})

describe('the reading of a text for the kind that a program knows', () => {
  it('reads nothing where the program knows it is no file of builds', () => {
    assert.equal(readBakeValues('x = "1"\n', 'none'), null)
    assert.equal(readBakeValues('{"target": {}}', 'none'), null)
  })
  it('reads a text as hcl where the name says hcl, whatever it holds', () => {
    const read = readBakeValues('plain words\n', 'hcl')
    assert.equal(read?.kind, 'hcl')
    assert.equal(read?.values.size, 0)
  })
  it('reads a text as json only where it is json that names a block of builds', () => {
    assert.equal(readBakeValues('{"a": "x"}', 'json'), null)
    assert.equal(readBakeValues('x = "1"\n', 'json'), null)
    assert.equal(readBakeValues('{"a": "x"}', 'sniff'), null)
    assert.equal(readBakeValues('{"target": {}, "a": "x"}', 'json')?.kind, 'json')
    assert.deepEqual(valuesOf('{"target": {}, "a": "x"}', 'json'), { a: ['x'] })
    assert.equal(readBakeValues('{"target": {}}', 'sniff')?.kind, 'json')
    assert.equal(readBakeValues('x = "1"\n', 'sniff')?.kind, 'hcl')
    assert.equal(readBakeValues('plain words\n', 'sniff'), null)
  })
})

describe('the names that a text of hcl gives', () => {
  it('takes an assignment that follows a line break, a semicolon or a comma', () => {
    assert.deepEqual(valuesOf('x = "1"\ny = "2"\n'), { x: ['"1"'], y: ['"2"'] })
    assert.deepEqual(valuesOf('x = "1"; y = "2"\n'), { x: ['"1"'], y: ['"2"'] })
    assert.deepEqual(valuesOf('x = "1", y = "2"\n'), { x: ['"1"'], y: ['"2"'] })
  })
  it('takes no comparison and no arrow for an assignment', () => {
    assert.deepEqual(valuesOf('x == "1"\n'), {})
    assert.deepEqual(valuesOf('x => "1"\n'), {})
  })
  it('ends an expression at a semicolon and at a comma outside brackets', () => {
    assert.deepEqual(valuesOf('variable "A" {\n  default = "x"; description = "y"\n}\n'), { A: ['"x"'] })
    assert.deepEqual(valuesOf('variable "A" {\n  default = "x", description = "y"\n}\n'), { A: ['"x"'] })
  })
  it('takes the elements of a list that is written out', () => {
    assert.deepEqual(valuesOf('y = ["b", "c"]\n'), { y: ['"b"', '"c"'] })
    assert.deepEqual(valuesOf('y = ["a\\"b", "c"]\n'), { y: ['"a\\"b"', '"c"'] })
    assert.deepEqual(valuesOf('y = ["p${"q,r"}s", "t"]\n'), { y: ['"p${"q,r"}s"', '"t"'] })
    assert.deepEqual(valuesOf('y = ["p${ "}" }s", "t"]\n'), { y: ['"p${ "}" }s"', '"t"'] })
  })
  it('takes the default of the variable whose block it stands in', () => {
    assert.deepEqual(valuesOf('variable "V" {\n  x = "1"\n  default = "y"\n}\n'), { V: ['"y"'] })
    assert.deepEqual(valuesOf('variable "V" {\n  default = "y"\n'), { V: ['"y"'] })
    assert.deepEqual(valuesOf('variable V {\n  default = "y"\n}\n'), { V: ['"y"'] })
  })
  it('takes no default that stands after the block of a variable has closed, even where a block follows', () => {
    assert.deepEqual(valuesOf('variable "A" {\n  default = "1"\n}\ndefault = "2"\nvariable "B" {\n  default = "3"\n}\n'), { A: ['"1"'], B: ['"3"'] })
    assert.deepEqual(valuesOf('variable "A" {\n  validation {\n    condition = true\n  }\n  default = "1"\n}\ndefault = "2"\nvariable "B" {\n  x {\n  }\n  default = "3"\n}\n'), { A: ['"1"'], B: ['"3"'] })
  })
  it('takes no default that stands outside a variable, and no name of a variable with no name', () => {
    assert.deepEqual(valuesOf('default = "x"\n'), {})
    assert.deepEqual(valuesOf('variable "" {\n  default = "x"\n}\n'), {})
  })
  it('takes the names at the top of the file and the keys of a matrix, and no attribute inside a block', () => {
    assert.deepEqual(valuesOf('target "a" {\n  context = "x"\n}\n'), {})
    assert.deepEqual(valuesOf('target "a" {\n  matrix = { d = ["s", "t"] }\n}\n'), { d: ['"s"', '"t"'] })
  })
  it('reads no body of a heredoc and no comment, and goes on after them', () => {
    assert.deepEqual(valuesOf('x = <<EOT\ny = "bar"\nEOT\nz = "1"\n'), { x: ['<<EOT'], z: ['"1"'] })
    assert.deepEqual(valuesOf('x = <<-EOT\n  y = "bar"\n  EOT\nz = "1"\n'), { x: ['<<-EOT'], z: ['"1"'] })
    assert.deepEqual(valuesOf('# y = "bar"\n// y = "bar"\n/* y = "bar" */\nz = "1"\n'), { z: ['"1"'] })
  })
  it('refuses more letters of expressions than are looked through', () => {
    const expression = `"${'a'.repeat(900)}"`
    const text = `x = ${expression}\n`.repeat(4800)
    assert.equal(readBakeValues(text, 'hcl')?.isTooMany, true)
    assert.equal(readBakeValues(`x = ${expression}\n`.repeat(100), 'hcl')?.isTooMany, false)
  })
})

describe('the places in a text of hcl', () => {
  it('ends a string at its closing quote, at the end of its line, or after the template inside it', () => {
    assert.equal(endOfString('"ab" c', 0, 0), 4)
    assert.equal(endOfString('"a\\"b" c', 0, 0), 6)
    assert.equal(endOfString('"ab\ncd"', 0, 0), 3)
    assert.equal(endOfString('"ab', 0, 0), 3)
    assert.equal(endOfString('"a$${b}c" d', 0, 0), 9)
    assert.equal(endOfString('"a${ "}" }b" c', 0, 0), 12)
    assert.equal(endOfString('"a${ {b = 1}\n.b }d" x', 0, 0), 19)
  })
  it('ends a template after the brace that closes it, over strings and braces inside it', () => {
    assert.equal(endOfTemplate('x} y', 0, 0), 2)
    assert.equal(endOfTemplate('{a}.b} y', 0, 0), 6)
    assert.equal(endOfTemplate('"}"} y', 0, 0), 4)
    assert.equal(endOfTemplate('x', 0, 0), 1)
  })
  it('ends an expression at a line break, a semicolon or a comma outside brackets, or at a bracket that nothing opened', () => {
    assert.equal(endOfExpression('a, b', 0), 1)
    assert.equal(endOfExpression('a; b', 0), 1)
    assert.equal(endOfExpression('a\nb', 0), 1)
    assert.equal(endOfExpression('(a, b), c', 0), 6)
    assert.equal(endOfExpression('[a\n]\nb', 0), 4)
    assert.equal(endOfExpression('a) b', 0), 1)
    assert.equal(endOfExpression('a b', 0), 3)
  })
  it('finds the last block that starts before a place and ends after it', () => {
    const blocks = [
      { name: 'A', from: 5, to: 20 },
      { name: 'B', from: 25, to: 40 },
    ]
    assert.equal(blockAt(blocks, 5), undefined)
    assert.equal(blockAt(blocks, 6)?.name, 'A')
    assert.equal(blockAt(blocks, 19)?.name, 'A')
    assert.equal(blockAt(blocks, 20), undefined)
    assert.equal(blockAt(blocks, 30)?.name, 'B')
    assert.equal(blockAt(blocks, 40), undefined)
    assert.equal(blockAt(blocks, 45), undefined)
  })
  it('masks the inside of a string, and blanks a comment and the body of a heredoc', () => {
    assert.equal(blanked('a = "x,y"').masked, `a = "${MASK.repeat(3)}"`)
    assert.equal(blanked('a = "x,y"').plain, 'a = "x,y"')
    assert.equal(blanked('a = 1 # c\nb').plain, 'a = 1    \nb')
    assert.equal(blanked('a = 1 // c\nb').plain, 'a = 1     \nb')
    assert.equal(blanked('a /* c */ b').plain, `a ${' '.repeat(7)} b`)
    assert.equal(blanked('a /* c\nd').plain, `a ${' '.repeat(4)}\n `)
    assert.equal(blanked('<<EOT\ny = 1\nEOT\nz').plain, `<<EOT\n${' '.repeat(5)}\n${' '.repeat(3)}\nz`)
    assert.equal(blanked('x = <<-EOT\n  y\n  EOT\nz').plain, `x = <<-EOT\n${' '.repeat(3)}\n${' '.repeat(5)}\nz`)
  })
})

describe('the paths that the scan of a text gives for the kind that a program knows', () => {
  const text = 'variable "D" {\n  default = "holder"\n}\ntarget "a" {\n  context = D\n}\n'
  it('judges the paths that a file of builds makes only where the program reads the text as one', () => {
    assert.ok(scanCompose(text, new Map(), 'hcl').paths.includes('holder'))
    assert.ok(scanCompose(text, new Map(), 'sniff').paths.includes('holder'))
    assert.equal(scanCompose(text, new Map(), 'none').paths.includes('holder'), false)
    assert.equal(scanCompose(text).paths.includes('holder'), false)
  })
})

describe('the texts that a file of builds comes to', () => {
  const file = (name: string, value: string, use: string): string => `variable "${name}" {\n  default = "${value}"\n}\ntarget "a" {\n  context = ${use}\n}\n`
  it('reads no text where the program knows it is no file of builds, and the text itself where it holds no name', () => {
    assert.deepEqual(bakeTexts(file('D', 'x', 'D'), new Map(), 'none'), { texts: [], isTooMany: false })
    const none = bakeTexts('target "a" {\n  context = join("-", ["p", "q"])\n}\n', new Map(), 'hcl')
    assert.equal(none.texts.length, 1)
    assert.ok(none.texts[0]?.includes('context = "p-q"'))
  })
  it('puts the value that the line gives before the one that the file gives', () => {
    const text = 'variable "A" {\n  default = "sub"\n}\nB = ["r", "z"]\ntarget "a" {\n  context = "${A}${B}"\n}\n'
    const made = bakeTexts(text, new Map([['A', 'f']]), 'hcl')
    assert.equal(made.texts.length, 2)
    assert.ok(made.texts[0]?.includes('context = "fr"'))
    assert.ok(made.texts[1]?.includes('context = "subz"'))
  })
  it('does a call of format for each of its verbs', () => {
    const made = bakeTexts('target "a" {\n  context = format("%s/%d/%v", ".", "p", "q")\n}\n', new Map(), 'hcl')
    assert.ok(made.texts[0]?.includes('context = "./p/q"'))
  })
  it('refuses a text that grows past the most letters, however it stands in the file', () => {
    const padding = `# ${'y'.repeat(1_100_000)}\n`
    assert.equal(bakeTexts(file('D', 'x', '"${D}"') + padding, new Map(), 'hcl').isTooMany, true)
    assert.equal(bakeTexts(padding + file('D', 'x', '"${D}"'), new Map(), 'hcl').isTooMany, true)
    assert.equal(bakeTexts(file('D', 'x', '"${D}"'), new Map(), 'hcl').isTooMany, false)
  })
  it('refuses a file that comes to more letters in all its texts than are read', () => {
    const values = Array.from({ length: 64 }, (_, at) => `"folder-${at}"`).join(', ')
    const text = `dirs = [${values}]\n# ${'y'.repeat(150_000)}\ntarget "a" {\n  context = dirs\n}\n`
    assert.equal(bakeTexts(text, new Map(), 'hcl').isTooMany, true)
    assert.equal(bakeTexts(`dirs = [${values}]\ntarget "a" {\n  context = dirs\n}\n`, new Map(), 'hcl').isTooMany, false)
  })
})
