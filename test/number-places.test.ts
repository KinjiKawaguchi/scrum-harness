import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { isUnreadable } from '../src/hooks/command-reach.ts'
import { hasNumbers, inNumberPlaces, worksOutNumbers } from '../src/hooks/number-places.ts'
import { endOfBody, NO_END } from '../src/hooks/substitution-end.ts'
import { selfGuardReason } from '../src/hooks/self-guard.ts'
import { paths } from '../src/store.ts'

const ROOT = mkdtempSync(join(tmpdir(), 'number-places-'))
const STORE = join(ROOT, 'scrum')
let counter = 0

/** A project folder with a folder of keys, a link to it, and a file of the project that a command may not write. */
function project(): string {
  counter += 1
  const folder = join(ROOT, `app-${counter}`)
  mkdirSync(join(folder, 'agent-keys'), { recursive: true })
  writeFileSync(join(folder, 'agent-keys', 'a.key'), 'k\n')
  writeFileSync(join(folder, 'hook.json'), '{}\n')
  symlinkSync(join(folder, 'agent-keys'), join(folder, 'lk'))
  return folder
}

type Scope = { readonly name: string; readonly isFile: boolean; readonly guarded: string; readonly guard: (folder: string) => Parameters<typeof selfGuardReason>[2] }
/** A command that the guard refuses alone, and that no text of the line names as a path of the folder of keys. */
const SCOPES: readonly Scope[] = [
  { name: 'a folder of keys', isFile: false, guarded: 'cat lk/a.key', guard: (folder) => ({ isStoreGuarded: true, isRuntimeGuarded: true, keys: { dirs: [join(folder, 'agent-keys')], launchers: [] }, refusesUnknownTargets: true }) },
  { name: 'a file of the project', isFile: true, guarded: 'touch hook.json', guard: (folder) => ({ isStoreGuarded: true, isRuntimeGuarded: true, keys: { dirs: [join(ROOT, 'other-keys')], launchers: [] }, refusesUnknownTargets: true, project: { root: folder, files: [join(folder, 'hook.json')] } }) },
]
const isRefused = (scope: Scope, line: string): boolean => {
  const folder = project()
  return selfGuardReason({ tool_name: 'Bash', cwd: folder, tool_input: { command: line.replaceAll('GUARDED', scope.guarded) } }, paths(STORE), scope.guard(folder)) !== null
}

/** Where the shell works out a number or the name of an element, with `GUARDED` for a command that the guard refuses. */
const WORKED_OUT: readonly (readonly [string, string])[] = [
  ['an element of let', "let 'a[$(GUARDED)]=1'"],
  ['an element in a test', "[[ 'a[$(GUARDED)]' -eq 1 ]]"],
  ['an element to unset', "unset 'a[$(GUARDED)]'"],
  ['an element to declare', "declare 'a[$(GUARDED)]=1'"],
  ['an element given to printf -v', "printf -v 'a[$(GUARDED)]' x"],
  ['an element, set by a word of its own', "a['$(GUARDED)']=1"],
  ['an element, in the value of a parameter', "echo ${a['$(GUARDED)']}"],
  ['an element in a list', "a=(['$(GUARDED)']=1)"],
  ['an offset', "echo ${PATH:'$(GUARDED)'}"],
  ['a length', "echo ${PATH:1:'$(GUARDED)'}"],
  ['an offset, in backticks', "echo ${PATH:'`GUARDED`'}"],
  ['an element, in backticks', "let 'a[`GUARDED`]=1'"],
  ['a variable that is worked out later, by let', "x='a[$(GUARDED)]'; let x"],
  ['a variable that is worked out later, by a test', "x='a[$(GUARDED)]'; [[ $x -eq 1 ]]"],
  ['a variable that is worked out later, in a command of the shell', "x='a[$(GUARDED)]'; ((x))"],
  ['a command in another command', "let 'a[$(echo $(GUARDED))]=1'"],
  ['behind a keyword', "if true; then let 'a[$(GUARDED)]=1'; fi"],
  ['behind a program that runs the rest', "time let 'a[$(GUARDED)]=1'"],
  ['in a group', "{ echo ${PATH:'$(GUARDED)'}; }"],
  ['in a substitution', "echo $(let 'a[$(GUARDED)]=1')"],  ['a closed bracket in front, in let', "let 'a[b[1]+$(GUARDED)]=1'"],
  ['a closed bracket in front, in a test', "[[ 'a[b[1]+$(GUARDED)]' -eq 1 ]]"],
  ['a closed bracket in front, in the value of a parameter', "echo ${a[b[1]+'$(GUARDED)']}"],
  ['a closed bracket in front, set by a word of its own', "a[b[1]+'$(GUARDED)']=1"],
  ['a closed brace in front of an offset', "echo ${PATH:${#HOME}-'$(GUARDED)'}"],
  ['a closed brace in front of a length', "echo ${PATH:0:${#HOME}-'$(GUARDED)'}"],
  ['an offset of a positional parameter', "set -- abc; echo ${1:'$(GUARDED)'}"],
  ['an offset of all positional parameters', "set -- abc; echo ${@:'$(GUARDED)'}"],
  ['an offset of the parameters joined', "set -- abc; echo ${*:'$(GUARDED)'}"],
  ['an offset of the name of the shell', "echo ${0:'$(GUARDED)'}"],
  ['an offset of a length', "echo ${#PATH:'$(GUARDED)'}"],
  ['an offset of an indirect parameter', "p=PATH; echo ${!p:'$(GUARDED)'}"],
  ['an offset of an element that has a subscript in a subscript', "b=(1 2); c=(0 0); echo ${b[c[1]]:'$(GUARDED)'}"],
  ['a process substitution as a subscript, in let', "let 'a[<(GUARDED)]=1'"],
  ['a process substitution as a subscript, in a test', "[[ 'a[<(GUARDED)]' -eq 1 ]]"],
  ['a substitution that has no subshell, in let', "let 'a[${ GUARDED; }]=1'"],
  ['a substitution that has no subshell, set by a word of its own', "a['${ GUARDED; }']=1"],
  ['a substitution that has no subshell, in an offset', "echo ${PATH:'${ GUARDED; }'}"],
  ['a substitution that keeps the output, in let', "let 'a[${| GUARDED; }]=1'"],
  ['a subshell that stands where arithmetic could, with a command behind it', "let 'a[$((GUARDED); ls)]=1'"],
  ['a subshell that stands where arithmetic could, with a blank', "let 'a[$((GUARDED) )]=1'"],
  ['a subshell that stands where arithmetic could, in an offset', "echo ${PATH:'$((GUARDED) )'}"],
  ['an element of a parameter of the shell with a name in lower case', "echo $path[$path[1]+'$(GUARDED)']"],
  ['an element of a parameter that has a subscript', "echo ${PATH[1]['$(GUARDED)']}"],
  ['an element of all positional parameters', "echo $@['$(GUARDED)']"],
  ['a body with a quote', "let 'a[$(echo \"q\"; GUARDED)]=1'"],
  ['a body with a quote, in an offset', "echo ${PATH:'$(echo \"q\"; GUARDED)'}"],
  ['a default value', "echo ${PATH:-'$(GUARDED)'}"],
  ['a subshell group behind a subshell group', "let 'a[$((GUARDED) | (cat))]=1'"],
  ['a subshell group behind a subshell group, in an offset', "echo ${PATH:'$((GUARDED) | (cat))'}"],
  ['two subshell groups with a list', "let 'a[$((GUARDED);(ls))]=1'"],
  ['a closing brace in quotes in front', "echo ${PATH:'}'+'$(GUARDED)'}"],
  ['a sign in quotes in front', "echo ${PATH:'-$(GUARDED)'}"],
  ['a sign and a number in quotes in front', "echo ${PATH:'-'0'+$(GUARDED)'}"],
  ['a question mark and a number in quotes in front', "echo ${PATH:'?'0'+$(GUARDED)'}"],
  ['arithmetic in front of an offset', "echo ${PATH:$((-1))+'$(GUARDED)'}"],
  ['a plus sign in quotes in front', "echo ${PATH:'+1+$(GUARDED)'}"],
  ['a parameter that is a parameter', "echo ${${PATH}:'$(GUARDED)'}"],
  ['a parameter with flags', "echo ${(L)PATH:'$(GUARDED)'}"],
  ['a parameter that is a parameter with flags', "echo ${${(L)PATH}:'$(GUARDED)'}"],
  ['a parameter with a sign of expansion', "echo ${=PATH:'$(GUARDED)'}"],
  ['a parameter with a sign of globbing', "echo ${~PATH:'$(GUARDED)'}"],
  ['a parameter with a sign of rc expansion', "echo ${^PATH:'$(GUARDED)'}"],
  ['a parameter with a sign twice', "echo ${==PATH:'$(GUARDED)'}"],
  ['a parameter with a plus sign', "echo ${+PATH:'$(GUARDED)'}"],
  ['a parameter that a substitution gives', "echo ${$(ls):'$(GUARDED)'}"],
  ['a parameter that a default gives', "echo ${${:-abc}:'$(GUARDED)'}"],
  ['a length of a parameter that a default gives', "echo ${${:-abc}:0:'$(GUARDED)'}"],
  ['an element of the status', "echo $?['$(GUARDED)']"],
  ['an element of the options', "echo $-['$(GUARDED)']"],
  ['an element of the process', "echo $$['$(GUARDED)']"],
  ['an element of the last job', "echo $!['$(GUARDED)']"],
  ['an element of the count', "echo $#['$(GUARDED)']"],
  ['an element of the status, in braces', "echo ${?['$(GUARDED)']}"],
  ['an element of the options, in braces', "echo ${-['$(GUARDED)']}"],
  ['an offset in the text that a here-string gives', "cat <<< ${PATH:'$(GUARDED)'}"],
  ['a length in the file that is read', "cat < ${PATH:0:'$(GUARDED)'}"],
]
/**
 * The same places with a command that the guard lets through, and the same texts where nothing is worked out.
 * A row marked `file` is judged for the file of the project only: the folder of keys is refused on its own for the glob-like words, which are words with a bracket that may name one of its files.
 */
const ORDINARY: readonly (readonly [string, string, 'file'?])[] = [
  ['an element in a test', "[[ 'a[$(echo 1)]' -eq 1 ]]", 'file'],
  ['an element to unset', "unset 'a[$(echo 1)]'", 'file'],
  ['an element to declare', "declare 'a[$(echo 1)]=1'", 'file'],
  ['an element given to printf -v', "printf -v 'a[$(echo 1)]' x", 'file'],
  ['an element, set by a word of its own', "a['$(echo 1)']=1"],
  ['an element, in the value of a parameter', "echo ${a['$(echo 1)']}"],
  ['an element in a list', "a=(['$(echo 1)']=1)"],
  ['an offset', "echo ${PATH:'$(echo 1)'}"],
  ['an offset, in backticks', "echo ${PATH:'`date`'}"],
  ['an offset that a substitution gives', 'echo ${PATH:$(date +%s)}'],
  ['a variable that is worked out later', "x='n[$(echo 1)]'; let x"],
  ['a text in single quotes that is no place', "echo '$(GUARDED)'"],
  ['a text with a bracket that holds no substitution', "echo 'a[1]' ${PATH:1:2}", 'file'],
  ['a text with a substitution behind a closed bracket', "echo 'a[1]$(GUARDED)'", 'file'],
  ['a text of an option', "git commit -m 'text $(GUARDED)'"],
  ['a search for a character class', "grep '[`\"]' f", 'file'],
  ['a search for a bracket and a backtick', "grep 'a[`]' f", 'file'],
  ['a search for a bracket and a substitution', "grep '[$(]' f", 'file'],
  ['a search that has a subscript with a quote', "awk '{ seen[$(\"x\")]++ }' f"],
  ['a text with code marks, in a variable', "MSG='use `foo \"bar\"` here'"],
  ['a text with a substitution and a quote, in a variable of a program', "BODY='run $(make \"x\") by hand' node a.mjs"],
  ['a line of a script, printed', "printf '%s\\n' 'x=`a \"b\"`'"],
  ['a line of a script, written', "printf '%s\\n' 'x=$(a \"b\")' > a.sh"],
  ['a line of a script, searched for', "grep -n 'x=$(cat \"f\")' a.sh"],
  ['a line of a script, appended', "echo 'x=$(a \"b\")' >> a.sh"],
  ['a body with a quote, in a variable that is worked out nowhere', "x='n[$(echo \"q\")]'; echo $x", 'file'],
  ['a body with a quote, in an offset', "echo ${PATH:'$(echo \"1\")'}"],
]

describe('a command in a text where the shell works out a number or the name of an element', () => {
  for (const scope of SCOPES) {
    it(`is refused as the command is on its own: ${scope.name}`, () => {
      assert.ok(isRefused(scope, 'GUARDED'))
      for (const [form, line] of WORKED_OUT) assert.ok(isRefused(scope, line), form)
    })
    it(`is let through where it is one that the guard lets through, and no place is judged where nothing is worked out: ${scope.name}`, () => {
      for (const [form, line, only] of ORDINARY) if (only === undefined || scope.isFile) assert.equal(isRefused(scope, line), false, form)
    })
  }
  it('is unread where the element of the process stands in braces, with a command in quotes in its subscript', () => {
    assert.ok(isUnreadable("echo ${$['$(echo 1)']}"))
    assert.equal(isUnreadable("echo ${$['x']}"), false)
  })
  it('is unread where the shell works out the text and its end, or what stands in it, is not found by counting', () => {
    for (const line of ["let 'a[$(echo 1]=1'", "echo ${PATH:'$(echo #1)'}", "unset 'a[$(case x in x) echo 1;; esac)]'", "a['`echo 1`']=1; let 'b[`echo \\`]=1'", "a['$(cat <<x)']=1"]) {
      assert.ok(isUnreadable(line), line)
    }
    assert.equal(isUnreadable("let 'a[$(echo 1)]=1'"), false)
    assert.equal(isUnreadable('let \'a[$(echo "1")]=1\''), false)
  })
  it('is unread where the program that works the text out stands behind a word of the shell, and where a variable is worked out later by arithmetic, an offset or a subscript', () => {
    const text = "'a[$(echo # b\n)]'"
    for (const line of [
      `if true; then let ${text}; fi`,
      `! let ${text}`,
      `builtin let ${text}`,
      `time let ${text}`,
      `y=1 let ${text}`,
      `f() { let ${text}; }; f`,
      `{ let ${text}; }`,
      `command declare -i y=${text}`,
      `printf -v ${text} x`,
      `printf %s -v${text} x`,
      `repeat 1 let ${text}`,
      `b[1]=1 let ${text}`,
      `builtin -- let ${text}`,
      `command -- let ${text}`,
      `function f { let ${text}; }; f`,
      `{ :; } always { let ${text}; }`,
      `print -v ${text} x`,
      `print -rv ${text} x`,
      `set -A ${text} x`,
      `set +A ${text} x`,
      `echo $x[${text}]`,
      `echo $?[${text}]`,
      `echo $@[${text}]`,
      `echo $_[${text}]`,
      `echo $~x[${text}]`,
      `echo $=x[${text}]`,
      `echo $^x[${text}]`,
      `echo $#x[${text}]`,
      `echo $+x[${text}]`,
      `echo $$[${text}]`,
      `echo $![${text}]`,
    ]) assert.ok(isUnreadable(line), line)
    assert.ok(isUnreadable(`x=${text}; b[c[x]]=1`))
    assert.equal(isUnreadable(`echo $ [${text}]`), false)
    assert.equal(isUnreadable(`echo x[${text}]`), false)
    assert.equal(isUnreadable(`print x ${text}`), false)
    assert.equal(isUnreadable(`set -e ${text}`), false)
    assert.equal(isUnreadable(`set x ${text}`), false)
    assert.equal(isUnreadable(`echo ${'a'.repeat(300)}[${text}]`), false)
    assert.equal(isUnreadable("MSG='a ` b'; echo ${x:-1}"), false)
    assert.equal(isUnreadable("MSG='a ` b'; echo ${x:=1} ${x:+1} ${x:?1}"), false)
    assert.ok(isUnreadable("MSG='a ` b'; echo ${x:1}"))
    assert.ok(isUnreadable("MSG='a ` b'; echo ${x[1]}"))
    assert.ok(isUnreadable("MSG='a ` b'; echo ${x:-1} ${x:1}"))
    for (const use of ['((x))', 'echo $((x))', 'echo ${PATH:x}', 'for ((x;0;)); do :; done', 'echo ${PATH:$x}', 'b=(1 2); echo ${b[x]}', 'b[x]=1', 'if true; then [[ $x -eq 1 ]]; fi', '! let x', 'builtin let x', 'command declare -i y=x', 'y=1 let x', 'f() { let x; }; f', 'echo $[x]']) {
      assert.ok(isUnreadable(`x=${text}; ${use}`), use)
      assert.equal(isUnreadable(`x=${text}; echo $x`), false)
      assert.equal(isUnreadable(`x=${text}; cat $x`), false)
    }
  })
  it('is not unread where another program is given the text, or a variable is worked out nowhere', () => {
    for (const line of ["grep 'a[$(echo #1)]' f", "echo 'a[$(case x in x) echo 1;; esac)]'", "x='n[$(echo #1)]'; echo $x", "echo 'a[$(echo 1']"]) {
      assert.equal(isUnreadable(line), false, line)
    }
  })
  it('is read in as many shells as the line itself, and judged as unread where they stand deeper', () => {
    const nest = (inner: string): string => `bash -c '${inner.replaceAll("'", "'\\''")}'`
    const place = "let 'a[$(echo 1)]=1'"
    assert.equal(isUnreadable(nest(nest(place))), false)
    assert.equal(isUnreadable(nest(nest(nest(place)))), true)
    assert.equal(isUnreadable(nest(nest(nest('echo hi')))), false)
    assert.equal(isUnreadable(nest(nest("let 'a[$(bash -c ls)]=1'"))), true)
    assert.equal(isUnreadable("let 'a[$(bash -c ls)]=1'"), false)
  })
})

describe('the places where a text is read for commands', () => {
  const found = (...words: string[]): string => JSON.stringify(inNumberPlaces(words).bodies)
  it('are the offset and the length of a parameter, the subscript of an element and the value of a variable', () => {
    assert.equal(found('${PATH:$(a)}'), '["a"]')
    assert.equal(found('${PATH:1:$(a)}'), '["a"]')
    assert.equal(found('${PATH:-$(a)}'), '["a"]')
    assert.equal(found('${PATH:=$(a)}'), '["a"]')
    assert.equal(found('${PATH:+$(a)}'), '["a"]')
    assert.equal(found('${PATH:?$(a)}'), '["a"]')
    assert.equal(found('${x[1]:$(a)}'), '["a"]')
    assert.equal(found('a[$(a)]'), '["a"]')
    assert.equal(found('${a[$(a)]}'), '["a"]')
    assert.equal(found('[$(a)]=1'), '["a"]')
    assert.equal(found('x=$(a)'), '["a"]')
    assert.equal(found('x[1]+=$(a)'), '["a"]')
    assert.equal(found('${PATH:`a`}'), '["a"]')
    assert.equal(found('${_x:$(a)}'), '["a"]')
    assert.equal(found('_x=$(a)'), '["a"]')
    assert.equal(found('x+=$(a)'), '["a"]')
  })
  it('are not the other parts of a parameter, a closed bracket, or a word that sets nothing', () => {
    assert.equal(found('${PATH#$(a)}'), '[]')
    assert.equal(found('a[1]$(a)'), '[]')
    assert.equal(found('$(a)'), '[]')
    assert.equal(found('-$(a)'), '[]')
    assert.equal(found('1x=$(a)'), '[]')
    assert.equal(found('a$(a)[1]'), '[]')
    assert.equal(found('${PATH:1}$(a)'), '[]')
  })
  it('keep each substitution of a word apart, and a substitution of arithmetic is no command', () => {
    assert.equal(found('a[$(b)$(c)]'), '["b","c"]')
    assert.equal(found('a[$((1+2))]'), '[]')
    assert.equal(found('a[$(( $(b) ))]'), '["b"]')
    assert.equal(found('a[$(b $(c))]'), '["b $(c)"]')
  })
  it('say when a substitution has no end that counting finds, where the shell works the text out', () => {
    assert.equal(inNumberPlaces(['let', 'a[$(b']).isUnread, true)
    assert.equal(inNumberPlaces(['a[`b']).isUnread, false)
    assert.equal(inNumberPlaces(['${a:`b']).isUnread, true)
    assert.equal(inNumberPlaces(['${a:$(b #c)}']).isUnread, true)
    assert.equal(inNumberPlaces(['${a:$(b \\c)}']).isUnread, false)
    assert.equal(inNumberPlaces(['${a:`b \\c`}']).isUnread, true)
    assert.equal(inNumberPlaces(['${a:$(cat <<x)}']).isUnread, true)
    assert.equal(inNumberPlaces(['${a:$(cat <<<x)}']).isUnread, false)
    assert.equal(inNumberPlaces(['${a:$(case x in x) b;; esac)}']).isUnread, true)
    assert.equal(inNumberPlaces(['${a:$(b case)}']).isUnread, true)
    assert.equal(inNumberPlaces(['${a:$(b encase cases)}']).isUnread, false)
    assert.equal(inNumberPlaces(['${a:$(b ${#c})}']).isUnread, false)
    assert.equal(inNumberPlaces(['let', 'a[$(b #c)]']).isUnread, true)
    assert.equal(inNumberPlaces(['grep', 'a[$(b #c)]']).isUnread, false)
    assert.equal(inNumberPlaces(['a[$(b #c)]=1']).isUnread, true)
    assert.equal(inNumberPlaces(['printf', '-v', 'a[$(b #c)]']).isUnread, true)
    assert.equal(inNumberPlaces(['printf', '%s', 'a[$(b #c)]']).isUnread, false)
    assert.equal(inNumberPlaces(['printf', '-va[$(b #c)]']).isUnread, true)
    assert.equal(inNumberPlaces(['x=$(b #c)']).isUnread, false)
    assert.equal(inNumberPlaces(['x=$(b #c)'], true).isUnread, true)
  })
  it('find the parameters that an offset may follow, and the subscripts that a bracket may open', () => {
    for (const parameter of ['#', '?', '$', '!', '-', '*', '@', '12', '_a1', '!a', '#a', 'a[1]', 'a[b[1]]', '${PATH}', '(L)PATH', '=PATH', '~PATH', '^PATH', '==PATH', '+PATH', '$(ls)', '${:-abc}', '${(L)PATH}']) assert.equal(found(`\${${parameter}:$(c)}`), '["c"]', parameter)
    for (const before of ['a', '_', '1', ']', '}', '@', '*', '$@', 'a[1]', '$?', '$$', '$!', '$#', '$-', '${?', '${$', '${-', '${!', '${#']) assert.equal(found(`${before}[$(c)]`), '["c"]', before)
    for (const before of ['-', '.', ':', ')', '=', 'a ', '} ', '@ ', '$? ', '${? ', '{', '?', '!', '#', 'x{', 'a{', '{.', '{ ', '{:', '{[']) assert.equal(found(`${before}[$(c)]`), '[]', before)
    for (const before of ['x{?', 'x{$', 'x{!', 'x{#', 'x{-']) assert.equal(found(`${before}[$(c)]`), '["c"]', before)
    assert.equal(found('[$(c)]'), '["c"]')
    assert.equal(found('a[1]]$(c)'), '[]')
    assert.equal(found('a}$(c)'), '[]')
  })
  it('know the programs that work the words they are given out, and no other', () => {
    for (const name of ['let', '[[', '[', 'test', 'unset', 'declare', 'typeset', 'local', 'readonly', 'export', 'read', 'getopts', 'mapfile', 'readarray', 'wait']) {
      assert.equal(worksOutNumbers([name, 'x']), true, name)
      assert.equal(inNumberPlaces([name, 'a[$(b #c)]']).isUnread, true, name)
    }
    for (const name of ['echo', 'grep', 'printf', 'cat', 'letx', 'xlet', '']) assert.equal(worksOutNumbers([name, 'x']), false, name)
    assert.equal(worksOutNumbers([]), false)
    assert.equal(worksOutNumbers(['printf', '-v', 'x']), true)
    assert.equal(worksOutNumbers(['printf', '-vx']), true)
    assert.equal(worksOutNumbers(['printf', 'v', 'x']), false)
    assert.equal(worksOutNumbers(['printf']), false)
  })
  it('keep a variable that is set apart from a word that only holds a subscript', () => {
    assert.equal(inNumberPlaces(['x=a[$(b #c)]']).isUnread, false)
    assert.equal(inNumberPlaces(['x=a[$(b #c)]'], true).isUnread, true)
    assert.equal(inNumberPlaces(['a[1]=$(b #c)']).isUnread, false)
    assert.equal(inNumberPlaces(['a[1]+=$(b #c)'], true).isUnread, true)
    assert.equal(inNumberPlaces(['a[$(b #c)]+=1']).isUnread, true)
    assert.equal(inNumberPlaces(['a[$(b #c)]']).isUnread, false)
    assert.equal(inNumberPlaces(['1a[$(b #c)]=1']).isUnread, false)
  })
  it('find the end of a body by counting only what the shell counts', () => {
    assert.equal(inNumberPlaces(['${a:$(b "c)]']).isUnread, true)
    assert.equal(inNumberPlaces(["${a:$(b 'c)]"]).isUnread, true)
    assert.equal(inNumberPlaces(['${a:$(b `c)]']).isUnread, true)
    assert.equal(inNumberPlaces(['${a:$(b "$(c")']).isUnread, true)
    assert.equal(inNumberPlaces(['${a:$(b "`c)`")}']).isUnread, false)
    assert.equal(inNumberPlaces(['${a:$(b (c) d)}']).isUnread, false)
    assert.equal(found('${a:$(b (c) d)}'), '["b (c) d"]')
    assert.equal(found('${a:${ b { c; } d; }}'), '[" b { c; } d; "]')
    assert.equal(found('${a:$(b # c)}'), '[]')
    assert.equal(found('${a:$(b#c)}'), '["b#c"]')
    assert.equal(found('${a:$(b;#c)}'), '[]')
    assert.equal(found('${a:$(#c)}'), '[]')
    assert.equal(found('${a:$(b <<<c)}'), '["b <<<c"]')
    assert.equal(found('${a:$(b <<< c)}'), '["b <<< c"]')
    assert.equal(found('${a:$(b <<c)}'), '[]')
    assert.equal(found('${a:$(b &#c)}'), '[]')
    assert.equal(found('${a:$(b |#c)}'), '[]')
    assert.equal(found('${a:$((b)#c)}'), '["(b)#c"]')
    assert.equal(found('${a:$(b\t#c)}'), '[]')
    assert.equal(found('${a:$(b\n#c)}'), '[]')
    assert.equal(found('${a:$(case)}'), '[]')
    assert.equal(found('${a:$(xcase)}'), '["xcase"]')
    assert.equal(found('${a:$(case1)}'), '["case1"]')
    assert.equal(found('${a:$(case_)}'), '["case_"]')
    assert.equal(found('${a:$(_case)}'), '["_case"]')
    assert.equal(found('${a:${ b; }}'), '[" b; "]')
    assert.equal(found('${a:${\tb; }}'), '["\\tb; "]')
    assert.equal(found('${a:${\nb; }}'), '["\\nb; "]')
    assert.equal(found('${a:${|b; }}'), '["b; "]')
    assert.equal(found('${a:${b}}'), '[]')
  })
  it('read a body with a quote, a backslash or a nested substitution as far as its end', () => {
    assert.equal(found('a[$(b "c)" d)]'), '["b \\"c)\\" d"]')
    assert.equal(found("a[$(b 'c)' d)]"), '["b \'c)\' d"]')
    assert.equal(found('a[$(b \\) d)]'), '["b \\\\) d"]')
    assert.equal(found('a[$(b "$(c ")")")]'), '["b \\"$(c \\")\\")\\""]')
    assert.equal(found('a[$(b `c)` d)]'), '["b `c)` d"]')
    assert.equal(found('${a:${ b; }}'), '[" b; "]')
    assert.equal(found('${a:${| b; }}'), '[" b; "]')
    assert.equal(found('a[<(b)]'), '["b"]')
    assert.equal(found('a[>(b)]'), '["b"]')
    assert.equal(found('a[b[1]+$(c)]'), '["c"]')
    assert.equal(found('${a}[$(c)]'), '["c"]')
    assert.equal(found('a]$(c)'), '[]')
    assert.equal(found('${a:${#b}-$(c)}'), '["c"]')
    assert.equal(found('${1:$(c)}'), '["c"]')
    assert.equal(found('${@:$(c)}'), '["c"]')
    assert.equal(found('${!p:$(c)}'), '["c"]')
    assert.equal(found('$@[$(c)]'), '["c"]')
    assert.equal(found('a[$((b) )]'), '["(b) "]')
    assert.equal(found('a[$((b); c)]'), '["(b); c"]')
    assert.equal(found('a[$((1+$(c)))]'), '["c"]')
  })
})

describe('the words in front of a program that works out its words', () => {
  const FRONT_WORDS = ['if', 'then', 'elif', 'else', 'do', 'while', 'until', '!', '{', '}', 'always', 'time', 'builtin', 'command', 'exec', 'noglob', 'nocorrect', 'coproc', '-', '--', '-p', 'x=1', '_x=1', 'x+=1', 'a[1]=2', 'a[b[1]]+=2']
  it('are each passed over, whatever stands in front of the program', () => {
    for (const word of FRONT_WORDS) {
      assert.equal(worksOutNumbers([word, 'let', 'x']), true, word)
      assert.equal(worksOutNumbers(['let', word, 'x']), true, word)
      assert.equal(worksOutNumbers([word]), false, word)
    }
    assert.equal(worksOutNumbers(['function', 'f', 'let', 'x']), true)
    assert.equal(worksOutNumbers(['repeat', '3', 'let', 'x']), true)
    assert.equal(worksOutNumbers(['repeat', '3']), false)
    assert.equal(worksOutNumbers(['let']), true)
    assert.equal(worksOutNumbers(['if', 'let']), true)
    assert.equal(worksOutNumbers(['if']), false)
  })
  it('are no part of a name that only ends in one of them', () => {
    for (const word of ['gif', 'xthen', 'cdo', 'bang!', 'a-', '1x=1', 'a[1]']) assert.equal(worksOutNumbers([word, 'let', 'x']), false, word)
  })
  it('leave the program that works out a name by an option of its own to be found behind them', () => {
    assert.equal(worksOutNumbers(['command', 'printf', '-v', 'x']), true)
    assert.equal(worksOutNumbers(['time', 'print', '-rv', 'x']), true)
    assert.equal(worksOutNumbers(['builtin', 'set', '-eA', 'x']), true)
    assert.equal(worksOutNumbers(['set', '+A', 'x']), true)
    for (const line of [['printf', 'x-v', 'y'], ['print', 'x-rv', 'y'], ['print', '-r', 'y'], ['print', 'v', 'y'], ['set', 'x-A', 'y'], ['set', '-e', 'y'], ['set', 'A', 'y'], ['command', 'echo', '-v', 'y']]) assert.equal(worksOutNumbers(line), false, line.join(' '))
  })
  it('are read where the line stands in front of a program with a text that cannot be read', () => {
    const text = "'a[$(echo # b\n)]'"
    for (const line of [
      `if let ${text}; then :; fi`,
      `if :; then :; elif let ${text}; then :; fi`,
      `if :; then :; else let ${text}; fi`,
      `for i in 1; do let ${text}; done`,
      `while let ${text}; do :; done`,
      `until let ${text}; do :; done`,
      `exec let ${text}`,
      `noglob let ${text}`,
      `nocorrect let ${text}`,
      `coproc let ${text}`,
      `- let ${text}`,
      `command -p let ${text}`,
      `_x=1 let ${text}`,
      `x+=1 let ${text}`,
      `command printf -v ${text} x`,
      `set -eA ${text} x`,
    ]) assert.ok(isUnreadable(line), line)
    for (const line of [`gif let ${text}`, `printf %s x-v ${text}`, `print x-rv ${text}`, `print -r ${text}`, `set x-A ${text}`, `let 'a [$(echo # b\n)]'`, `echo $x-a['$(echo # b\n)']`]) assert.equal(isUnreadable(line), false, line)
  })
})

describe('a text that cannot be read, in places that are not in the words of a command', () => {
  it('is unread where it stands in the target of a redirect', () => {
    assert.ok(isUnreadable("echo > ${PATH:'$(echo # b\n)'}"))
    assert.ok(isUnreadable("echo >> ${PATH:'$(echo # b\n)'}"))
    assert.equal(isUnreadable("echo > ${PATH}"), false)
  })
  it('is unread in a subscript in a parameter, and in an element set by a name that starts with an underscore', () => {
    assert.equal(inNumberPlaces(['${a[$(b #c)]}']).isUnread, true)
    assert.equal(inNumberPlaces(['_a[$(b #c)]=1']).isUnread, true)
    assert.equal(inNumberPlaces(['_a_1[$(b #c)]+=1']).isUnread, true)
    assert.equal(inNumberPlaces(['a[x:$(b #c)]=1']).isUnread, true)
    assert.equal(inNumberPlaces(['let', 'a[x:$(b #c)]']).isUnread, true)
  })
  it('is judged by the brace or the bracket that is open, and a closer that does not match one is no closer', () => {
    assert.equal(inNumberPlaces(['$a:$(b #c)']).isUnread, false)
    assert.equal(inNumberPlaces(['$a$(b #c)']).isUnread, false)
    assert.equal(inNumberPlaces(['${a[}$(b #c)']).isUnread, true)
    assert.equal(inNumberPlaces(['${a:]$(b #c)}']).isUnread, true)
    assert.equal(inNumberPlaces(['${a:}]$(b #c)']).isUnread, false)
    assert.equal(inNumberPlaces(['${a${b:1}$(c #d)}']).isUnread, false)
    assert.equal(inNumberPlaces(['${a:${b}$(c #d)}']).isUnread, true)
    assert.equal(inNumberPlaces(['${a[1]:$(c #d)}']).isUnread, true)
  })
  it('is read in a subscript of a parameter without braces however long the word is', () => {
    const text = '$x[$(echo # b\n)]'
    assert.equal(inNumberPlaces([text]).isUnread, true)
    assert.equal(inNumberPlaces([text + 'a'.repeat(300)]).isUnread, true)
    assert.equal(inNumberPlaces(['$x-a[$(echo # b\n)]']).isUnread, false)
    assert.equal(inNumberPlaces(['$x-a[$(echo # b\n)]' + 'a'.repeat(300)]).isUnread, false)
  })
  it('is found for each special parameter that stands in front of a bracket, and for none that does not', () => {
    for (const name of ['*', '@', '#', '?', '$', '!', '-', 'x', '12', '~x', '=x', '^x', '#x', '+x']) {
      assert.equal(inNumberPlaces([`$${name}[$(a #b)]`]).isUnread, true, name)
    }
    for (const name of ['a ', '$ a ']) assert.equal(inNumberPlaces([`$${name}[$(a #b)]`]).isUnread, false, name)
  })
  it('keeps arithmetic that has a group of its own in it apart from a command', () => {
    const found = (...words: string[]): string => JSON.stringify(inNumberPlaces(words).bodies)
    assert.equal(found('${PATH:$(((a)))}'), '[]')
    assert.equal(found('${PATH:$((a))}'), '[]')
    assert.equal(found('${PATH:$(((a) + (b)))}'), '[]')
    assert.equal(found('${PATH:$((a)(b))}'), '["(a)(b)"]')
    assert.equal(found('${PATH:$()}'), '[""]')
    assert.equal(found('${PATH:$( (a))}'), '[" (a)"]')
  })
})

describe('where the end of a body is found by counting', () => {
  it('does not end a double quote at a quote that a backslash escapes', () => {
    assert.equal(endOfBody('"a\\")"', 0, ')'), NO_END)
    assert.equal(endOfBody('"a\\"" )', 0, ')'), 6)
  })
  it('skips a backtick in a double quote to its end, and takes the body as not closed where it has none', () => {
    assert.equal(endOfBody('"`")', 0, ')'), NO_END)
    assert.equal(endOfBody('"`a`")', 0, ')'), 5)
  })
  it('skips a substitution in a double quote, and only that', () => {
    assert.equal(endOfBody('"$")', 0, ')'), 3)
    assert.equal(endOfBody('"$(a)")', 0, ')'), 6)
    assert.equal(endOfBody('"$(a")', 0, ')'), NO_END)
  })
  it('takes a comment at the start of the body, or behind a space, a break, a separator or an open bracket, for one', () => {
    assert.equal(endOfBody('#;`aa', 0, '`'), NO_END)
    assert.equal(endOfBody('(#c\n) )', 0, ')'), NO_END)
    for (const before of [' ', '\t', '\n', ';', '&', '|', '(']) assert.equal(endOfBody(`a${before}#c\n)`, 0, ')'), NO_END, JSON.stringify(before))
    for (const before of ['a', '$', '"x"']) assert.equal(endOfBody(`${before}#c)`, 0, ')'), before === '"x"' ? 5 : 3, before)
  })
})

describe('whether a line works out a number somewhere', () => {
  it('knows each way to set the element of an array, a subscript, an offset, and arithmetic', () => {
    for (const source of ['((1))', '$[1]', '${a:1}', '${a[1]}', 'a[1]=2', 'a[1]+=2', '${a}[1]=2', 'a[b=1]=2', 'a[b[1]]=2', 'a[1]="x"']) assert.equal(hasNumbers(source), true, source)
  })
  it('knows none in a line that sets no element, or has a default value only', () => {
    for (const source of ['echo [1]=1', 'echo a [1]=1', 'echo ${a:-1}', 'echo ${a:=1}', 'echo ${a:+1}', 'echo ${a:?1}', 'echo a=1', 'echo (1)', 'echo $(1)', 'echo [1]', 'echo ${a}', 'a[1=2', 'a[1] =2', 'a[1]+2']) assert.equal(hasNumbers(source), false, source)
  })
})
