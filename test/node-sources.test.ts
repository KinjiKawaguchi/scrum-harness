import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { isMerelyRead } from '../src/hooks/code-reads.ts'
import { takesFromOtherSources } from '../src/hooks/node-sources.ts'

/** Code whose texts are emptied by hand: every one here is in double quotes and holds none. */
const takes = (code: string): boolean => takesFromOtherSources(code, code.replace(/"[^"]*"/g, '""'))
const areFound = (codes: readonly string[]): void => {
  for (const code of codes) assert.equal(takes(code), true, code)
}
const areFine = (codes: readonly string[]): void => {
  for (const code of codes) assert.equal(takes(code), false, code)
}

describe('where code of node takes a function from', () => {
  it('is another module of node than the ones that read', () => {
    areFound(['require("vm")', 'require("node:vm")', 'require("node:test")', 'require ( "http" )', 'import { a } from "http"', 'import a from "node:http"', 'import "http"', 'export { a } from "http"', 'require("bun:a")', 'require("bun")', 'import a from "data:b"', 'require("fs", a)', 'require()'])
    areFine(['require("fs")', 'require("node:fs/promises")', 'require("path").join("a")', 'import { a } from "node:path"', 'import a from "yaml"', 'require("@acme/app")', 'require("./a.json")', 'require("/a/b.js")', 'a.require("vm")', 'a.from("vm")', 'const s = "from here"'])
  })
  it('is a module by a name that does not stand there, and no file of data', () => {
    areFound(['require(a)', 'require(a ? "b" : "c.json")', 'require(a || "c.json")', 'require("a" + b)', 'require("v" + "m")', 'const a = require; a("b")', 'a(require)', 'import("a")', 'import ("a")'])
    areFine(['require(a + "/b.json")', 'require(a.join(b, "c.json"))', 'a.require', 'a.require(b)'])
  })
  it('is a part of the process that does more than tell', () => {
    areFound(['process.binding("fs")', 'process.mainModule', 'process["env"]', 'process', 'const a = process', 'const { binding } = process', 'const { env, binding } = process', 'const { env: a } = process', 'const { env } = process.a', 'process.environment', 'process?.binding("a")', 'process.kill(1)', 'process.dlopen(a)'])
    areFine(['process.env.A', 'process.argv[1]', 'process.argv.slice(2)', 'process.stdout.write("a")', 'process.stdin.on("a", b)', 'process.exit(0)', 'process.exitCode = 1', 'process?.env', 'process . env', 'const { env } = process', 'const { env, argv } = process;', 'a.process', 'process.pid + process.ppid', 'process.version + process.versions.a'])
  })
  it('is the object of the whole program, what makes a function, or a call without a name', () => {
    areFound(['this.a', 'a(this)', 'with (a) { b() }', 'with(a) b()', 'a.constructor("b")', 'a["constructor"]("b")', "a['constructor']", 'a.__proto__', 'a["__proto__"]', 'a?.("b")', 'a ?. ("b")', '(function () { a }("b"))', 'a = { b } ("c")'])
    areFine(['a.this', 'const s = "this"', 'a.with("b")', 'const s = "the constructor of a"', 'a?.b("c")', 'a?.[0]', 'if (a) { b }\nc("d")', 'thisOne.a', '$this', '(() => { a })("b")', '(async () => { a })()'])
  })
  it('counts as found where the modules stand in one another more often than there is time to read', () => {
    assert.equal(takes('require('.repeat(3_000)), true)
  })
  it('counts in the judgment of whole code', () => {
    const isRead = (code: string): boolean => isMerelyRead(code, ['node'])
    assert.equal(isRead('console.log(require("fs").readFileSync("a", "utf8"))'), true)
    assert.equal(isRead('console.log(require("vm"))'), false)
    assert.equal(isRead('console.log(process.binding)'), false)
    assert.equal(isRead('console.log(process.env.A)'), true)
  })
})
