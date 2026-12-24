import { strict as assert } from 'node:assert'
import { describe, it } from 'node:test'
import { callsUnseen } from '../src/hooks/bare-calls.ts'
import { isMerelyRead } from '../src/hooks/code-reads.ts'

const doMoreThanRead = (program: string, codes: readonly string[]): void => {
  for (const code of codes) assert.equal(isMerelyRead(code, [program]), false, `${program}: ${code}`)
}
const onlyRead = (program: string, codes: readonly string[]): void => {
  for (const code of codes) assert.equal(isMerelyRead(code, [program]), true, `${program}: ${code}`)
}

describe('a call that does not look like one', () => {
  it('is seen in python: a function that an import brings without its name', () => {
    doMoreThanRead('python3', ['from os import *\nlambda mkfifo: 0\nlist(map(mkfifo, ["C"]))', 'from os import*\nlambda mkfifo: 0\nlist(map(mkfifo, ["C"]))'])
    onlyRead('python3', ['from json import load; print(load(open("C")))', 'import json; print(2 * 3, *[1])'])
  })

  it('is seen in ruby: a method without parentheses', () => {
    doMoreThanRead('ruby', ['File.mkfifo"C"', 'File.mkfifo "C"', 'File.mkfifo *["C"]', 'File.mkfifo ["C"]', 'File.mkfifo &x = 1', 'File.mkfifo +"C"', 'File.mkfifo -"C"', 'File.mkfifo $x', 'x = 1; File.mkfifo x', 'File.mkfifo$x', 'File.mkfifo :C', 'File.mkfifo:C', 'File.mkfifo ?C', 'mkfifo = 1; File::mkfifo "C"', 'mkfifo = 1; File::mkfifo *["C"]', 'syscall = 1; syscall 10, "C"'])
    onlyRead('ruby', ['c = JSON.parse(File.read("C")); puts c.name', 'x = File.read("C"); puts x.size - 1, x.size * 2, x.lines [0]', 'x = 1; puts x.a ? 1 : 2', 'x = 1; puts x.a * 2', 'x = 1; puts x.a\n[1].each { |y| puts y }'])
  })

  it('is seen in ruby: a method by the text that `reduce` is given', () => {
    doMoreThanRead('ruby', ['["C"].reduce(File, "unl" + "ink")', 'x = "a"; ["C"].reduce(File, x)', '[1].each { |mkfifo| p 1 }; ["C"].reduce(File, :mkfifo)', 'x = "a"; ["C"].reduce(x)', '[1].each { |mkfifo| p 1 }; [File, "C"].reduce(:mkfifo)'])
    onlyRead('ruby', ['puts [1].reduce(:+)', 'puts [1].reduce(0, :+)', 'puts [1].reduce(0) { |a, x| a + x }', 'puts [1].reduce { |a, x| a + x }', 'puts [1].reduce([]) { |a, x| a + x }', 'puts [1].reduce([], :+)'])
  })

  it('is seen in ruby: a program where a path stands', () => {
    doMoreThanRead('ruby', ['x = "|" + "touch C"; open(x)', 'x = "|" + "touch C"; IO.read(x)', 'open("#{x = "|"}touch C")', 'open("a" + "b")', 'x = IO; x.read("C")', 'open(" |" + "touch C")'])
    onlyRead('ruby', ['puts open("C").read', 'puts open("C", "r").read', 'puts IO.read("C")', 'x = "C"; puts File.read(x)'])
  })

  it('is seen in perl: a function whose name the code has elsewhere', () => {
    doMoreThanRead('perl', ['%h = (utime => 1); utime 1, 1, "C"', '%h = (utime => 1); utime+1, 1, "C"', '%h = (dbmopen => 1); dbmopen %h, "C", 0600', '%h = (mkfifo => 1); POSIX::mkfifo "C", 1', '%h = (syscall => 1); syscall 10, "C"'])
    onlyRead('perl', ['open(F, "<", "C"); my %h = (a => 1, b => 2); print $h{a}; print keys %h', '%h = (a => 1); print $h{a}, $h->{a}, @a, <F>'])
  })

  it('is seen in R: a function by a text, or out of a list', () => {
    doMoreThanRead('Rscript', ['"file.create"("C")', "'file.create' ('C')", 'list(load=file.create)$load("C")', 'list(load=file.create)$"load"("C")'])
    onlyRead('Rscript', ['x = 1; for (i in 1) print(x)', 'print("a")'])
  })

  it('is seen in node: the object of the whole program under each of its names, and a part of a module by a text', () => {
    doMoreThanRead('node', ['import {"default" as os} from "fs"; ["C"].forEach(os.mkdtempSync)', 'import path, { readFileSync, "default" as os } from "fs"; ["C"].forEach(os.mkdtempSync)', ...['global', 'globalThis', 'window', 'self', 'Deno', 'Bun'].map((name) => `try { } catch (${name}) { } ["x"].reduce(${name}.writeTextFileSync, "C")`), 'const o = 1; ["x"].reduce(o.Deno.a, "C")', 'const o = 1; ["x"].reduce(o.Bun.a, "C")', '[1].map((module) => 1); ["fs"].map(module.require)', '[1].map((module) => 1); ["fs"].map(module.parent.require)', '[1].map((module) => 1); module.children.map((o) => ["fs"].map(o.require))', '[1].map((module) => 1); [module].map((o) => ["fs"].map(o.require))'])
    onlyRead('node', ['const c = JSON.parse(require("fs").readFileSync("C", "utf8")); console.log(c.global, { self: c.a })', '[1].forEach((module) => console.log(module.a, { module: 1 }))', 'const module = 1; console.log(module.name)', 'import { readFileSync } from "fs"; console.log(readFileSync("C", "utf8"))'])
  })

  it('is told from a value, whatever the other rules say of the same code', () => {
    const words = new Set(['File', 'open', 'print', 'x', 'read'])
    const isUnseen = (language: 'ruby' | 'perl' | 'R', code: string): boolean => callsUnseen(code, code.replace(/"[^"]*"/g, '""'), new Set([language]), words)
    const RUBY = ['a "C"', 'a"C"', 'a x', 'a 1', 'a $x', 'a$x', 'a @x', 'a@x', 'a %w', 'a [x]', 'a :x', 'a:x', 'a :"x"', 'a ?x', 'a *x', 'a &x', 'a -x', 'a +x', 'a !x', 'a ~x', 'a? x', 'a! x']
    for (const call of RUBY) for (const dot of ['.', '::']) assert.equal(isUnseen('ruby', `File${dot}${call}`), true, `File${dot}${call}`)
    for (const value of ['a * x', 'a & x', 'a && x', 'a - x', 'a + x', 'a -= x', 'a != x', 'a =~ x', 'a ? 1 : 2', 'a, x', 'a\n[x]', 'read x']) assert.equal(isUnseen('ruby', `File.${value}`), false, `File.${value}`)
    for (const code of ['open("|a")', 'open("#{x}")', 'open(" |a")', 'open("a" + x)', 'open(x)', 'IO.read("|a")', 'IO::read(x)']) assert.equal(isUnseen('ruby', code), true, code)
    for (const code of ['open("a")', "open('a', 'r')", 'File.open(x)', 'IO.read("a")', 'IO::read("a", 1)']) assert.equal(isUnseen('ruby', code), false, code)
    for (const code of ['$x->a', '$x-> a', '$h{a}', 'a => 1', 'print F']) assert.equal(isUnseen('perl', code), false, code)
    for (const code of ['x$a(1)', 'x@a(1)', 'x$.a (1)']) assert.equal(isUnseen('R', code), true, code)
    for (const code of ['x$a', 'x@a', 'print(1)']) assert.equal(isUnseen('R', code), false, code)
  })

  it('is asked of the language that runs the code', () => {
    const codes = [['python', 'from os import *'], ['ruby', 'a.b "C"'], ['perl', 'utime 1'], ['R', '"a"("C")']] as const
    for (const [language, code] of codes) {
      assert.equal(callsUnseen(code, code, new Set([language]), new Set()), true, language)
      assert.equal(callsUnseen(code, code, new Set(['node', undefined]), new Set()), false, language)
    }
  })

  it('is found in a time that grows with the length', () => {
    for (const part of ['.a', '.a ', '. ', 'a ', 'open(', 'open("', 'IO', 'IO . a', 'reduce(', 'reduce([ ', '" (', '$a ', '$ ', 'import ', 'a => ', '- > ']) {
      for (const language of ['python', 'ruby', 'perl', 'R'] as const) {
        const code = part.repeat(Math.floor(100_000 / part.length))
        const from = performance.now()
        callsUnseen(code, code, new Set([language]), new Set(['a']))
        assert.ok(performance.now() - from < 2_000, `${language}: ${part}`)
      }
    }
  })
})
