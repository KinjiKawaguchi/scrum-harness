import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { readCode } from '../src/hooks/code-texts.ts'
import type { Language } from '../src/hooks/opens-otherwise.ts'

/** Each row is code and what is left of it: its texts and patterns emptied, its comments a blank. `null` is code that cannot be told apart from its texts. */
type Rows = readonly (readonly [string, string | null])[]
const areRead = (language: Language, rows: Rows): void => {
  for (const [code, bare] of rows) assert.equal(readCode(code, language)?.bare ?? null, bare, `${language}: ${code}`)
}

describe('code read sign by sign', () => {
  it('has the texts, patterns and comments of node taken out', () => {
    areRead('node', [
      ['a("x\\"y", \'z\')', 'a("", "")'], ['a /* " */ b // it\'s\nc', 'a   b  \nc'], ['#!/usr/bin/env node\na', ' \na'], ['a # b', 'a # b'], ['a("x\ny")', null], ['a("x\\\ny")', 'a("")'],
      ['a(/"/g)', 'a("")'], ['a(/[/"]/)', 'a("")'], ['a(/[\\]/"]/)', 'a("")'], ['a(/\\/"/)', 'a("")'], ['return /"/', 'return ""'], ['a.return / 2 / b', 'a.return / 2 / b'],
      ['a / 2 + b / 3', 'a / 2 + b / 3'], ['(a) / 2 + b[0] / 3', '(a) / 2 + b[0] / 3'], ['if (a) /"/.test(b)', 'if (a) "".test(b)'], ['while (a) /"/.test(b)', 'while (a) "".test(b)'], ['a = / b', 'a = / b'],
      ['{ a }\n/"/', null], ['{ a } / b', '{ a } / b'], ['{ a } / b\n c / d', '{ a } / b\n c / d'], ['a++ / b / c', null], ['a++ / b', 'a++ / b'], ['a-- / b / c', null], ['a && /"/', 'a && ""'], ['{ a } / b / c', null], ['if (a) { b } /c/ d', null], ['function a(b) { c } /d/ e', null], ['a + /"/', 'a + ""'], ['yield /"/', null], ['yield /a/ b', null], ['a.of / b / c', 'a.of / b / c'],
      ['a[b.c / 2] / d', 'a[b.c / 2] / d'], ['$a / 2 / b', '$a / 2 / b'], ['a <b> "c"', 'a <b> ""'], ['x = <b>"</b>', null], ['a = b < c', 'a = b < c'], ['a(<b/>)', null],
      ['a `b`', null], ['a <!-- b', null], ['a\n--> b', null], ['a // b\u2028c', null], ['a // b\rc', null], ['a\r\nb', 'a\r\nb'], ['a) / b', 'a) / b'],
      // What stands behind the end of a line may start a statement.
      ['a\n/"/', null], ['import "a"\n/"/', null], ['a // b\n/"/', null], ['a /*\n*/ /"/', null], ['a = 1\n/"/', null], ['a\n/ b', 'a\n/ b'], ['a = b +\n/"/', 'a = b +\n""'],
      ['export default /"/', 'export default ""'], ['class A extends /"/', 'class A extends ""'], ['a.default / 2 / b', 'a.default / 2 / b'], ['3./a / b', '3./a / b'], ['3.5 / a / b', '3.5 / a / b'], ['0x1f.a / b / c', '0x1f.a / b / c'],
    ])
  })
  it('has the texts and comments of python taken out, and keeps the code of a formatted one', () => {
    areRead('python', [
      ['a("x\\"y", \'z\') # it\'s', 'a("", "")  '], ['a = """b "c" \' """; d', 'a = ""; d'], ["a = '''b\n\"'''; d", 'a = ""; d'], ['a = """\\"""b"""; c', 'a = ""; c'], ['a = "b\nc"', null], ['a = """b', null], ['a // b / c', 'a // b / c'],
      ['rb"a" + R\'\\d\' + bar"x"', '"" + "" + bar""'], ['f"{a}{{b}} {c.d(1)}"', '"{a} {c.d(1)}"'], ['f"{a["b"]}"', '"{a[""]}"'], ["f\"{'}' and b}\"", '"{"" and b}"'], ['f"""{a}\n"{b}" """', '"{a} {b}"'], ['f"{a\nb}"', '"{a\nb}"'], ['f"a\nb"', null],
      ['f"{a:>{b}}"', '"{a b}"'], ['f"{a!r}"', '"{a}"'], ['f"{a != b}"', '"{a != b}"'], ['f"{a[1:2]}"', '"{a[1:2]}"'], ['f"{a:\'}"', null], ['f"{a"', null], ['f"a}"', '""'], ['f"{a:{b"', null],
      ['f"\\{a}"', '"{a}"'], ['f"\\N{DASH}{a}"', '"{a}"'], ['rf"\\N{a}"', null], ['f"\\"{a}"', '"{a}"'], ['a\rb', null], ['a # b\rc', null], ['a # b\r\nc', 'a  \r\nc'], ['Rb"a"', '""'], ['a("{b}" + r"{c}")', 'a("" + "")'],
    ])
  })
  it('has the texts, patterns and comments of ruby taken out, and keeps the code of a text', () => {
    areRead('ruby', [
      ['a "x#{b("y")}z" # it\'s', 'a "#{b("")}"  '], ["a 'x#{b}'", 'a ""'], ['a "\\#{b}"', 'a ""'], ['a "#{b', null], ['a "b', null], ['a =~ /"/', 'a =~ ""'], ['a =~ /[/', 'a =~ ""'], ['a.b /"/', 'a.b ""'], ['a /"/', null], ['a / b / c', 'a / b / c'], ['a/b/c', 'a/b/c'], ['a =~ /#{b}/', null],
      ['a[0] / 2 / b', 'a[0] / 2 / b'], ['{ a } / 2 / b', '{ a } / 2 / b'], ['{ a } /b/ c', '{ a } /b/ c'], ['if /"/', 'if ""'], ['"a" % 3', '"" % 3'], ['a % b', 'a % b'], ['a %(b)', null], ['a = %w[b]', null], ['a.b %(c)', null],
      ['a ?"', null], ['a ? "b" : c', 'a ? "" : c'], ['a << "b"', 'a << ""'], ['a <<E', null], ['a <<~E', null], ['=begin\n', null], ['a\n=begin\n', null], ['a ==b', 'a ==b'], ['a\n__END__\n"', null], ['$" + "a"', '$" + ""'], ["$' + $/", "$' + $/"], ['2q', null], ['0xff + 1e5 + 1_000.5', '0xff + 1e5 + 1_000.5'], ['1\n/"/', null], ['a\n/ "/', null], ['a.b\n/"/', null], ['a = "b"\n/"/', null], ['a()\n%(")', null], ['a()\n/ 2', 'a()\n/ 2'],
    ])
  })
  it('has the texts, patterns and comments of perl taken out, and keeps the code of a text', () => {
    areRead('perl', [
      ['a "x\\"y", \'$z\' # it\'s', 'a "", ""  '], ['a "$b[c 1] $d->{e}[f] @{[ g ]} \\$h"', 'a "$b[c 1] $d->{e}[f] @{[ g ]}"'], ['a "@{[ \'}\' , b ]}"', 'a "@{[ "" , b ]}"'], ['a "$b->c"', 'a "$b"'], ['a "$b[c"', null], ['a "$::b{c}"', 'a "$::b{c}"'],
      ['$" ; a; $"', '$" ; a; $"'], ["$' . $/ . $#a . $#{$b} . $$", "$' . $/ . $#a . $#{$b} . $$"], ['$ "a"', null], ['if (/"/) { a }', 'if ("") { a }'], ['split /"/, $a', 'split "", $a'], ['/$a[b 1]/', '"$a[b 1]"'], ['/(?{a})/', null], ['/(??{a})/', null], ['/(?:a)/', '""'],
      ['$a / 2 / $b', '$a / 2 / $b'], ['$a{b} / 2 / $c', '$a{b} / 2 / $c'], ['$a->{b} / 2 / $c', '$a->{b} / 2 / $c'], ['{ a } /"/', null], ['a /"/', null], ['a / 2', 'a / 2'], ['$a // "b"', '$a // ""'], ['$a // "b" / 2', '$a // "" / 2'],
      ['q(")', null], ['a qw/"/', null], ['s/a/b/', null], ['tr/a/b/', null], ['$h{s}, $q, @m, %y, y => 1', '$h{s}, $q, @m, %y, y => 1'], ['$a->s', '$a->s'], ['$h{s 1}', null],
      ['<$a> . <A> . <>', '<$a> . <A> . <>'], ['<">', null], ['@a = <*.c>', null], ['a < b', 'a < b'], ['$a <"x"', '$a <""'], ['a <<E', null], ['a <<"E"', null], ['1 << 2', '1 << 2'], ["a'b", null], ['a\n=pod\n', null], ['a\n__END__\n"', null], ['format A =\n"\n.', null], ['$format', '$format'], ['? a', null], ['$a ? 1 : 2', '$a ? 1 : 2'], ['2q', null], ['$ {a}', null], ['3./$a / 2', '3./$a / 2'], ['1.."a"', '1..""'], ['$a\n/ 2 / $b', '$a\n/ 2 / $b'],
    ])
  })
  it('has the texts and comments of php and R taken out, and keeps the code of a text', () => {
    areRead('php', [
      ['<?php a("x"); # it\'s\n// "\n/* " */', ' a("");  \n \n '], ['a("{$b["c"]} ${d} $e {f}")', 'a("{$b[""]} ${d}")'], ["a('{$b}')", 'a("")'], ['a("\\{$b}")', 'a("")'], ['a / b / c', 'a / b / c'], ['a ?> "', null], ['a // b ?> "', null], ['a # b ?> "', null], ['a <?php "', null], ['a <<<E', null], ['#[a("', null], ['a `b`', null], ['a("{$b', null],
    ])
    areRead('R', [['a("x") # it\'s', 'a("")  '], ['r"(a")"', null], ['a %in% b', 'a %in% b'], ['a %"% b', null]])
  })
  it('leaves what stands in the texts in the plain code, and takes the comments out', () => {
    assert.equal(readCode('a("x") /* y */ + /z/', 'node')?.plain, 'a("x")   + ""')
    assert.equal(readCode('a(f"{b}") # y', 'python')?.plain, 'a("{b}")  ')
    assert.equal(readCode('a("$b[1]") # y', 'perl')?.plain, 'a("$b[1]")  ')
    assert.equal(readCode('a("#{b}") # y', 'ruby')?.plain, 'a("#{b}")  ')
  })
  it('goes as deep as code may stand in code, and no deeper', () => {
    const nested = (depth: number): string => (depth === 0 ? 'a' : `"#{${nested(depth - 1)}}"`)
    assert.notEqual(readCode(nested(20), 'ruby'), null)
    assert.equal(readCode(nested(21), 'ruby'), null)
  })
})
