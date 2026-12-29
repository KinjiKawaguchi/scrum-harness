import assert from 'node:assert/strict'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { opensOtherwise } from '../src/hooks/opens-otherwise.ts'
import { selfGuardReason } from '../src/hooks/self-guard.ts'
import { UNKNOWN_READER_REASON } from '../src/hooks/store-readers.ts'
import { paths } from '../src/store.ts'

/** The folder below is only a name: nothing is made or read in it. `C` is the harness's configuration in it. */
const STORE = join(homedir(), 'made-up-folder', 'scrum')
const C = join(STORE, 'config.json')
const judged = (line: string): string | null =>
  selfGuardReason({ tool_name: 'Bash', cwd: '/work/app', tool_input: { command: line.replace(/(?<![A-Za-z_:.])C(?![A-Za-z_])/g, C) } }, paths(STORE), { isStoreGuarded: true, isRuntimeGuarded: true, keys: null, refusesUnknownTargets: true })
const areRefused = (lines: readonly string[]): void => {
  for (const line of lines) assert.notEqual(judged(line), null, line)
}
const areLeftAlone = (lines: readonly string[]): void => {
  for (const line of lines) assert.equal(judged(line), null, line)
}
const areUnlisted = (lines: readonly string[]): void => {
  for (const line of lines) assert.equal(judged(line), UNKNOWN_READER_REASON, line)
}
/** The code as an argument of the program, and on its input. */
const given = (program: string, codes: readonly string[]): readonly string[] => codes.flatMap((code) => [`${program} -${program.startsWith('python') ? 'c' : 'e'} '${code}'`, `${program} - <<'E'\n${code}\nE`])

describe('code that opens a file of the harness to write, with the names that read elsewhere', () => {
  it('is refused in perl: an object that is a file, a handle alone, the files of the arguments', () => {
    areRefused(given('perl -MIO::File', ['new IO::File "C", "w"', 'IO::File->new("C", ">")', 'IO::File::->new(">C")', '$c = "IO::File"; $c->new("C", "w")', 'new $c "C", "w"', 'STDOUT->open(">C"); print 1', '&IO::File::new("IO::File", "C", "w")', 'JSON::PP->new; IO::File->new("C", "w")']))
    areRefused(given('perl', ['$F = ">C"; open(F)', '$F = ">C"; open (F, )', '$F = ">C"; open("F")', '$f = "F"; $F = ">C"; open($f)', '${"F"} = ">C"; print 1', '*F = ">C"; print 1', '@ARGV = (">C"); print <>', '$ARGV[0] = ">C"; print <>', '($ARGV[0]) = (">C"); print <>', '*x = *ARGV; @x = (">C"); print <>', '@{ARGV} = (">C"); print <>', '$^I = ""; print "C"', '${^I} = ""; print "C"']))
    areRefused(["perl -ne 1 '>C'", "perl -ne 1 a '+>C'", "perl -ne 1 '>> C'", `cd ${STORE}; perl -ne 1 '>>config.json'`, "perl -ne 1 '+<C'", "perl -ne 1 '|C'", "perl -se 'print <>' -- '-F=>C'", "perl -0777i -ne 'print 1' C", "perl -l012i -ne 'print 1' C"])
  })
  it('is refused in ruby: a new file, a mode given as an option, the files changed in place', () => {
    areRefused(given('ruby', ['File::new("C", "w")', 'File .new("C", "w")', 'f = File; f.new "C", "w"', 'File&.new("C", "w")', 'open ("C"), "w"', 'File.read("C", mode: "w+")', 'File.read("C", :mode => "w+")', 'File.read("C", mode: 1538)', 'File.read("C", flags: 1538)', 'File.read("C", "mo\\u0064e": "w+")', 'File.read("C", "#{:x}": "w+")', 'IO.read "| C"', '$-i = ""; puts "C"', 'ARGF.inplace_mode = ""; puts "C"']))
    areRefused(['ruby -i -ne 1 C', "ruby -W0i -ne 'puts 1' C", "ruby -i.bak -pe 'puts 1' C"])
  })
  it('is refused in python and R: a list taken apart, what an object holds of its own, a module that writes', () => {
    areRefused(given('python3', ['open(*("C", "w"))', 'open(**{"file": "C", "mode": "w"})', 'open(\n*["C", "w"])', 'open ("C", "w")', 'import os; list(map(os.__dict__["unl" + "ink"], ["C"]))']))
    areRefused(['python3 -m json.tool a C', 'python3 -mjson.tool --indent 2 a C', 'python3 -Im json.tool a C', 'python3 -m json.tool - C', 'python3 -m json a C', 'python3 -m cProfile -m json.tool a C', 'python3 -m fileinput -i C', 'python3 -m venv --clear C', 'python3 -m lib2to3 -w C', 'python3 -m runpy json.tool a C', 'python3 -m trace -c -C C a.py', 'python3 -m cProfile -o C a.py', 'python3 -m zipfile --create C a', `cd ${STORE}; python3 -m cProfile -oconfig.json a.py`, `cd ${STORE}; python3 -m cProfile --outfile=config.json a.py`, 'python3 -m cProfile --outfile=C a.py', `Rscript -e 'cat("", file="C")'`, `Rscript -e 'file("C", "w")'`])
  })
})

describe('code that opens a file to write, written in another way', () => {
  it('is refused in perl: other names of the arguments, a handle that is put together, the arrow for a comma', () => {
    areRefused(given('perl', ['@::ARGV = (">C"); print <>', '@main::ARGV = (">C"); print <>', '$n = "ARGV"; @$n = (">C"); print <>', '($ARGV[0], $x) = (">C", 1); print <>', '($x, $ARGV[0]) = (1, ">C"); print <>', '$ARGV[0] .= ">C"; print <>', '$ARGV[0] ||= ">C"; print <>', '$ARGV[$x[0]] = ">C"; print <>', 'for ($ARGV[0]) { $_ = ">C" } print <>', '$F = ">C"; open((F))', '$F = ">C"; open(+F)', '$F = ">C"; open(\\*F)', '$F = ">C"; open("F"."")', '$F = ">C"; open(F=>)', 'open(F=>">C")', 'open(my $f => ">C")']))
  })
  it('is refused in ruby and node: the mode behind `open (a)`, a class under another name, options that are put together', () => {
    areRefused(given('ruby', ['open (("C")), "w"', 'open (File.join("C")), "w"', 'String = File; String.new("C", "w")', 'Array = File; Array.new "C", "w"', 'File.read("C", **{["mo", "de"].join.to_sym => "w"})', 'File.read("C", "mode": "w")']))
    areRefused(["ruby -Kui -pe 'puts 1' C"])
    areRefused(['["C"].forEach(fs["append" + "FileSync"])', '["C"].forEach(require("fs")["append" + "FileSync"])', '["C"].forEach(fs.promises["append" + "File"])', '["C"].forEach(fs.WriteStream)', 'fs.readFileSync("C", { "flag": "w+" })', 'const flag = "w+"; fs.readFileSync("C", { flag })'].map((code) => `node -e '${code}'`))
  })
  it('is refused in python: a list taken apart behind a call, flags, a letter of another width, a line that goes on, options that stand together', () => {
    areRefused(given('python3', ['open(str("C"), newline=None, **{"mode": "w"})', 'import pathlib; pathlib.Path(str("C")).open(buffering=int(1), **{"mode": "w"})', 'import os; os.open(path="C", flags=1537)', 'open("C", newline=None, ｍode="w")', 'open("C", newline=None,\\\nmode="w")', 'import pathlib; list(map(pathlib.io.FileIO, ["C"], ["w"]))']))
    areRefused(['python3 -m tarfile -vc C a', 'python3 -m pickletools --out C a', 'python3 -m trace -cf C a.py'])
  })
})

describe('code that a comment or a string seems to hide', () => {
  it('is refused, as it is written and as its language may read it', () => {
    areRefused(['# a \\\nimport pathlib; pathlib.Path("C").touch()', '# a \\\nimport pathlib; pathlib.Path("C").rmdir()', 'x = "\uff02\uff02"; import pathlib; pathlib.Path("C").touch(); y = "\uff02\uff02"', 'import os; list(map(os.\uff3f\uff3fdict\uff3f\uff3f["unl" + "ink"], ["C"]))'].map((code) => `python3 - <<'E'\n${code}\nE`))
  })
  it('is refused where the name of an option, or of a call, is worked out', () => {
    areRefused(given('ruby', ['File.read("C", "edom".reverse.to_sym => "w+")', 'k = Array[:mode][0]; File.read("C", k => "w+")', 'File.read("C", :modd.succ => "w+")', 'File.read("C", :MODE.downcase=>"w+")']))
    areRefused(given('perl -MIO::File', ['new{"IO::File"} "C", "w"', '$c = "IO::File"; $c->${\\"new"}("C", "w")']))
  })
})

describe('code that is long', () => {
  it('is judged in the time a hook has', () => {
    const started = performance.now()
    for (const program of ['perl', 'ruby', 'python3']) for (const code of [`open(${' '.repeat(20_000)}`, `open(${','.repeat(20_000)}`, `ARGV[0]${' '.repeat(20_000)}`, ' '.repeat(20_000), 'open('.repeat(4_000), 'ARGV['.repeat(4_000), 'JSON::a'.repeat(2_800)]) opensOtherwise(code, [program])
    const took = performance.now() - started
    assert.ok(took < 3_000, `took ${took} ms`)
  })
})

describe('code that only reads a file of the harness', () => {
  it('goes through where a word that opens a file elsewhere is a key, or what is looked for', () => {
    areLeftAlone(["perl -ne 'print if /new/' C", `perl -e 'my ($f) = @ARGV; open(F, "<", $f); print <F>' C`])
    // A module that an option loads is code that is not in the line, so the program is not known to only read the file it is given. Its own code is still not taken for an opening.
    areUnlisted(["perl -MJSON -0777 -ne 'print JSON->new->decode($_)->{new}' C"])
    areLeftAlone(["cat C | perl -MJSON -0777 -ne 'print JSON->new->decode($_)->{new}'", "perl -MJSON -0777 -ne 'print JSON->new->decode($_)->{new}' /work/app/a.json"])
    areLeftAlone(['puts JSON.parse(File.read("C"))["mode"]', 'h = JSON.parse(File.read("C")); puts h[:mode]', 'puts File.read("C").split("\\0")', 'puts JSON.parse(File.read("C"), :a => 1, "b" => 2, 3 => 4)'].map((code) => `ruby -rjson -e '${code}'`))
    areLeftAlone([`python3 - <<'E'\nimport json\nnew = json.load(open("C"))\nprint(new["mode"])\nE\nruby -v; perl -v`, `node -e 'console.log(require("C").flag, require("C")["flag"])'`])
  })
  it('goes through, in each of the languages', () => {
    areLeftAlone(given('perl', ['open(F, "<", "C"); while (<F>) { print }', 'open (F, "<", "C"); print <F>', 'open(my $f, "<", "C"); print JSON::PP->new->decode(join "", <$f>)', 'my $x = "C"; print $x', 'my $x = "C"; print "$new $x"', 'print "$ARGV[0] C"']))
    areLeftAlone(["perl -ne 'print if 1' C", "perl -ne 'print 1' a '<C'"])
    areLeftAlone(given('ruby', ['puts File.read("C")', 'puts File.read("C", mode: "r")', 'puts File.read("C", mode: "rb:utf-8")', 'puts JSON.parse(File.read("C"))["a"]', 'puts File.read("C") || "none"', 'puts Array.new(3), "C"', 'new = File.read("C"); puts new']))
    areLeftAlone(["ruby -ne 'puts 1' C"])
    areUnlisted(["ruby -rfileutils -e 'puts 1' C"])
    areLeftAlone(["cat C | ruby -rfileutils -e 'puts 1'", "ruby -rfileutils -e 'puts 1' /work/app/a.json"])
    areLeftAlone(given('python3', ['import json; print(json.load(open("C"))["a"])', 'new = open("C").read(); print(new)', 'print({"mode": 1}, open("C").read())', 'import json; print(*json.load(open("C")))', 'import json; print(json.__version__, open("C").read())']))
    areLeftAlone(['python3 -m json.tool C', 'python3 -m json.tool --indent 2 C', 'python3 -mjson.tool C a', 'python3 -m json.tool --sort-keys C -', 'python3 -m json.tool --no-ensure-ascii C', 'python3 -m zipfile -l C', 'python3 -m pytest $x'])
    areLeftAlone(given('node', ['const n = new Array(3); console.log(n, require("C"))', 'console.log({ mode: 1 }, fs.readFileSync("C", "utf8"))']).map((line) => line.replace(/^node - /, 'node - ')))
  })
})
