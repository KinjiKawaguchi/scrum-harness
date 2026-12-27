import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { addressOptionsOf } from '../src/hooks/curl-addresses.ts'
import { withValueApart } from '../src/hooks/curl-settings.ts'
import { selfGuardReason } from '../src/hooks/self-guard.ts'
import { paths } from '../src/store.ts'

/** A made-up folder with the key folder below the one the lines are written in and two links to it, and another with no kept folder below it. */
const work = realpathSync(mkdtempSync(join(tmpdir(), 'ka-')))
const away = realpathSync(mkdtempSync(join(tmpdir(), 'ka-away-')))
const KEYS = join(work, 'agent-keys')
const STATE = join(work, 'st')
for (const folder of [KEYS, STATE, join(work, 'x'), join(work, 'notes'), join(away, 'x'), join(away, 'notes')]) mkdirSync(folder, { recursive: true })
writeFileSync(join(KEYS, 'one'), 'made-up')
for (const name of ['near', 'n10']) symlinkSync(KEYS, join(work, name))
const judged = (command: string, cwd: string = work): string | null =>
  selfGuardReason({ tool_name: 'Bash', cwd, tool_input: { command } }, paths(STATE), { isStoreGuarded: true, isRuntimeGuarded: true, keys: { dirs: [KEYS], launchers: [] }, refusesUnknownTargets: true })
const URL = 'https://example.org'

const filesOf = (...words: readonly string[]): readonly string[] => addressOptionsOf(words, [])
const read = (address: string): readonly string[] => filesOf(address).filter((word) => word !== '--url')
const sent = (file: string): readonly string[] => filesOf('-T', file).filter((word) => word !== '--upload-file')
const written = (address: string, output: string): readonly string[] => filesOf(address, '-o', output).filter((word) => word !== '--output')

describe('the files that an address of curl names', () => {
  it('stand behind `file:`, with or without a host, up to a `?` or a `#`', () => {
    for (const address of ['file:///a/b', 'file:/a/b', 'FILE:///a/b', 'file://localhost/a/b', 'file://127.0.0.1/a/b', 'file:///a/b?c', 'file:///a/b#c', 'file:///a/b?c#d', 'file:///a/%62', 'file:///a/%62?%63']) assert.deepEqual(read(address), ['/a/b'], address)
    assert.deepEqual(read('file://$D/b'), ['$D/b'])
    assert.deepEqual(read('file:///a/${D#x}/b'), ['/a/${D#x}/b'])
  })

  it('have their `..` taken out before the disk is asked, or left where the line says so', () => {
    assert.deepEqual(read('file:///a/x/../b'), ['/a/b', '/a/x/../b'])
    assert.deepEqual(read('file:///a/[]/../b'), ['/a/b', '/a/[]/../b'])
  })

  it('are none for another kind of address, and a word that stands in the line already is not said again', () => {
    for (const address of ['https://h/{a,b}/[1-3]', 'h/{a,b}', 'files:///a', 'fil', 'file:', 'file://a', 'file:a/b', '{"a":1}', '{file"a":1,"b":[1,2]}', '$U', '$U/a']) assert.deepEqual(read(address), [], address)
    assert.deepEqual(filesOf('-s', '-H', 'A: b', 'https://h/x', '-o', 'x/a'), [])
    assert.deepEqual(filesOf(), [])
    assert.deepEqual(filesOf('file:///a', 'file:/a'), ['--url', '/a'])
  })

  it('are those of each reading of its lists and ranges', () => {
    for (const [address, files] of [
      ['file:///{a}/b', ['/a/b']], ['file:///{a,b}/c', ['/a/c', '/b/c']], ['file:///{a,}b', ['/ab', '/b']], ['file:///{a\\,b,c}', ['/a,b', '/c']], ['file:///{\\a}', ['/a']], ['file:///{a,b}{c,d}', ['/ac', '/ad', '/bc', '/bd']],
      ['file:///n[9-11]', ['/n9', '/n10', '/n11']], ['file:///n[08-10]', ['/n08', '/n09', '/n10']], ['file:///n[9-010]', ['/n9', '/n10', '/n009', '/n010']], ['file:///n[1-6:2]', ['/n1', '/n3', '/n5']], ['file:///n[3-1]', ['/n3', '/n2', '/n1']],
      ['file:///n[6-1:2]', ['/n6', '/n4', '/n2']], ['file:///n[1- 2]', ['/n1', '/n2']], ['file:///n[7-7]', ['/n7']], ['file:///a[]{b}', ['/a[]b']], ['file:///[::1]{b}', ['/[::1]b']], ['file:///[fe80::3%25e]{b}', ['/[fe80::3%e]b']],
      ['file:///[a-c]', ['/a', '/b', '/c']], ['file:///[a-e:2]', ['/a', '/c', '/e']], ['file:///[c-a]', ['/c', '/b', '/a']],
      ['{file,http}:///a', ['/a']], ['fil[c-g:2]:///a', ['/a']], ['f[h-j]le:///a', ['/a']], ['file:{//,x}/a', ['/a']],
      ['file:///<q>{a,b}', ['/a', '/b']], ['file:///<q>[1-2]', ['/1', '/2']], ['file:///a/%6{2,3}', ['/a/b', '/a/c']],
      ['file:///a[1-$N]', ['/a*']], ['file:///{$A,b}', ['/$A', '/b']], ['file:///{${A},b}', ['/${A}', '/b']], ['file:///${A}[1-2]', ['/${A}1', '/${A}2']],
    ] as const) assert.deepEqual(read(address), files, address)
  })

  it('are read as they are written where a group is none to curl', () => {
    for (const [address, path] of [
      ['file:///a[]b', '/a[]b'], ['file:///[::1]', '/[::1]'], ['file:///[fe80::3%25e]', '/[fe80::3%e]'], ['file:///\\{a\\}', '/{a}'], ['file:///\\[1-2\\]', '/[1-2]'], ['file:///a\\b', '/a\\b'],
      ['file:///{a', '/{a'], ['file:///a}', '/a}'], ['file:///{a{b}}', '/{a{b}}'], ['file:///{}', '/{}'], ['file:///[a-1]', '/[a-1]'], ['file:///[1-3:0]{a,b}', '/[1-3:0]{a,b}'], ['file:///[ab]', '/[ab]'], ['file:///<q>a', '/<q>a'],
    ] as const) assert.deepEqual(read(address), [path], address)
  })

  it('are written as a pattern where a range is long, or where several make many readings', () => {
    assert.equal(read('file:///n[1-1024]').length, 1024)
    assert.deepEqual(read('file:///n[1-1025]'), ['/n[0-9]', '/n[0-9][0-9]', '/n[0-9][0-9][0-9]', '/n[0-9][0-9][0-9][0-9]'])
    assert.equal(read('file:///n[1-99999999999]').length, 11)
    assert.deepEqual(read('file:///n[0001-2000]'), ['/n[0-9][0-9][0-9][0-9]'])
    assert.deepEqual(read('file:///n[2000-10]'), ['/n[0-9][0-9]', '/n[0-9][0-9][0-9]', '/n[0-9][0-9][0-9][0-9]'])
    assert.equal(read('file:///n[1-2048:2]').length, 1024)
    assert.equal(read('file:///[1-32]/[1-32]').length, 1024)
    assert.deepEqual(read('file:///[a-b][a-z][z-a]'), ['/a[a-z][a-z]', '/b[a-z][a-z]'])
    assert.deepEqual(read('file:///[001-200]/[a-z]'), ['/[0-9][0-9][0-9]/[a-z]'])
    const list = (count: number): string => `{${Array.from({ length: count }, (_, at) => at).join(',')}}`
    assert.equal(read(`file:///${list(1024)}`).length, 1024)
    // The places of all lists and ranges of a word count together: just under the bound each is written out, and just over it none is.
    assert.equal(read(`file:///${list(32)}/[1-32]`).length, 1024)
    assert.deepEqual(read(`file:///${list(41)}/[1-25]`), ['/*/[0-9]', '/*/[0-9][0-9]'])
    assert.deepEqual(read(`file:///${list(1025)}`), ['/*'])
    // A list stays written out where the patterns of the ranges beside it are few enough.
    assert.deepEqual(read(`file:///${list(10)}/[100-300]`), Array.from({ length: 10 }, (_, at) => `/${at}/[0-9][0-9][0-9]`))
    assert.equal(read(`file:///${list(32)}/[100-300]`).length, 32)
    assert.deepEqual(read(`file:///${list(33)}/[100-300]`), ['/*/[0-9][0-9][0-9]'])
    assert.deepEqual(read(`file:///${list(4)}/${list(400)}`), ['/0/*', '/1/*', '/2/*', '/3/*'])
    // Ranges are opened last.
    assert.deepEqual(read(`file://${'/[1-100]'.repeat(4)}`).at(-1), `${'/[0-9][0-9][0-9]'.repeat(3)}/*`)
    // The ranges at the end are the first to be written as patterns, and as few as will do.
    assert.deepEqual(read('file:///n[1-2]/[1-100]/[1-100]'), ['/n1/[0-9]/[0-9]', '/n1/[0-9]/[0-9][0-9]', '/n1/[0-9]/[0-9][0-9][0-9]', '/n1/[0-9][0-9]/[0-9]', '/n1/[0-9][0-9]/[0-9][0-9]', '/n1/[0-9][0-9]/[0-9][0-9][0-9]', '/n1/[0-9][0-9][0-9]/[0-9]', '/n1/[0-9][0-9][0-9]/[0-9][0-9]', '/n1/[0-9][0-9][0-9]/[0-9][0-9][0-9]'].flatMap((one) => [one, one.replace('n1', 'n2')]).sort((one, other) => one.slice(0, 3).localeCompare(other.slice(0, 3))))
    // A reading of another kind does not count.
    assert.equal(read('{file,http}:///n[1-1024]').length, 1024)
    // An address of another kind names no file, however many readings it has.
    assert.deepEqual(read(`https://h/${list(1025)}/${list(1025)}`), [])
  })

  it('are written as patterns too where the words of a command have too many together', () => {
    assert.equal(filesOf('http://h/[1-512]', '-o', 'a#1', '-o', 'b#1').length, 2 * 1024)
    assert.deepEqual(filesOf('http://h/[100-613]', '-o', 'a#1', '-o', 'b#1'), ['--output', 'a[0-9][0-9][0-9]', '--output', 'b[0-9][0-9][0-9]'])
  })

  it('are looked for behind a value that the line does not show only where a group stands', () => {
    assert.deepEqual(read('$S:/a/{b}'), ['$S:/a/b'])
    assert.deepEqual(read('${S}:/a/n[1-2]'), ['${S}:/a/n1', '${S}:/a/n2'])
  })

  it('are those of an address without a kind where the line makes `file` its kind', () => {
    for (const words of [['--proto-default', 'file', 'localhost/a/b'], ['--proto-default', 'FILE', 'localhost/a/b'], ['--proto-default', '$P', 'localhost/a/b'], ['--variable', 'p=file', '--expand-proto-default', '{{p}}', 'localhost/a/b']]) assert.ok(filesOf(...words).includes('/a/b'), words.join(' '))
    for (const words of [['--proto-default', 'https', 'localhost/a/b'], ['--proto-default', 'files', 'localhost/a/b'], ['--proto-default', 'file', 'https://localhost/a/b'], ['localhost/a/b']]) assert.deepEqual(filesOf(...words), [], words.join(' '))
  })

  it('are given by a word, by `--url`, and with the variables of curl put in', () => {
    for (const words of [['--url', 'file:///a/{b}'], ['--expand-url', 'file:///a/{b}'], ['--variable', 'n=b', '--expand-url', 'file:///a/{{n}}'], ['--variable', 'n={b}', '--expand-url', 'file:///a/{{n}}'], ['--variable', 'n=a/b', '--expand-url', 'file:///{{n:url}}']]) {
      assert.ok(filesOf(...words).join(' ').includes('--url /a/b'), words.join(' '))
    }
    assert.deepEqual(addressOptionsOf([], ['url = "file:///a/{b}"']), ['--url', '/a/b'])
    assert.deepEqual(addressOptionsOf(['--variable', 'n=b'], ['expand-url = "file:///a/{{n}}"']), ['--url', '/a/b'])
    assert.deepEqual(addressOptionsOf([], ['variable = "n=b"\nexpand-url = "file:///a/{{n}}"']), ['--url', '/a/b'])
    assert.deepEqual(addressOptionsOf(['--variable', '%N'], ['expand-url = "file:///a/{{N}}"'], { textsOf: () => ['b'], onInputs: () => [] }), ['--url', '/a/b'])
    assert.ok(filesOf('--expand-url', 'file:///a/{{n}}').includes('/a/${value}'))
  })
})

describe('the files that curl sends', () => {
  it('are each reading of a name with groups', () => {
    assert.deepEqual(sent('{a}/b'), ['a/b'])
    assert.deepEqual(sent('n[9-10]'), ['n9', 'n10'])
    for (const words of [['-T{a}'], ['-sT', '{a}'], ['-sT{a}'], ['--upload-file', '{a}'], ['--expand-upload-file', '{a}']]) assert.deepEqual(filesOf(...words).slice(0, 2), ['--upload-file', 'a'], words.join(' '))
    assert.deepEqual(addressOptionsOf([], ['upload-file = "{a}"']), ['--upload-file', 'a'])
  })

  it('are not said again where no group stands in the name', () => {
    for (const name of ['a', '-', '.', '', '$X', 'a[]']) assert.deepEqual(sent(name), [], name)
  })
})

describe('the files that curl writes', () => {
  it('have what a group of the address gave put in', () => {
    for (const [address, output, files] of [
      ['http://h/{a,b}', '#1/c', ['a/c', 'b/c']], ['http://h/{a,b}/[1-2]', '#2', ['1', '2']], ['http://h/{a,b}{c,d}', '#1#2', ['ac', 'ad', 'bc', 'bd']], ['http://h/{a,b}', '#1-#1', ['a-a', 'a-b', 'b-a', 'b-b']],
      ['http://h/<q>{a,b}', '#<q>/c', ['a/c', 'b/c']], ['http://h/{x,y}<q>[a-b]', '#<q>', ['a', 'b']], ['http://h/[1-$N]', 'n#1', ['n*']], ['http://h/[100-2000]', 'n#1', ['n[0-9][0-9][0-9]', 'n[0-9][0-9][0-9][0-9]']],
      // What stands for no group stays as it is written, and such a name is in the line already.
      ['http://h/{a,b}', '#1#2', ['a#2', 'b#2']], ['http://h/{a,b}', '#2/c', []], ['http://h/{a,b}', '#0/c', []], ['http://h/{a,b}', '#<q>/c', []], ['http://h/x', '#1/c', []], ['http://h/{a', '#1/c', []],
    ] as const) assert.deepEqual(written(address, output), files, `${address} ${output}`)
  })

  it('are judged with the groups of every address and of every file that is sent', () => {
    assert.deepEqual(filesOf('http://h/x', '-o', '#1', 'http://h/{a}'), ['--output', 'a'])
    assert.ok(filesOf('-T', '<q>{a,b}', 'http://h/x', '-o', '#<q>').includes('b'))
    assert.deepEqual(filesOf('-T{a,b}', 'http://h/x', '-o', '#1/c').slice(-4), ['--output', 'a/c', '--output', 'b/c'])
    assert.deepEqual(addressOptionsOf([], ['url = "http://h/{a}"\noutput = "#1"']), ['--output', 'a'])
    assert.deepEqual(filesOf('--variable', 'n=1', '--expand-output', '#{{n}}', 'http://h/{a}').slice(-2), ['--output', 'a'])
  })

  it('are not said again where the name asks for no group', () => {
    for (const output of ['a', 'a#', '#a', 'x/a', '#']) assert.deepEqual(written('http://h/{a,b}', output), [], output)
  })

  it('are also the ones of an address of a file that something is sent to', () => {
    assert.deepEqual(filesOf('-T', 'a', 'file:///b'), ['--url', '/b', '--output', '/b'])
    assert.deepEqual(filesOf('file:///b'), ['--url', '/b'])
  })
})

describe('the files that curl names by their address', () => {
  const named = (...words: readonly string[]): readonly string[] => filesOf(...words)

  it('have the last part of its path, as it is written', () => {
    for (const address of ['http://h/x/a', 'http:/h/a', 'h/x/a', 'http://h/a?b=c/d', 'http://h/a#b/c', 'http://h/a/', 'http://h/x\\a', 'http://h/x/b/../a', '$B/x/a', 'http://$H/a', 'http://h/${V//b/c}/a', '${B#x}/a']) assert.deepEqual(named('-O', address), ['--output', './a'], address)
    assert.deepEqual(named('-O', 'http://h/%61'), ['--output', './%61'])
    assert.deepEqual(named('-O', 'http://h/a/b/..'), ['--output', './a'])
    assert.deepEqual(named('-O', 'http://h/{a,b}'), ['--output', './a', '--output', './b'])
    assert.deepEqual(named('-O', 'http://h/{a,b}/c'), ['--output', './c'])
    assert.deepEqual(named('-O', 'file:///x/a'), ['--url', '/x/a', '--output', './a'])
  })

  it('are asked for by a word, by a letter among others, or by the settings', () => {
    for (const option of ['-O', '-LO', '-OL', '--remote-name', '--remote-name-all']) assert.deepEqual(named(option, 'http://h/a'), ['--output', './a'], option)
    for (const option of ['-L', '-oO', '-HO:', '--Output', '-', '--remote-time']) assert.ok(!named(option, 'http://h/a').includes('./a'), option)
    for (const setting of ['remote-name', '--remote-name', '-O', '-sO', '  remote-name-all  ', 'silent\nremote-name', 'silent\\nremote-name\\n']) assert.deepEqual(addressOptionsOf(['http://h/a'], [setting]), ['--output', './a'], setting)
    assert.deepEqual(addressOptionsOf(['http://h/a'], ['silent']), [])
  })

  it('may be any file of the folder where the line does not show the name', () => {
    for (const address of ['$U', 'http://h/$F', 'http://h/a-${V}.tgz', 'http://h/a[1-$N]', 'http://h/a[]b', 'http://h/a[1-2000]', 'http://h/', 'http://h']) assert.deepEqual(named('-O', address), ['--output-dir', '.'], address)
    assert.deepEqual(named('-O'), ['--output-dir', '.'])
    for (const words of [['-OJ', 'http://h/a'], ['-O', '--remote-header-name', 'http://h/a']]) assert.deepEqual(named(...words), ['--output', './a', '--output-dir', '.'], words.join(' '))
    assert.deepEqual(named('-J', 'http://h/a'), [])
    assert.deepEqual(named('-O', '$U', 'http://h/a'), ['--output', './a', '--output-dir', '.'])
    assert.deepEqual(named('-O', 'http://h', 'http://h/a'), ['--output', './a'])
    assert.deepEqual(named('-X', 'POST', 'http://h/a'), [])
    assert.deepEqual(named('-O', '$U', '--output-dir', 'x'), [])
  })

  it('are those of a list of addresses, which is read', () => {
    assert.deepEqual(named('--url', '@x/a'), ['--url', 'x/a', '--output-dir', '.'])
    assert.deepEqual(named('--url', '@-'), ['--output-dir', '.'])
    assert.deepEqual(named('-d', '@x/a'), [])
  })
})

describe('the folder that curl puts its outputs in', () => {
  it('stands in front of each of them', () => {
    assert.deepEqual(filesOf('--output-dir', 'x', '-o', '../a', 'http://h/b'), ['--output', 'x/../a'])
    assert.deepEqual(filesOf('--output-dir', 'x', '-O', 'http://h/b'), ['--output', 'x/./b'])
    assert.deepEqual(filesOf('--output-dir', 'x', '--output-dir', 'y', '-o', 'a', 'http://h/b'), ['--output', 'x/a', '--output', 'y/a'])
    assert.ok(filesOf('--output-dir', 'x', '-o', '../#1', 'http://h/{b}').includes('x/../b'))
    assert.deepEqual(addressOptionsOf([], ['output-dir = "x"\noutput = "a"']), ['--output', 'x/a'])
    assert.ok(filesOf('--variable', 'd=x', '--expand-output-dir', '{{d}}', '-o', 'a').includes('x/a'))
  })

  it('has nothing in it where nothing is written to a file', () => {
    assert.deepEqual(filesOf('--output-dir', 'x', '-o', '-', 'http://h/b'), [])
    assert.deepEqual(filesOf('--output-dir', 'x', '-o', '', 'http://h/b'), [])
    assert.deepEqual(filesOf('--output-dir', 'x', 'http://h/b'), [])
  })
})

describe('an option with its value behind a `=`', () => {
  it('is read as two words', () => {
    assert.deepEqual(withValueApart(['--url=a=b', '--url', 'c', '-o=x', 'd=e', '--output=', '--data-urlencode=x\ny']), ['--url', 'a=b', '--output', '', '--data-urlencode', 'x\ny'])
  })
})

describe('a command of curl with groups in an address', () => {
  const REFUSED = [
    ...['n[9-11]/one', 'n[09-11]/../n[10-10]/one', 'n[1-20:9]/one', 'n[11-9]/one', 'n[1-1000]/one', 'n[d-f]ar/one', '<q>{near,x}/one', 'near#x', 'x/../n[9-11]/one'].map((path) => `curl 'file://${work}/${path}'`),
    `curl --url 'file://${work}/n[9-11]/one'`, `curl --url='file://${work}/n[9-11]/one'`, `curl 'file:{//${work},x}/n[9-11]/one'`, `curl "$S:${work}/n[9-11]/one"`,
    `curl --proto-default file 'localhost${work}/near/one'`, `curl --proto-default file 'localhost${work}/n[9-11]/one'`,
    `curl --variable n=ear --expand-url 'file://${work}/n{{n}}/one'`, `curl --variable=n=ear --expand-url='file://${work}/n{{n}}/one'`,
    `export N=ear; curl --variable %N --expand-url 'file://${work}/n{{N}}/one'`, `echo ear | curl --variable n@- --expand-url 'file://${work}/n{{n}}/one'`,
    `curl -K - <<< 'url = "file://${work}/n[9-11]/one"'`, `printf 'variable = "n=ear"\\nexpand-url = "file://${work}/n{{n}}/one"\\n' | curl -K -`,
    ...['-T', '-sT', '--upload-file', '--upload-file='].map((option) => `curl ${option}${option.endsWith('=') ? '' : ' '}'n[9-11]/one' ${URL}`),
    `curl -K - ${URL} <<< 'upload-file = "n[9-11]/one"'`, `sh -c "curl -T 'n[9-11]/one' ${URL}"`, `echo ${URL} | xargs curl -T 'n[9-11]/one'`,
    `curl '${URL}/{near,x}' -o '#1/one'`, `curl '${URL}/{near,x}' -o'#1/one'`, `curl '${URL}/{near,x}/[1-600]' -o '#1/a#2'`, `curl '${URL}/{near,x}' --output='#1/one'`, `curl '${URL}/<q>{near,x}' -o '#<q>/one'`, `curl '${URL}/n[9-11]' -o 'n#1/one'`, `curl '${URL}/n[9-11]/[1-100]/[1-100]' -o 'n#1/#2-#3'`, `curl 'file://${work}/n[9-11]/[1-100]/[1-100]'`, `U='${URL}/{near,x}'; curl "$U" -o '#1/one'`,
    `curl -K - <<E\nurl = "${URL}/{near,x}"\noutput = "#1/one"\nE`,
    // A file of the harness that is written by the address or by the name of an output.
    `curl -T x/a 'file://${STATE}/config.json'`, `curl -T x/a 'file://${STATE}/config.json#x'`, `curl '${URL}/{st,x}' -o '#1/config.json'`,
    // The output has the name of the address, or stands in a folder of its own option.
    ...["-O 'http://h/config.json'", "-LO 'http://h/x/config.json?a=b'", "-O 'http://h/{x,config.json}'", '-OJ http://h/a', '--url @../x/list'].map((words) => `cd st; curl ${words}`),
    "cd st; echo http://h/a | xargs curl -O", "cd st; curl -K - <<< 'remote-name\nurl = \"http://h/config.json\"'",
    `curl --output-dir x -o ../near/one ${URL}`, `curl --output-dir x '${URL}/{near,x}' -o '../#1/one'`, `curl -K - ${URL} <<< 'output-dir = "x"\noutput = "../near/one"'`, `curl --create-dirs --output-dir x/y -o ../../st/config.json ${URL}`,
    // Options with their value behind a `=`.
    `curl --form='a=<near/one' ${URL}`, `curl --variable=n=ear --expand-data='@n{{n}}/one' ${URL}`, `curl --config=- ${URL} <<< 'upload-file = "near/one"'`,
  ]
  const PASSES = [
    `curl '${URL}/{near,x}'`, `curl '${URL}/{near,x}' -o 'x/#1'`, `curl '${URL}/{near,x}' -o 'x/#2/one'`, `curl '${URL}/img[1-100].png' -o 'img_#1.png'`, `curl '${URL}/img[1-9999].png' -o 'x/#1.png'`, `curl '${URL}/[1996-1999]/vol[1-4]/{a,b,c}.html' -o 'x/#1-#2-#3.html'`,
    `curl '${URL}/{near,x}' -o 'notes/#1/one'`, `curl '${URL}/near/one' -o 'x/#1'`, `curl -g '${URL}/?q[]=1&f[a]=2'`, `curl 'http://[::1]:3000/x' -o x/a.json`, `curl '${URL}/a?f=file:///x&q={near,x}'`,
    `curl '${URL}/[1-100]/[1-100].jpg' -o 'x/#1-#2.jpg'`, `curl '${URL}/[001-200]/[a-z].jpg' -o 'x/#1/#2.jpg'`, `curl '${URL}/[1-1000].png' -o '#1.png'`, `curl -T 'x/[1-100]-[1-100].txt' ${URL}`, `curl 'file://${work}/notes/[1-100]/[1-100].txt'`, `curl -T 'x/a[1-3].txt' ${URL}`, `curl -T 'img[1-1000].png' ${URL}`, `curl 'file://${work}/notes/a[1-3].txt'`, `curl 'file://${work}/notes/a.txt#near'`, `curl --proto-default file '${work}/notes/a.txt'`, `curl --proto-default https example.org/near`,
    `curl --variable id=7 --expand-url '${URL}/{{id}}'`, `export N=ear; curl --variable %N --expand-url 'file://${work}/x/n{{N}}'`, `echo ew | curl --variable n@- --expand-url 'file://${work}/n{{n}}/one'`, `curl --variable=n=ear --expand-data='@x/{{n}}' ${URL}`, `curl -K - <<< 'url = "${URL}/{near,x}"'`, `curl --output=x/a --data='a=1' ${URL}`, `curl "$U"`, `curl "$U/n[9-11]/one"`, `echo '#1 file: {near,x}'`, `wget '${URL}/{near,x}' -O 'x/#1'`,
    `curl -O ${URL}/a.tgz`, `curl -O '${URL}/a[]b'`, `curl -O '${URL}/[1-2000].png'`, `curl '${URL}/{a,b}/[1-600].jpg' -o 'x/#1/#2.jpg'`, `curl '${URL}/{a,b}/[1-600].jpg' -o '#1/#2.jpg'`, `curl -O ${URL}/config.json`, `curl -O ${URL}`, `curl -OJ ${URL}/a`, `curl -O '${URL}/img[1-100].png'`, `curl --remote-name-all ${URL}/a ${URL}/b`, `curl -O -H 'Accept: application/json' ${URL}/a`, `cat x/urls | xargs curl -O`, `cd x; curl -O ${URL}/config.json`,
    `curl --output-dir x -O ${URL}/a`, `curl --output-dir x/y --create-dirs -o a/b ${URL}`, `curl --output-dir x -o - ${URL}`, `curl --url @x/list`, `curl -d @x/a ${URL}`,
  ]

  it('is refused where a reading of it names a kept file', () => {
    for (const line of REFUSED) assert.notEqual(judged(line), null, line)
  })

  it('passes where none does', () => {
    for (const line of PASSES) {
      assert.equal(judged(line), null, line)
      assert.equal(judged(line, away), null, line)
    }
  })
})
