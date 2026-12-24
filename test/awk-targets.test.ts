import assert from 'node:assert/strict'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { awkNamesByInput } from '../src/hooks/awk-targets.ts'
import { selfGuardReason } from '../src/hooks/self-guard.ts'
import { paths } from '../src/store.ts'

/** The folder below is only a name: nothing is made or read in it. `FILE` is a file of the harness in it. */
const STORE = join(homedir(), 'made-up-folder', 'scrum')
const judged = (command: string, file: string): string | null =>
  selfGuardReason({ tool_name: 'Bash', cwd: '/work/app', tool_input: { command: command.replaceAll('FILE', file) } }, paths(STORE), { isStoreGuarded: true, isRuntimeGuarded: true, keys: null, refusesUnknownTargets: true })
const GUARDED = [join(STORE, 'config.json'), join(STORE, 'talk/inbox/a')]

const BY_INPUT = [
  // A slash behind a number that ends in a point, behind a carriage return, and behind a line that goes on divides.
  '{ x = 5./2; print "x" > $1; x = 5./2 }', '{ x = 4\r/ 2; print "x" > $1; y = 4\r/ 2 }', '{ x = 4 \\\r\n / 2; print "x" > $1; y = 4 / 2 }', '{ x = 4 \\ \n / 2; print "x" > $1; y = 4 / 2 }', '{ x = 4 \\ # c\n / 2; print "x" > $1; y = 4 / 2 }', '{ y = $/"/; print "x" > $1; z = $/"/ }',
  // A set that one awk ends at another sign than the next awk does.
  '/[]/"]/ { print "x" > $1 } /"/', '/[^]/"]/ { print "x" > $1 } /"/', '/[[:alpha:]/"]/ { print "x" > $1 } /"/', '/[a[/"]/ { print "x" > $1 } /"/', '/["a-z]/ { print "x" > $1 }', '/[/ { print "x" > $1 } /]/',
  '{ print "x" >> $1 }', '{print>$1}', '{ printf("%s", "x") > $1 }', '{ print "x" > ($1) }', '{ f = $1; print "x" > f }', '{ print "x" > "" $1 }', '{ print "x" > "/tmp/" $1 }', '{ print "x",\n "y" > $1 }', '{ print ";" > $1 }', '{ print "}" > $1 }', '/"/ { print "x" > $1 } /"/', '{ print "a\\"b" > $1 }',
  '{ print "x" > "\\057tmp" }', '{ print "x" | $0 }', '{ print "x" |& $0 }', '{ print "x" | "tee " $1 }', '{ system($0) }', '{ system("touch " $1) }', '{ system ( $0 ) }', '{ $0 | getline }', '{ "touch " $1 | getline x }', '{ while (($0 | getline x) > 0) n++ }', '{ $0 |& getline }', '{ f = "system"; @f($0) }', '{ print "x" > $1; close($1) }', '{ x = 1; print("a")x > $1 }', '{ print /;/ > $1 }', '{ print (1) /;/ > $1 }', '{ x-- /"/; print "x" > $1; x-- /"/ }', `{ x = 4${'\t'.repeat(250)}/ 2; print "x" > $1; y = 4${'\t'.repeat(250)}/ 2 }`, `{ x = 4${'\\\n'.repeat(250)}/ 2; print "x" > $1; y = 4 / 2 }`, '/["]/ { print "x" > $1 } /["]/', '{ if (1) /"/; print "x" | $0 }', '{ if (1) /a=/; print "x" > $1; if (1) /=a/ }', `{ x = 4${' '.repeat(250)}/ 2; print "x" > $1; y = 4${' '.repeat(250)}/ 2 }`, '{ x = (1) / 2; print > $1; y = 4 / 2 }', '{ x = y++ / 2; print > $1; y = 4 / 2 }', '{ x = a[1] / 2; print "x" > $1; y = 4 / 2 }', '{ if (1) /"/; print $2,\n $1 > $1 }', 'function f() { return /"/ } { print > $1 } /"/', '{ if (0) x; else /"/; print > $1; if (0) x; else /"/ }', '{ do /"/; while (0); print > $1; do /"/; while (0) }', '{ if (1) /"/; system($0) }', '{ if (1) /"/; $0 | getline }', '{ if (1) /"/; f = $2; @f($0) }', '/\\/"/ { print > $1 } /"/', '{ x = "6" / 2; print "x" > $1; y = "6" / 2 }', '{ x = a[1] / 2; print "x" > $1; y = a[1] / 2 }', '{ x = 4 \\\n / 2; print "x" > $1; y = 4 / 2 }', '{ print /}/ > $1 }', '{ print "x", # ;\n $1 > $2 }', '{ print "x" > "a" \\\n $1 }', '/[/"]/ { print "x" > $1 } /"/', '/\\// { print "x" > $1 }', '$1 ~ /"/ { print "x" > $1 } $2 ~ /"/', '{ print /"/; print "x" > $1; print /"/ }', '{ if (1) /"/; print "x" > $1; if (1) /"/ }', '{ x++ /"/; print "x" > $1; x++ /"/ }', '{ if (0) exit /"/; print "x" > $1; if (0) exit /"/ }', '{ print "a\nb" > $1 }', '{ print $1 / 2 > $1 }', '/"/ { printf "x" > $1 } /"/', '/"/ { print "x",\n "y" > $1 } /"/', '/"/ { system($0) } /"/', '/"/ { $0 | getline } /"/', '/"/ { f = $2; @f($0) } /"/', '{ print "\\";" > $1 }', '{ print "a\\\n;" > $1 }', '{ $1 "" | getline }', '/\\(/ { print "x" > $1 }', '/\\)/ { print "x" > $1 }', '/\\(/ { print "x" > $1 } /\\)/', '{ # (\n print "x" > $1 }', '{ # "\n print "x" > $1 }',
]
const BY_TEXT = [
  '/[a-z]/ { print $1 " | " $2 }', '/^[0-9]+/ { print $1 > "/tmp/out" }', '{ gsub(/[ \\t]+/, "", $1); print $1 " > " $2 }', '{ sub(/^[^:"]*:/, ""); print | "sort -u" }', '/[[:alpha:]_]+/ { print $1 " > " $2 }', '/[\\]\\/]/ { print $1 | "sort" }',
  '{ print $1 }', '{ print $1 " -> " $2 }', '{ print $1 " | " $2 }', '$1 > 5 { print $2 }', '{ print ($1 > 5) }', '{ print ($1 > 5 ? "a" : "b"), $2 }', '{ if ($1 > 5) print $2 }', '{ print $1 > "/tmp/out" }', '{ print $1 >> "/tmp/out"; n++ }', '{ print $1 > "/dev/stderr" }', '{ print $1 | "sort" }', '{ print $1 | "sort -n" } END { close("sort -n") }',
  '{ system("date") }', '{ system( "date" ) }', '{ print ($1 / 2), ($2 / 3) }', '/"/ { print $1 } # (', '{ print $1 # > a\n }', '{ print $1 > "/tmp/a"; close("/tmp/a") }', '{ print $1 / 2; x = 4 / 2 }', '{ print $1 / 2 " > " x / 4 }', 'NR / 2 > 1 { print }', '{ gsub(/"/, ""); print "-> " $0 }', '{ gsub(/[()]/, ""); print $1 }', '{ gsub(/[/]/, ""); print $1 }', '{ n = split($0, a, /[;,]/); print n }', '{ print ($1) / 2 }', '{ print length / 2 }', '{ x = (1) / 2; print x > "out" }', '{ print $1 > "a"\n print "b" }', '{ print $1 |& "sort" }', '{ x = y++ / 2; print x > "out" }', '{ x = y-- / 2; print x > "out" }', 'BEGIN { "date" | getline d; print d }', 'BEGIN { while (("ls" | getline x) > 0) print x }', '{ x = "ls" | getline; print x }', '{ print a || b }', '/a>b/ { print }', '{ n += $1 } END { print n }', '{ while ((getline x < $1) > 0) print x }',
]

describe('awk that takes the name of what it writes or runs from its input', () => {
  it('is refused where the line names a file of the harness', () => {
    for (const code of BY_INPUT) for (const file of GUARDED) for (const line of [`echo FILE | awk '${code}'`, `gawk '${code}' <<< "FILE"`, `awk '${code}' <<'E'\nFILE\nE`, `printf '%s\\n' FILE | env awk -F, -- '${code}'`]) assert.notEqual(judged(line, file), null, line)
  })

  it('is refused where the line lists the folder of the harness', () => {
    for (const line of [`ls ${STORE}/* | awk '{ print "x" > $0 }'`, `cd ~/made-up-folder/scrum && ls | awk '{ print "x" > $0 }'`, `find ~/made-up-folder/scrum | mawk '{ print "x" > $0 }'`, `cd ~/made-up-folder; cd scrum && echo ${['config', 'json'].join('.')} | awk '{ print "x" > $0 }'`]) assert.notEqual(judged(line, ''), null, line)
    for (const line of [`ls ${STORE}/* | awk '{ print $1 }'`, `ls ~/made-up-folder/other | awk '{ print "x" > $0 }'`]) assert.equal(judged(line, ''), null, line)
  })

  it('goes through where the line names none', () => {
    for (const code of BY_INPUT.filter((one) => !/system|\||@/.test(one))) assert.equal(judged(`echo out.txt | awk '${code}'`, ''), null, code)
  })

  it('goes through where the code spells the name, or writes nothing', () => {
    for (const code of BY_TEXT) for (const file of GUARDED) assert.equal(judged(`cat FILE | awk '${code}'`, file), null, code)
  })

  it('is told from the code alone', () => {
    for (const code of BY_INPUT) assert.equal(awkNamesByInput(code), true, code)
    for (const code of BY_TEXT) assert.equal(awkNamesByInput(code), false, code)
  })

  it('takes no longer to tell than a hook has', () => {
    const before = process.cpuUsage()
    for (const part of ['print ', 'print > "" ', '(', '"', '/"', 'print | ', 'system( ', '"" | ', '" ', '|', '> ', '\\', '\n']) awkNamesByInput(part.repeat(Math.floor(30_000 / part.length)))
    const { user, system } = process.cpuUsage(before)
    assert.ok((user + system) / 1e6 < 6, `${(user + system) / 1e6} s`)
  })
})
