import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { isMerelyRead } from '../src/hooks/code-reads.ts'
import type { Language } from '../src/hooks/opens-otherwise.ts'
import { callsWhatItSets } from '../src/hooks/set-names.ts'

const WORDS = new Set(['read', 'get', 'load', 'len', 'str', 'open'])
const calls = (language: Language, code: string): boolean => callsWhatItSets(code, new Set([language]), WORDS)
const areFound = (language: Language, codes: readonly string[]): void => {
  for (const code of codes) assert.equal(calls(language, code), true, `${language}: ${code}`)
}
const areFine = (language: Language, codes: readonly string[]): void => {
  for (const code of codes) assert.equal(calls(language, code), false, `${language}: ${code}`)
}

describe('a name of what reads that the code sets and then calls', () => {
  it('is found where it is assigned', () => {
    areFound('node', ['const read = a.b; read("")', 'read = a; read ("")', 'let a = 1, read = b; read("")', 'let get; get ||= a; get("")', 'const [a, read] = b; read("")', '[read] = a; read("")', 'const { read } = a; read("")', 'const { a: read } = b; read("")', 'const { a: { b: read } } = c; read("")', 'const { read = a } = b; read("")', 'const { a: read } = require(""); read("")', 'const { read } = require("").b; read("")', 'const { read } = require("") || a; read("")', 'a.read = b; read("")', 'a.read ||= b; read("")', 'a = read = b; read("")', 'a.read += b; read("")', 'a.read ??= b; read("")', 'read = (a); read("")', 'read = (a) + b; read("")', 'const read = async; read("")', 'const read = a; new read("")', 'const read = function () { return a }(); read("")', 'read = a => b, read = c; read("")', '{ const read = a }\nread("")'])
    areFound('python', ['read = a.b\nread("")', 'a, read = b, c\nread("")', '(read := a); read("")', 'read: a = b\nread("")', 'read = a = b\nread("")', 'a = read = b\nread("")', 'read, a = lambda: 1, 2\nread("")', 'a[0], read = b\nread("")', '[read] = a\nread("")', 'if a: read = b\nread("")', 'if a[1:2]: read = b\nread("")', 'else: read = b\nread("")', 'if a: b, read = c\nread("")', 'a(b, (read := c)); read("")', 'if read := a: read("")'])
    areFound('ruby', ['read = a\nread("")', 'a, read = b\nread("")'])
  })
  it('is found where a function, a loop, an import or a failure gives it', () => {
    areFound('node', ['a.map((read) => read(""))', 'a.map(read => read(""))', 'a.map(({ b: read }) => read(""))', 'a.map((b, read = c) => read(""))', 'function a(read) { read("") }', 'a(function (read) { read("") })', 'const a = { b(read) { read("") } }', 'for (const read of a) read("")', 'for (const [b, read] of a) read("")', 'try { a } catch (read) { read("") }', 'import { a as read } from ""; read("")', 'import * as read from ""; read("")', 'class read { }\nnew read("")'])
    areFound('python', ['def a(read): read("")', 'def a(b, *read): read("")', 'def a(b, read=c): read("")', 'def a(read: b): read("")', 'a(lambda read: read(""))', 'a(lambda b, read: read(""))', 'for read in a: read("")', 'for b, read in a: read("")', '[read("") for read in a]', 'with a as read: read("")', 'with a as (b, read): read("")', 'import a as read\nread("")', 'class read(a): pass\nread("")'])
    areFound('ruby', ['a { |read| read("") }', 'a { |b, read| read("") }'])
  })
  it('is found in R: by its arrows, by a loop, and as what a function is given', () => {
    areFound('R', ['read <- a; read("")', 'read <<- a; read("")', 'read = a; read("")', 'a -> read; read("")', 'a ->> read; read("")', 'for (read in a) read("")', 'a(b, function(read) read(""))', 'a(b, \\(read) read(""))', 'function(a, read = b) read("")'])
    areFine('R', ['a <- read(""); str(a)', 'load <- function(a) a; load("")', 'load <- \\(a) a; load("")', 'a == str; str(b)', 'a.str <- b; str(c)', 'function(a) str(a)'])
  })
  it('is fine where it is a function that the code writes out, or a part of a module by its own name', () => {
    areFine('node', ['const load = (a) => a; load("")', 'const load = a => a; load("")', 'const load = async (a) => a; load("")', 'const load = async a => a; load("")', 'const load = (a, b = c()) => a; load("")', 'function load(a) { return a }\nload("")', 'const { open, read } = require(""); read("")', 'const { read } = require("").promises; read("")', 'const { read } = fs; read("")', 'let { read } = require(""), a = 1; read("")', 'import { read } from ""; read("")'])
    areFine('python', ['load = lambda a: a\nload("")', 'def load(a): return a\nload("")', 'from json import load\nload("")'])
    areFine('ruby', ['def load(a) a end\nload("")'])
  })
  it('is fine where the code only uses it beside something that it sets', () => {
    areFine('node', ['a = read("")', 'const read = a; b.read("")', 'const read = a; b(read)', 'a[len("")] = 1', 'a[b].c[len("")] = 1', 'if (len) { len("") }', 'while (len) { len("") }', 'a == len; len("")', 'a === len(""); len', 'a <= len; len("")', 'a = b ? len : c; len("")', 'len("")\na = 1', 'a(len); b = 1; len("")', 'class A { }\nread("")', '(a = len) => len("")', 'a = { b: len }; len("")', 'a.len.b = c; len("")'])
    areFine('python', ['a[str(b)] = 1\nstr(c)', 'a(str, b=1); str(c)', 'def a(b: str, c=str): return str(b)', 'print(a, key=len); len("")', 'a = lambda b: str(b)\nstr("")', 'for a in str(b): str(a)', 'a.read = b\nread("")', 'with open("") as a: open("")', 'a |= len(b) | len(c)', 'a: str = b\nstr(a)', 'a: get[str, open] = b\nstr(a)', 'a(b, str, c, d=1); str(e)', 'a(str)\nb(c=1)\nstr(d)'])
    areFine('ruby', ['a { |b| read(b) }', 'a = read("")'])
  })
  it('is not asked where a sign marks the variables, and where the language is not known', () => {
    areFine('perl', ['read = a; read("")'])
    areFine('php', ['read = a; read("")'])
    assert.equal(callsWhatItSets('read = a; read("")', new Set([undefined]), WORDS), false)
  })
  it('is asked when any of the languages is one with plain names', () => {
    assert.equal(callsWhatItSets('read = a; read("")', new Set([undefined, 'perl', 'python']), WORDS), true)
  })
  it('counts in the judgment of whole code', () => {
    assert.equal(isMerelyRead('import json\nload = json.load\nprint(load(open("a")))', ['python3']), false)
    assert.equal(isMerelyRead('import json\nload = lambda p: json.load(open(p))\nprint(load("a"))', ['python3']), true)
    assert.equal(isMerelyRead('import json\ndef load(p):\n    return json.load(open(p))\nprint(load("a"))', ['python3']), true)
  })
})
