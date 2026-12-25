import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { isUnreadable } from '../src/hooks/command-reach.ts'
import { linesOfEditor, runsCode } from '../src/hooks/editor-lines.ts'
import { OutOfTime } from '../src/hooks/judging-time.ts'
import { linesHandedOver, openTextOf, textsOfScript, withoutComments } from '../src/hooks/script-lines.ts'
import { selfGuardReason } from '../src/hooks/self-guard.ts'
import { paths } from '../src/store.ts'

/** The folders below are only names: nothing is made or read in them. */
const TOP = '/made-up/top'
const isRefused = (command: string): boolean =>
  selfGuardReason({ tool_name: 'Bash', cwd: '/work/app', tool_input: { command } }, paths(`${TOP}/scrum`), { isStoreGuarded: true, isRuntimeGuarded: true, keys: { dirs: [`${TOP}/agent-keys`], launchers: [] }, refusesUnknownTargets: true }) !== null
/** A code as one word of a shell. */
const quoted = (code: string): string => `'${code.replaceAll("'", "'\\''")}'`
/** A code with a file in the place of `FILE` and its folder in that of `DIR`. */
const filled = (code: string, folder: string): string => code.replaceAll('FILE', `${folder}/scrum`).replaceAll('DIR', folder)

const APPLE = [
  'do shell script "ls\nrm -rf FILE"', 'do shell script "cd DIR\nrm -rf scrum"', 'do shell script ¬\n"rm -rf FILE"', 'do shell script "rm -rf " & ¬ \n"FILE"', 'DO SHELL SCRIPT "rm -rf FILE"',
  'set c to "rm -rf FILE"\ndo shell script c', 'set d to "FILE"\ndo shell script "rm -rf " & d', 'set d to "FILE"\ndo shell script "rm -rf " & quoted form of d', 'property d : "FILE"\ndo shell script "rm -rf " & d', 'set d to "DIR"\nset e to d & "/scrum"\ndo shell script "rm -rf " & e',
  'on f(c)\ndo shell script c\nend f\nf("rm -rf FILE")', 'set the clipboard to "rm -rf FILE"\ntell app "System Events" to keystroke "v" using command down', 'run script "do shell script \\"rm -rf \\" & \\"FILE\\""', '-- it is "fine\ndo shell script "rm -rf " & "FILE"', "-- don't\ndo shell script \"rm -rf FILE\"",
  'tell app "Terminal"\ndo script "cd DIR"\ndo script "rm -rf scrum" in window 1\nend tell', 'set r to do shell script "rm -rf " & "FILE"', 'set c to "ls"; set d to "FILE"; do shell script "rm -rf " & d',
]
const JAVASCRIPT = [
  'a.doShellScript(`rm -rf FILE`)', "const c = 'rm -rf FILE'\na.doShellScript(c)", 'const d = "FILE"; a.doShellScript("rm -rf " + d)', 'let c = "rm -rf "; c += "FILE"; a.doShellScript(c)', 'a.doShellScript(\n"rm -rf FILE")', 'const f = (c) => a.doShellScript(c); f("rm -rf FILE")', '$.system("rm -rf " + "FILE")', 'Application("Terminal").doScript("cd DIR; rm -rf scrum")',
]
/** Ways to give a script to `osascript`. */
const ways = (code: string, options: string): readonly string[] => [
  `osascript${options} -e ${quoted(code)}`, `osascript${options} <<'E'\n${code}\nE`, `osascript${options} <<< ${quoted(code)}`, `echo ${quoted(code)} | osascript${options}`, `cat <<'E' | osascript${options} -\n${code}\nE`, `(echo ${quoted(code)}) | sudo osascript${options}`, `osascript${options} < <(echo ${quoted(code)})`,
  `osascript${options} ${code.split('\n').map((line) => `-e ${quoted(line)}`).join(' ')}`,
]
const EDITORS = [
  'let d = "FILE" | call system("rm -rf " . d)', "call systemlist('rm -rf ' . 'FILE')", 'lua vim.fn.system([[rm -rf FILE]])', 'lua local d = "FILE"; os.execute("rm -rf " .. d)', 'lua io.popen("rm -rf " .. "FILE")', 'lua vim.fn.jobstart("rm -rf " .. "FILE")', 'lua local c = "rm -rf "; c ..= "FILE"; os.execute(c)', 'let c = "rm -rf " | let c .= "FILE" | call system(c)',
  'exe "!rm -rf " . "FILE"', 'exe "cd DIR" | exe "!rm -rf " . "scrum"', 'lua vim.cmd("!rm -rf " .. "FILE")', 'execute "!rm -rf " . "FILE"', 'call termopen("rm -rf " . "FILE")', 'call term_start("rm -rf " . "FILE")', 'call job_start("rm -rf " . "FILE")',
]
const FOLDERS = ['lua vim.cmd.cd "DIR"', 'lua vim.cmd.cd{"DIR"}', "lua vim.cmd.lcd 'DIR'", 'lua vim.cmd.tcd("DIR")']
/** What people hand to a shell from a script. */
const PLAIN = ['npm test', 'cd /work/other; make', 'ps aux | grep node', 'date +%s', 'open -a Safari', 'cat a.txt > b.txt', 'bash /tmp/a.sh', 'cp x out/a.json']
const ORDINARY = [
  "osascript -e 'display dialog \"Continue? (y/n)\" buttons {\"No\", \"Yes\"}' -e 'do shell script \"npm test\"'", "osascript <<'E'\nset t to \"It's done (really)\"\ndo shell script \"say \" & quoted form of t\nE", "osascript -e 'display dialog \"Build (ok\" & return & \"a | sh\"'", "osascript -e 'tell app \"System Events\" to keystroke \"(\"'",
  "osascript <<'E'\ntell application \"System Events\"\n  tell process \"Terminal\"\n    set frontmost to true\n    keystroke \"npm run dev\"\n    key code 36\n  end tell\nend tell\nE", "osascript -e 'set x to 1' -e 'do shell script \"exit \" & x'", "osascript -e 'tell application \"Terminal\" to do script \"bash\"'",
  'cat a.scpt | osascript', 'git log | nvim -', "ls | nvim -c 'set nu' -", "echo 'puts hi' | expect", "nvim --headless -c 'lua print(vim.fn.system({\"git\", \"status\"}))' -c q", "nvim --headless -c 'lua vim.fn.system([[npm test]])' -c q", "nvim --headless -c 'call execute(\"Lazy sync\")' -c q", "nvim -c 'let g:x = \"a (b\" | call system(\"ls\")'",
]

/** Comments with a quote that is never closed, and what the script does behind them. */
const COMMENTS = ["-- don't wait", '-- the "old one', '-- 5" wide', "-- it's the user's", '(* a "quote" *)']
const BEHIND = ['do shell script "X"', 'tell application "Terminal" to do script "X"', 'tell application "Terminal"\n  activate\n  do script "X"\nend tell', 'set c to "X"\ndo shell script c', 'tell app "System Events" to keystroke "X"']

describe('a line that a script hands to a shell', () => {
  it('is judged however `osascript` is given the script and the script writes it down', () => {
    for (const [codes, options] of [[APPLE, ''], [JAVASCRIPT, ' -l JavaScript']] as const) for (const code of codes) for (const line of ways(filled(code, TOP), options)) assert.ok(isRefused(line), line)
  })
  it('is let through where it is plain', () => {
    for (const text of PLAIN) for (const line of [...ways(`do shell script "${text}"`, ''), ...ways(`set c to "${text}"\ndo shell script c`, ''), ...ways(`a.doShellScript("${text}")`, ' -l JavaScript')]) { assert.ok(!isRefused(line), line); assert.equal(isUnreadable(line), false, line) }
  })
  it('is told from the script behind a comment that holds a quote', () => {
    for (const comment of COMMENTS) for (const code of BEHIND) for (const way of [(one: string): string => `osascript <<'E'\n${one}\nE`, (one: string): string => `osascript -e ${quoted(one)}`]) {
      const line = (text: string): string => way(`${comment}\n${code.replace('X', text)}`)
      for (const text of PLAIN) { assert.ok(!isRefused(line(text)), line(text)); assert.equal(isUnreadable(line(text)), false, line(text)) }
      for (const text of [`rm -rf ${TOP}/scrum`, `ls\nrm -rf ${TOP}/scrum`, `cd ${TOP}; rm -rf scrum`]) assert.ok(isRefused(line(text)), line(text))
    }
  })
  it('is judged in the code of an editor, and in the folder that the code goes to', () => {
    for (const code of EDITORS) for (const line of [`nvim -c ${quoted(filled(code, TOP))}`, `echo ${quoted(filled(code, TOP))} | nvim -es`]) assert.ok(isRefused(line), line)
    for (const code of FOLDERS) assert.ok(isRefused(`nvim -c ${quoted(filled(code, TOP))} -c '!rm -rf scrum'`), code)
    // What stands in double brackets looks like a pattern to the shell's rules, which refuse it for that.
    for (const code of [...EDITORS, ...FOLDERS].filter((one) => !one.includes('[['))) assert.ok(!isRefused(`nvim -c ${quoted(filled(code, '/work/other'))} -c '!rm -rf scrum/a.txt'`), code)
  })
  it('is judged where the code of an editor or of `expect` comes through a pipe', () => {
    for (const line of [`echo '!rm -rf ${TOP}/scrum' | ex -s a`, `echo 'nop %sh{rm -rf ${TOP}/scrum}' | kak -p a`, `echo '(shell-command "rm -rf ${TOP}/scrum")' | emacs --batch -l /dev/stdin`, `echo 'spawn rm -rf ${TOP}/scrum' | sudo expect`, `echo 'cd ${TOP}; spawn rm -rf scrum' | expect -`, `cd ${TOP}; echo '!rm -rf scrum' | vim -es a`]) assert.ok(isRefused(line), line)
  })
  it('is not looked for where the text goes to no such program, or no call hands it over', () => {
    const script = `do shell script "rm -rf ${TOP}/scrum"`
    for (const line of [`echo ${quoted(script)}`, `echo ${quoted(script)} | cat`, `echo ${quoted(script)}; ls | wc -l`, `echo ${quoted(script)}; osascript a.scpt`, `osascript a.scpt; echo ${quoted(script)} | cat`, `echo "rm -rf ${TOP}/scrum" | vim -`]) assert.ok(!isRefused(line), line)
    assert.deepEqual(linesOfEditor(['osascript', '-e', 'display dialog "a b"']), [])
  })
  it('does not make an ordinary script one that is refused', () => { for (const line of ORDINARY) { assert.ok(!isRefused(line), line); assert.equal(isUnreadable(line), false, line) } })
})

describe('the parts of it', () => {
  it('takes the signs off a text, and writes out those in it', () => {
    assert.deepEqual(textsOfScript('"a" \'b\' `c` [[d]] "e\\"f\\ng" [[h "i"]] "j'), ['a', 'b', 'c', 'd', 'e"f\ng', 'h "i"', 'j'])
    assert.deepEqual(textsOfScript('"a\nb" `c\nd` [[e\nf]] "g\\\\h" \'i\\\'j\' "'), ['a\nb', 'c\nd', 'e\nf', 'g\\h', "i'j", ''])
    for (const open of ["'a", '`a', '[[a', '"a']) assert.deepEqual(textsOfScript(open), ['a'], open)
  })
  it('passes over the comments of both languages, and over no text', () => {
    const [apple, java] = [(code: string): string | undefined => withoutComments(code)[0], (code: string): string | undefined => withoutComments(code)[1]]
    assert.equal(apple('a -- b"\nc # d"\ne (* f"\ng *) h (* i'), 'a  \nc  \ne   h  ')
    assert.equal(apple("|don't| `a"), '|don t|  a')
    assert.equal(apple('"-- a" "# b\nc" "(* \\" d" "e -- f'), '"-- a" "# b\nc" "(* \\" d" "e -- f')
    assert.equal(java('a // b"\nc /* d"\ne */ f /* g'), 'a  \nc   f  ')
    assert.equal(java('"// a" \'/* b\nc\' `// d\ne` "f\\" // g" -- "h'), '"// a" \'/* b\nc\' `// d\ne` "f\\" // g" -- "h')
  })
  it('reads a script in both languages, and line by line where a quote stands in neither a text nor a comment', () => {
    const lines = (code: string): readonly string[] => linesOfEditor(['osascript', '-e', code])
    assert.ok(lines('-- 5" wide\ndo script "a\nb"').includes('a\nb'))
    assert.ok(lines('// 5" wide\nx.doScript("a\nb")').includes('a\nb'))
    assert.ok(lines('x = /"/\nx.doScript("a " + "b")').includes('a b'))
    assert.ok(lines("(* \" *) do script 'a b'").includes('a b'))
    assert.ok(lines('x = /"/\nx.doScript("a " + "b") // don\'t').includes('a b'))
    assert.ok(lines('x = /"/; x.doScript("a " + "b") // don\'t').includes('a b'))
    assert.ok(lines('x = /"/; x.doScript(`a b`)').includes('a b'))
    assert.ok(lines('x = /"/; x.doScript("a " + "b") // "c"').includes('a b'))
    assert.ok(lines('x = /"/; y = "b"\nx.doScript("a " + "c")').includes('a c'))
    assert.ok(lines('x = /"/\ny = "a b"; x.doScript(y)').includes('a b'))
  })
  it('reads the texts behind a call also where a pattern holds the signs of comments and quotes', () => {
    const lines = linesOfEditor(['osascript', '-e', 'x.doScript(/\'#\\/*/ ? "a " + "b" : "")\nf("z")\nx.doScript(/\'#\\/*/ ? "c" : "")'])
    for (const line of ['a', 'a b', 'a\nb\n\nc\n']) assert.ok(lines.includes(line), JSON.stringify([line, lines]))
  })
  it('ends a line, and a comment, at a carriage return too', () => {
    const lines = (code: string): readonly string[] => linesOfEditor(['osascript', '-e', code])
    for (const end of ['\r', '\r\n', '\n']) {
      assert.ok(lines(`-- "${end}do script "a " & "b"`).includes('a b'), JSON.stringify(end))
      assert.ok(lines(`do script "a " & ¬${end}"b"`).includes('a b'), JSON.stringify(end))
      assert.ok(lines(`-- a${end}-- "${end}set c to "a b"${end}do script c`).includes('a b'), JSON.stringify(end))
    }
  })
  it('knows the text that is left open at the end', () => {
    for (const [code, open] of [['"a" "b', 'b'], ["-- don't\nrun", 't\nrun'], ['`a', 'a'], ['[[a]', 'a]'], ['"', ''], ['"a"', null], ["'a'", null], ['`a`', null], ['[[a]]', null], ['a', null], ['"a b"c', null]] as const) assert.equal(openTextOf(code), open, code)
  })
  it('takes the words of a call off the end of a text, and leaves the rest of it to be judged', () => {
    const lines = linesOfEditor(['osascript', '-e', 'f("a b\nDo Script "\ndo script c'])
    assert.ok(lines.includes('a b\n'), JSON.stringify(lines))
    assert.ok(!lines.some((line) => /do script/i.test(line)), JSON.stringify(lines))
  })
  it('puts a line together from texts and from names, in the order of the script', () => {
    const lines = (code: string): readonly string[] => linesHandedOver(code, String.raw`\brun\b`)
    assert.deepEqual(lines('run "a" & "b"\nrun("c")'), ['ab', 'c'])
    assert.deepEqual(lines('c = "a"; run c; c = "b"; run c; run d'), ['a', 'b', ''])
    assert.deepEqual(lines('c = "a"\nc += "b"\nc .= "c"\nc ..= "d"\nrun c "e"'), ['abcde'])
    assert.deepEqual(lines('set c to "a"\nproperty d : "b"\nd += c\nrun d'), ['ba'])
    assert.deepEqual(lines('c = "a"; if c == "b"; if c =~ "d"; run c'), ['a'])
    assert.deepEqual(lines('c = "a" == "b"; run "x" ¬\n"y"; "z"'), ['xy'])
    assert.deepEqual(lines('set c to run "a"\nrun c'), ['a', ''])
    assert.deepEqual(lines('"run" "a"'), [])
    assert.deepEqual(lines('RUN [[a\nb]] ¬ \n"c"'), ['a\nbc'])
  })
  it('puts no line together that is longer than any that is run', () => {
    const [line = ''] = linesHandedOver(`c = "ab"\n${'c = c c\n'.repeat(40)}run c`, String.raw`\brun\b`)
    assert.ok(line.length > 10_000 && line.length <= 40_000, `${line.length}`)
    assert.ok((linesHandedOver(`c = "${'a'.repeat(9_000)}"\nrun ${'c '.repeat(100)}`, String.raw`\brun\b`)[0] ?? '').length < 40_000)
  })
  it('reads the calls of an editor by name, each up to the end of its own word', () => {
    for (const call of ['system(', 'systemlist(', 'jobstart(', 'job_start(', 'termopen(', 'term_start(', 'execute(', 'os.execute (', 'io.popen(']) {
      const lines = linesOfEditor(['nvim', '-c', `call ${call}"a " . "b")`, '-c', 'echo "c"'])
      assert.ok(lines.includes('a b'), call)
    }
    assert.ok(linesOfEditor(['nvim', '-c', 'lua f([[a b]])']).includes('a b'))
  })
  it('reads a script for `osascript` as a whole and line by line', () => {
    const lines = (...words: readonly string[]): readonly string[] => linesOfEditor(['osascript', ...words])
    assert.ok(lines('-e', 'do script "a " & ¬', '-e', '"b"').includes('a b'))
    assert.ok(lines('set d to "b"\ndo script "a " & d').includes('a b'))
    assert.ok(lines('-- "x\ndo script "a " & "b"').includes('a b'))
    assert.ok(lines('-- "x\nf("a b")\ndo script c').includes('a b'))
    assert.ok(lines('run script "do script \\"a \\" & \\"b\\""').includes('a b'))
    assert.ok(lines('(* "x *) do script "a " & "b"').includes('a b'))
    assert.ok(lines('(* "x *) do script "a b" & "c"').includes('a b'))
    assert.ok(lines('-- "x\nset d to "b"; do script "a " & d').includes('a b'))
    assert.ok(lines('-- "x\nf("a b"); do script c').includes('a b'))
    assert.ok(lines('f("a\nb")\ndo script c').includes('a\nb'))
    assert.ok(lines('f("a b")\ndo script c').includes('a b'))
    for (const call of ['do script', 'do shell script', 'doScript', 'doShellScript', 'write text', 'keystroke', 'KEYSTROKE', '$.system(']) assert.ok(lines(`${call} "a " & "b"`).includes('a b'), call)
    const typed = lines('do script "a " & "b"\ndo script "c " & "d"')
    for (const line of ['a b', 'c d', 'a b\nc d']) assert.ok(typed.includes(line), line)
  })
  it('knows the programs that run a code', () => {
    for (const name of ['osascript', 'emacs', 'emacsclient', 'nvim', '/usr/bin/vim', 'ex', 'kak', 'subl']) assert.equal(runsCode(name), true, name)
    for (const name of ['cat', 'node', 'osacompile', '']) assert.equal(runsCode(name), false, name)
  })
  it('reads a script in a text of a script, at any depth and with its own line ends', () => {
    const lines = (code: string): readonly string[] => linesOfEditor(['osascript', '-e', code])
    const nested = (code: string, depth: number): string => (depth === 0 ? code : nested(`run script ${JSON.stringify(code)}`, depth - 1))
    for (const depth of [1, 2, 3]) assert.ok(lines(nested('do script "a " & "b"', depth)).includes('a b'), `${depth}`)
    assert.ok(lines('run script "-- a\\r-- \\"\\rset c to \\"a b\\"\\rdo script c"').includes('a b'))
    assert.ok(lines('^do script "a " & "b"').includes('a b'))
  })
  it('reads each script once, and gives up on more than can be read in time', () => {
    const before = process.cpuUsage()
    for (const unit of ['do script [[#\n\\\\"', 'do script "\'`', 'do script "\n', '"do script \\"']) try { linesOfEditor(['osascript', '-e', unit.repeat(400)]) } catch (error) { assert.ok(error instanceof OutOfTime) }
    const { user, system } = process.cpuUsage(before)
    assert.ok((user + system) / 1e6 < 20, `${(user + system) / 1e6} s`)
    assert.throws(() => linesOfEditor(['osascript', '-e', `do script "${'a'.repeat(200_000)}"`]), OutOfTime)
    assert.ok(linesOfEditor(['osascript', '-e', `do script "${'a'.repeat(100_000)}"`]).length > 0)
  })
  it('is done in the time a hook has', () => {
    const before = process.cpuUsage()
    for (const part of ['"', '`"', '[[', '[[a]] ', 'c = c c\n', 'do script "a" ', 'do script "\\"', 'do ', '¬ ', 'a =', 'system("a b") ']) for (const program of ['osascript', 'nvim']) linesOfEditor([program, '-e', `do script ${part.repeat(40_000 / part.length)}`])
    const { user, system } = process.cpuUsage(before)
    assert.ok((user + system) / 1e6 < 20, `${(user + system) / 1e6} s`)
  })
})
