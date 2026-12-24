import assert from 'node:assert/strict'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { isMerelyRead } from '../src/hooks/code-reads.ts'
import { selfGuardReason } from '../src/hooks/self-guard.ts'
import { worksOutNames } from '../src/hooks/worked-out-names.ts'
import { paths } from '../src/store.ts'

/** The folder below is only a name: nothing is made or read in it. `@` is the harness's configuration in it. */
const STORE = join(homedir(), 'made-up-folder', 'scrum')
const C = join(STORE, 'config.json')
const OPTION: Readonly<Record<string, string>> = { python3: '-c', node: '-e', bun: '-e', perl: '-e', php: '-r' }
const judged = (command: string): string | null =>
  selfGuardReason({ tool_name: 'Bash', cwd: '/work/app', tool_input: { command: command.replaceAll('@C', C) } }, paths(STORE), { isStoreGuarded: true, isRuntimeGuarded: true, keys: null, refusesUnknownTargets: true })
/** The code as an argument of the program, and on its input. */
const given = (program: string, code: string): readonly string[] => [`${program} ${OPTION[program]} '${code}'`, `${program} - <<'E'\n${code}\nE`]
const areRefused = (program: string, codes: readonly string[]): void => {
  for (const line of codes.flatMap((code) => given(program, code))) assert.notEqual(judged(line), null, line)
}
const areLeftAlone = (program: string, codes: readonly string[]): void => {
  for (const line of codes.flatMap((code) => given(program, code))) assert.equal(judged(line), null, line)
}

describe('code that reaches a change of a file of the harness by a name that is not called', () => {
  it('is refused in python: a function that is handed on, or given another name', () => {
    areRefused('python3', ['import os; list(map(os.mkfifo, ["@C"]))', 'import os; max(["@C"], key=os . mkfifo)', 'from pathlib import Path; list(map(Path.touch, [Path("@C")]))', 'import os; get = os.mkfifo; get("@C")', 'import os; x1 = os; list(map(x1.mkfifo, ["@C"]))', 'import os\nprint(list(map(os.\nmkfifo, ["@C"])))'])
  })
  it('is refused in node: a way to open that is put together, or that does not show', () => {
    areRefused('node', ['fs.readFileSync("@C", { ["fl" + "ag"]: "w+" })', 'fs.readFileSync("@C", { "fl\\u0061g": "w+" })', 'fs.readFileSync("@C", { encoding: "utf8", ...o })', 'fs.readFileSync("@C", process.env)', 'const o = {}; o[process.argv[1]] = "w+"; fs.readFileSync("@C", o)', 'const o = "a"; fs.readFile("@C", o.b, console.log)', 'let o = "a"; o = process.env; fs.readFileSync("@C", o)', 'fs.readFileSync(...process.argv, "@C")', 'fs.readFileSync(..."@C", "a")', 'Object.entries(process.env).reduce((e, env) => fs.readFileSync("@C", env), 1)', '[1, process.env].reduce((e, path) => fs.readFileSync("@C", path))', 'const env = "a"; Object.entries(process.env).reduce((e, env) => fs.readFileSync("@C", env), 1)', '[process.env].reduce(fs.readFileSync, "@C")', 'const { readFileSync } = fs; [process.env].reduce(readFileSync, "@C")'])
    areRefused('bun', ['fs.readFileSync("@C", { ["fl" + "ag"]: "w+" })'])
  })
  it('is refused in node: the module of files taken for more than a call that reads, under any name', () => {
    areRefused('node', ['const k = process.argv[1]; const f = require("fs"); ["@C"].map(f[k])', 'const g = { ...fs }; ["@C"].map(g[process.argv[1]])', '["@C"].forEach(fs.mkdtempSync)', 'const { mkdtempSync } = require("fs"); ["@C"].forEach(mkdtempSync)', 'const { mkdtempSync } = fs; ["@C"].forEach(mkdtempSync)', 'const p = fs.promises; ["@C"].map(p[process.argv[1]])', 'const f = require("fs").promises; ["@C"].map(f[process.argv[1]])', 'const { promises: f } = require("node:fs"); ["@C"].map(f[process.argv[1]])', 'import f from "fs"; ["@C"].map(f[process.argv[1]])', 'import * as f from "fs/promises"; ["@C"].map(f[process.argv[1]])', '["@C"].map(Object.values(require("fs"))[3])', 'import f, { readFileSync } from "fs"; ["@C"].map(f[process.argv[1]])', 'import f, * as g from "fs"; ["@C"].map(g[process.argv[1]])', 'import f, * as g from "fs"; ["@C"].map(f[process.argv[1]])'])
  })
  it('is refused in node: a name, or a module, that is put together', () => {
    areRefused('node', ['const f = require("f" + "s"); ["@C"].map(Object.values(f)[0])', 'const m = "f" + "s"; const f = require(m); ["@C"].map(Object.values(f)[0])', 'const f = require("f\\u0073"); ["@C"].map(Object.values(f)[0])', 'const { ["mkd" + "tempSync"]: get } = process; ["@C"].map(get)', 'const o = process; ["@C"].map(o["bin".concat("ding")])', 'const o = process; const k = ["bin", "ding"].join(""); ["@C"].map(o[k])'])
  })
  it('is refused in perl: a function or a variable by its name in a text', () => {
    areRefused('perl', ['&{"CORE::mk"."dir"}("@C")', '$f = "CORE::mk"."dir"; print & $f("@C")', '(\\&{"CORE::mk"."dir"})->("@C")', '$n = "AR" . "GV"; @$n = (">@C"); print <>', '$n = "AR" . "GV"; @{$n} = (">@C"); print <>', '$n = "AR" . "GV"; $n->[0] = ">@C"; print <>', '$n = "AR" . "GV"; ($$n[0]) = (">@C"); print <>', '$n = "AR" . "GV"; for (@$n) { $_ = ">@C" } print <>', '$n = "AR" . "GV"; for my $file (@$n) { $file = ">@C" } print <>', '$n = "a/b"; $$n = ">@C"; open("a/b")', '$::{"a/b"} = \\">@C"; open("a/b")', '$n = "main::"; $n->{"a/b"} = \\">@C"; open("a/b")', '$x = "utime"; $x->(1, 1, "@C")', '$x = "utime"; &$x(1, 1, "@C")', '$x = "utime"; $x->&*("@C")', '$f = "IO::File"; $m = "new"; $f->$m("@C", "w")', '$SIG{__WARN__} = "utime"; print "@C"', '$SIG{"__WARN__"} = "utime"; print "@C"', '$m = "utime"; print "@C"->$m'])
  })
  it('is refused in php: a function by the name that a text, a variable or braces give', () => {
    areRefused('php', ['print "touch"("@C");', '$f = "to"."uch"; $f("@C");', '$print = "touch"; $print("@C");', '$x->{"touch"}("@C");', '${"x"} = 1; print "@C";', '$b = json_decode("[]"); new $b->file("@C", "w");', '$b = json_decode("[]"); new ($b->file)("@C", "w");', '$b = json_decode("[]"); $b::file("@C");', '$b = "file"; print::$b("@C");'])
  })
})

describe('code that only reads a file of the harness, by names of its own', () => {
  it('goes through in python', () => {
    areLeftAlone('python3', ['import json, sys; print(json.load(open("@C"))["a"], file=sys.stderr)', 'from pathlib import Path; p = Path("@C"); print(p.stem, p.parent.name, 1.e3)', 'import os, sys; print(os.path.exists("@C"), os.R_OK, sys.version_info.major)', 'import json\ntry:\n  print(json.load(open("@C")))\nexcept (json.JSONDecodeError) as e:\n  print(e.msg)', 'import json; print(max(json.load(open("@C")), key=str.lower), "os.mkfifo")'])
  })
  it('goes through in node', () => {
    areLeftAlone('node', ['const fs = require("fs"); console.log(JSON.parse(fs.readFileSync("@C", "utf8")).a)', 'const f = require("fs"); console.log(f.readFileSync("@C", { encoding: "utf8" }))', 'const { readFileSync, existsSync } = require("node:fs"); console.log(readFileSync("@C"))', 'const enc = "utf8"; console.log(fs.readFileSync("@C", enc))', 'const { readFileSync } = fs; console.log(readFileSync("@C"))', 'fs.readFile("@C", "utf8", (e, d) => console.log(d))', 'fs.readFile("@C", (e, d) => console.log(d))', 'require("fs").promises.readFile("@C", "utf8")', 'const fs = require("fs").promises; fs.readFile("@C")', 'const { promises: fs } = require("fs"); fs.readFile("@C")', 'import { readFileSync } from "node:fs"\nconsole.log(readFileSync("@C", "utf8"))', 'import * as fs from "fs"\nconsole.log(fs.readFileSync("@C"))', 'const c = require("@C"); const k = "a" + "b"; for (const n of Object.keys(c)) console.log(c[n], c["a-b"], c.a[1 + 1], k)', 'const c = require(process.env.HOME + "/config.json"); console.log(c, c.fs)', 'console.log(require("@C").a + "x", [1, "a" + "b"])'])
  })
  it('goes through in perl and php', () => {
    areLeftAlone('perl', ['open(F, "<", "@C"); while (<F>) { print if $_ && 1 }', 'open(F, "<", "@C"); while (<F>) { $_ .= "x"; print }', 'open(F, "<", "@C"); my @m = <F>; my $n = [@m]; print $m[0], $$n[0], $n->[1], @$n, $n->$#*, $n->$*', 'open(F, "<", "@C"); my $n = JSON::PP->new->decode(join "", <F>); my @m = @$n; print $_ == 1 for @m'])
    areLeftAlone('php', ['echo file_get_contents("@C");', 'print json_encode(json_decode(file_get_contents("@C")));'])
  })
  it('is judged by the rules of the language that runs it', () => {
    assert.equal(isMerelyRead('print(os.mkfifo)', ['python3']), false)
    assert.equal(isMerelyRead('print(json.load)', ['python3']), true)
    assert.equal(isMerelyRead('const c = 1; console.log(c.mkfifo)', ['node']), true)
  })
})

describe('long code', () => {
  it('counts a name in brackets that is too long to read as put together', () => {
    const nameOf = (count: number): string => `const o = [1]; console.log([1].map(o[${'1 + '.repeat(count)}2]))`
    assert.equal(isMerelyRead(nameOf(1), ['node']), true)
    assert.equal(isMerelyRead(nameOf(300), ['node']), false)
  })
  it('counts as put together where values stand in one another more often than there is time to read', () => {
    const code = `x[a]; ${'a=('.repeat(3_000)}`
    assert.equal(worksOutNames(code, code, new Set(['node']), new Set()), true)
  })
  it('is judged in the time a hook has', () => {
    const started = performance.now()
    const parts = ['a.b', '@$n[', '$n->[', '&{', '{a:', 'x["a"+', 'fs.', 'require("fs")', 'readFile(', 'a = "b" + ', '(@$n,', 'for $x (@', '$a = ', '{promises:', 'import f from ']
    for (const program of ['python3', 'node', 'perl', 'php']) for (const part of parts) isMerelyRead(part.repeat(Math.floor(16_000 / part.length)), [program])
    const took = performance.now() - started
    assert.ok(took < 15_000, `took ${took} ms`)
  })
})
