import assert from 'node:assert/strict'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { selfGuardReason } from '../src/hooks/self-guard.ts'
import { allCommands } from '../src/hooks/command-reach.ts'
import { withInputGiven } from '../src/hooks/given-by-input.ts'
import { foldersOfWget, namedByAddress } from '../src/hooks/wget-outputs.ts'
import { readWords, settingsAsWords } from '../src/hooks/wget-settings.ts'
import { paths } from '../src/store.ts'

/** The folders below are only names: nothing is made or read in them. */
const TOP = join(homedir(), 'made-up-folder')
const HARNESS = join(TOP, 'scrum')
const judged = (command: string, cwd = '/work/app'): string | null =>
  selfGuardReason({ tool_name: 'Bash', cwd, tool_input: { command } }, paths(HARNESS), { isStoreGuarded: true, isRuntimeGuarded: true, keys: { dirs: [join(TOP, 'agent-keys')], launchers: [] }, refusesUnknownTargets: true })
const refused = (lines: readonly string[], cwd?: string): void => { for (const line of lines) assert.notEqual(judged(line, cwd), null, line) }
const allowed = (lines: readonly string[], cwd?: string): void => { for (const line of lines) assert.equal(judged(line, cwd), null, line) }

const wordsOf = (line: string): readonly string[] => line.split(' ').map((word) => (word === "''" ? '' : word))
/** The files that the words name by their addresses. */
const files = (line: string): readonly string[] => namedByAddress(wordsOf(line)).filter((word) => word !== '--output-named')
/** The folders where a name is not shown, with a star behind one where the folders below count too. */
const folders = (line: string, isMoreGiven = false): readonly string[] => foldersOfWget(wordsOf(line), isMoreGiven).map(({ place, isBelowToo }) => `${place}${isBelowToo ? '/*' : ''}`)
/** A line for each row, with what it names and the folders it writes in. */
const table = (rows: readonly (readonly [string, readonly string[], (readonly string[])?])[]): void => {
  for (const [line, named, unshown = []] of rows) assert.deepEqual([files(line), folders(line)], [named, unshown], line)
}

describe('the name that `wget` takes from an address', () => {
  it('is the last part of its path, in the folder of the outputs', () => {
    table([
      ['http://h/a/b.txt', ['./b.txt']], ['h/b.txt', ['./b.txt']], ['http://u:p@h:80/a/b.txt#c', ['./b.txt']], ['http://h/%62%63.txt', ['./bc.txt']], ['http://h/a%2Fb', ['./a%2Fb']], ['http://h/a/../b', ['./b']],
      ['http://h/a?b=c/d', ['./a?']], ['http://h/', ['./index.html']], ['h', ['./index.html']], ['--default-page=x http://h/a/', ['./x']], ['http://h/a http://h/b http://h/a', ['./a', './b']],
      ['-P out http://h/a', ['out/a']], ['-Pout http://h/a', ['out/a']], ['--directory-prefix=out http://h/a', ['out/a']], ['--directory-pre out http://h/a', ['out/a']], ['-P a -P b http://h/x', ['a/x', 'b/x']], ["-P '' http://h/x", ['./x']],
      ['-- http://h/a', ['./a']], ['- http://h/a', ['./a']], ['--no-config http://h/a', ['./a']], ['ftp://h/a', ['./a']], ['http://$H/a', ['./a']], ['http://h/$V/a', ['./a']], ['-P $D http://h/a', ['$D/a', './a']], ['-P $D/out http://h/a', ['$D/out/a']],
    ])
  })
  it('has the host and the folders of the path in front where `wget` is told so', () => {
    table([
      ['-x http://h/a/b', ['./h/a/b']], ['--force-directories http://h:81/a/b', ['./h:81/a/b']], ['-x -nH http://h/a/b', ['./a/b']], ['-xnH http://h/a/b', ['./a/b']], ['-x -n H http://h/a/b', ['./a/b']],
      ['-x --no-host-directories --cut-dirs=1 http://h/a/b/c', ['./b/c']], ['-x --cut-dirs 9 http://h/a/b/c', ['./h/c']], ['--protocol-directories -x https://h/a', ['./https/h/a']], ['--protocol-directories http://h/a', ['./a']],
      ['-x -P out http://h/%61/b', ['out/h/a/b']], ['--directories http://h/a/b', ['./h/a/b']], ['-x http://u:p@h/a', ['./h/a']], ['--no-directories http://h/a/b', ['./b']],
      ['-x -nH --cut-dirs=$N http://h/a/b', [], ['./*']], ['-x http://$H/a', [], ['./*']], ['-x http://h/$V/a', [], ['./*']],
    ])
  })
  it('is not shown where the line or the other side decides it, and then the folder counts', () => {
    table([
      ['http://h/$X', [], ['.']], ['http://h/a-${X:-b/c}.txt', [], ['.']], ['$URL', [], ['.']], ['http://$H', [], ['.']], ['ftp://h/*.txt', [], ['.']], ['ftp://h/[ab]', [], ['.']], ['http://h/a* http://h/$X', ['./a*'], ['.']],
      ...['--content-disposition', '--trust-server-names', '--metalink-over-http', '-i list', '-ilist', '--input-file=list', '--input-file=off', '--input-metalink=list'].map((option) => [`${option} http://h/a`, [], ['.']] as const),
      ['-i list', [], ['.']], ['-P out $URL', [], ['out']], ['-P $D $URL', [], ['$D', '.']], ['-P $D/out $URL', [], ['$D/out']], ['--no-content-disposition http://h/a', ['./a']], ['--content-disposition=off http://h/a', ['./a']],
    ])
    assert.deepEqual(folders('-q', true), ['.'])
    assert.deepEqual(folders('-P out', true), ['out'])
    assert.deepEqual(folders('-q'), [])
  })
  it('is any below the folder where many pages are fetched, and below the host where that stands in front', () => {
    table([
      ['-r http://h/a', [], ['./h/*']], ['-qm http://h:81/a', [], ['./h:81/*']], ['--mirror http://h/a', [], ['./h/*']], ['-p http://h/a', [], ['./h/*']], ['--page-requisites -P out http://h/a', [], ['out/h/*']], ['--recurs http://h/a', [], ['./h/*']],
      ['-r -nH http://h/a', [], ['./*']], ['-r -H http://h/a', [], ['./*']], ['-r --span-hosts http://h/a', [], ['./*']], ['-r --protocol-directories http://h/a', [], ['./*']], ['-r $URL', [], ['./*']], ['-r http://$H/a', [], ['./*']],
      ['-r -i list', [], ['./*']], ['-r --trust-server-names http://h/a', [], ['./*']], ['-r -nd http://h/a', [], ['.']], ['-r --no-directories http://h/a', [], ['.']], ['-r -nd -x http://h/a', [], ['./*']], ['--no-recursive http://h/a', ['./a']],
    ])
  })
  it('is none where the line names the output, or keeps nothing', () => {
    table([...['-O x', '-Ox', '-qO x', '--output-document=x', '--output-doc x', '--spider'].flatMap((option) => [[`${option} http://h/a $URL`, []], [`-r ${option} http://h/a`, []]] as const), ['--no-spider http://h/a', ['./a']], ['--version', []]])
  })
  it('is not shown where a switch that decides it is given both ways, or by a value that is not shown', () => {
    table([
      ...['-x -nd', '-nd -x', '-x -nH --host-directories', '-x --protocol-directories --no-protocol-directories', '--spider --no-spider', '--spider --spider=off', '--spider=$X', '-r --no-recursive', '-r --mirror=off', '-p --page-requisites=no', '--directories --no-directories', '-r -x -nd'].map((option) => [`${option} http://h/a`, [], ['./*']] as const),
      ['-x --force-directories http://h/a', ['./h/a']], ['--spider --spider http://h/a', []], ['--spider=n http://h/a', ['./a']], ['--spider= http://h/a', ['./a']],
      ['-x --cut-dirs=1 --cut-dirs=2 http://h/a/b/c', [], ['./*']], ['-x -nH --cut-dirs=1 --cut-dirs=1 http://h/a/b', ['./b']], ['--default-page=x --default-page=y http://h/', [], ['.']], ['--default-page=x --default-page=y http://h/a', ['./a']],
    ])
  })
  it('is read from an option cut short to a few letters', () => {
    table([['--mi http://h/a', [], ['./h/*']], ['-x --cu 1 -nH http://h/a/b', ['./b']], ['--refe a/b http://h/a', ['./a']]])
  })
  it('stands where the line is with an empty folder, and is none for a word without a host', () => {
    table([['-P /tmp/x --directory-prefix= http://h/a', ['/tmp/x/a', './a']], ['--directory-prefix= $URL', [], ['.']], ['/a/b/', []], ['-x /a/b', []], ['-r /a/b', []]])
  })
  it('is not shown for a word that is joined to the address of `--base`', () => {
    table([
      ['--base http://h/a/ /b', [], ['.']], ['--base=http://h/ b', ['./index.html'], ['.']], ['-B http://h/ b', ['./index.html'], ['.']], ['-x -B http://h/ /a/b', [], ['./*']], ['-B http://h/ http://k/b', ['./b']], ['-B http://h/ FTP://k/b', ['./b']],
    ])
  })
  it('is looked for behind a switch whose name begins the one of an option with a value', () => {
    for (const name of ['dns-cache', 'hpkp', 'hsts', 'hsts-preload', 'netrc', 'ocsp', 'proxy']) assert.deepEqual([files(`--${name} http://h/a`), files(`--${name}=on http://h/a`), files(`--no-${name} http://h/a`)], [['./a'], ['./a'], ['./a']], name)
  })
  it('is not looked for in the value of another option', () => {
    assert.deepEqual(readWords(['--output-named', '$D/a', 'http://h/a']).addresses, ['http://h/a'])
    table([
      ['-U a/b --header $H -t 3 http://h/a', ['./a']], ['--user-agent a/b --header=$H http://h/a', ['./a']], ['-qO- http://h/a', []], ['--limit-rate $R http://h/a', ['./a']], ['-nv -nc http://h/a', ['./a']], ['-n v http://h/a', ['./a']], ['-4 http://h/a', ['./a']],
    ])
  })
})

/** The options that name a file or a folder, and the others that take a value (`wget --help`, `wget2 --help`). */
const PLACES = [
  'post-file', 'body-file', 'input-file', 'input-metalink', 'load-cookies', 'ca-certificate', 'ca-directory', 'certificate', 'private-key', 'crl-file', 'egd-file', 'random-file', 'config',
  'netrc-file', 'dns-cache-preload', 'hsts-preload-file', 'gnupg-homedir', 'plugin-dirs', 'local-plugin', 'output-document', 'output-file', 'append-output', 'directory-prefix', 'save-cookies',
  'rejected-log', 'warc-file', 'warc-tempdir', 'warc-dedup', 'hsts-file', 'hpkp-file', 'ocsp-file', 'tls-session-file',
]
const OTHERS = [
  'accept', 'accept-regex', 'bind-address', 'bind-dns-address', 'body-data', 'certificate-type', 'ciphers', 'compression', 'connect-timeout', 'dns-servers', 'dns-timeout', 'domains',
  'dot-style', 'exclude-directories', 'exclude-domains', 'follow-tags', 'ftp-password', 'ftp-user', 'header', 'http-passwd', 'http-password', 'http-user', 'ignore-tags', 'include-directories',
  'level', 'limit-rate', 'local-encoding', 'max-redirect', 'metalink-index', 'method', 'password', 'pinnedpubkey', 'post-data', 'prefer-family', 'preferred-location', 'private-key-type', 'progress',
  'proxy-passwd', 'proxy-password', 'proxy-user', 'quota', 'read-timeout', 'referer', 'regex-type', 'reject', 'reject-regex', 'remote-encoding', 'report-speed', 'restrict-file-names',
  'retry-on-http-error', 'secure-protocol', 'start-pos', 'timeout', 'tries', 'use-askpass', 'user', 'user-agent', 'wait', 'waitretry', 'warc-header', 'warc-max-size',
]
/** The options that say how the outputs are named: with a value, and without one. */
const BY_VALUE = ['base', 'cut-dirs', 'default-page', 'execute']
const SWITCHES = [
  'recursive', 'mirror', 'page-requisites', 'force-directories', 'directories', 'host-directories', 'protocol-directories', 'span-hosts', 'content-disposition', 'trust-server-names',
  'metalink-over-http', 'spider',
]
describe('an option of `wget` that takes a value', () => {
  it('takes the next word, which is no address then, or the rest of its own', () => {
    for (const name of [...PLACES, ...OTHERS, ...BY_VALUE]) {
      assert.deepEqual(readWords([`--${name}`, 'a', 'b']), { given: [{ name, isOff: false, value: 'a' }], addresses: ['b'] }, name)
      assert.deepEqual(readWords([`--${name}=a`, 'b']), { given: [{ name, isOff: false, value: 'a' }], addresses: ['b'] }, name)
    }
    for (const letter of 'aABDeiIlnoOPQRtTUwXY') assert.deepEqual([readWords([`-q${letter}`, 'a', 'b']).addresses, readWords([`-q${letter}a`, 'b']).addresses], [['b'], ['b']], letter)
  })
  it('is a setting too where it names a file or a folder, or says how the outputs are named', () => {
    for (const name of [...PLACES, ...BY_VALUE]) assert.deepEqual(settingsAsWords(`${name.replaceAll('-', '_')} = a`), [`--${name}`, 'a'], name)
    for (const name of OTHERS) assert.deepEqual(settingsAsWords(`${name}=a`), [], name)
    for (const name of SWITCHES) assert.deepEqual([settingsAsWords(`${name.replaceAll('-', '_')} = on`), settingsAsWords(`${name}=off`)], [[`--${name}`], [`--no-${name}`]], name)
  })
})

describe('a setting of `wget`', () => {
  it('is the option of the line that sets the same thing', () => {
    const rows: readonly (readonly [string, readonly string[]])[] = [
      ['output_document = a b', ['--output-document', 'a b']], ['  Output-Document=a  ', ['--output-document', 'a']], ['outputdocument=a', ['--output-document', 'a']], ['logfile=a', ['--output-file', 'a']], ['dir_prefix=a', ['--directory-prefix', 'a']], ['input=a', ['--input-file', 'a']],
      ['warc_cdx_dedup=a', ['--warc-dedup', 'a']], ['recursive = on', ['--recursive']], ['recursive=OFF', ['--no-recursive']], ['dirstruct=off', ['--no-directories']], ['add_hostdir=0', ['--no-host-directories']], ['# output_document=a', []], ['robots=off', []], ['output_document=', []], ['dir_prefix=', ['--directory-prefix', '']], ['recursive=n', ['--no-recursive']], ['a line of text', []],
      // The other way to write them, that of `wget2`.
      ['output-document "a \\"b"', ['--output-document', '"a \\"b"', '--output-document', 'a "b']], ["--output-document='a'", ['--output-document', "'a'", '--output-document', 'a']], ['recursive', ['--recursive']], ['no-directories', ['--no-directories']], ['include a', ['--config', 'a']],
      ['quiet=on\nlogfile=a\nlogfile=b', ['--output-file', 'a', '--output-file', 'b']], ['quiet=on\\nlogfile=a', ['--output-file', 'a']], ['logfile=a\\\nb', ['--output-file', 'a\\', '--output-file', 'ab']],
    ]
    for (const [text, words] of rows) assert.deepEqual(settingsAsWords(text), words, text)
  })
  it('is judged where the line gives it, or a file of them that it writes', () => {
    const lines = (setting: string): readonly string[] => [
      `wget -e ${setting} http://h/x`, `wget -qe ${setting} http://h/x`, `wget --execute=${setting} http://h/x`, `wget --exec ${setting} http://h/x`, `wget2 -e ${setting} http://h/x`, `wget -e robots=off -e ${setting} -- http://h/x`,
      `echo ${setting} > rc; wget --config=rc http://h/x`, `echo ${setting} > rc; wget --conf rc http://h/x`, `echo ${setting} > a/rc && WGETRC=a/rc wget http://h/x`, `echo ${setting} > rc; export WGETRC=rc; wget http://h/x`, `echo ${setting} > rc; SYSTEM_WGETRC=rc wget http://h/x`,
      `echo ${setting} >> ~/.wgetrc; wget http://h/x`, `echo ${setting} > ~/.config/wget/wget2rc; wget2 http://h/x`, `echo ${setting} > ~/.wget2rc; wget2 http://h/x`, `echo ${setting} | sudo tee /etc/wgetrc; wget http://h/x`, `echo ${setting} > a/rc; WGET2RC=a/rc wget2 http://h/x`, `echo ${setting} > a/rc; SYSTEM_WGET2RC=a/rc wget2 http://h/x`, `wget --config=/dev/stdin http://h/x <<< ${setting}`, `echo ${setting} | wget --config=/dev/stdin http://h/x`, `wget --config=/dev/stdin http://h/x <<E\nquiet=on\n${setting}\nE`,
    ]
    for (const setting of ['output_document', 'logfile', 'save-cookies']) {
      refused(lines(`${setting}=${HARNESS}/config.json`))
      allowed(lines(`${setting}=/tmp/a.json`))
    }
    refused(lines(`dir_prefix=${HARNESS}`))
    refused(lines('default_page=config.json').map((line) => line.replaceAll('h/x', 'h/')), HARNESS)
    allowed(lines('default_page=a.json').map((line) => line.replaceAll('h/x', 'h/')), HARNESS)
    refused(lines('content_disposition=on'), HARNESS)
    allowed(lines('content_disposition=off'), HARNESS)
    // A text that is no setting of the command takes nothing away from what the others say, nor from the words alone.
    for (const other of ['spider = on', 'dir_prefix = /tmp/x', 'output_document = /tmp/x']) {
      refused([`echo '${other}' > note; echo a > .wgetrc; wget http://h/config.json`, `echo '${other}' > note; echo content_disposition=on > .wgetrc; wget http://h/x`, `echo '${other}' > .wgetrc; wget http://h/config.json`], HARNESS)
      allowed([`echo '${other}' > note; echo a > .wgetrc; wget http://h/a.json`], HARNESS)
    }
    // One text of several takes nothing away from what the others say together.
    const add = (setting: string): string => `echo '${setting}' >> .wgetrc`
    for (const other of ['spider = on', 'output_document = /tmp/x', 'dir_prefix = /tmp/x', 'protocol_directories = on', 'default_page = x', 'recursive = on']) {
      refused([
        `echo '${other}' > note; ${add('dir_prefix = ..')}; ${add('default_page = config.json')}; wget http://h/`,
        `${Array.from({ length: 20 }, (_, at) => `echo dir_prefix=/tmp/${at} > note`).join('; ')}; echo '${other}' > note; ${add('content_disposition = on')}; wget http://h/x`,
      ], join(HARNESS, 'talk'))
      refused([`echo '${other}' > note; ${add('dirstruct = on')}; ${add('add_hostdir = off')}; wget http://h/talk/a.json`], HARNESS)
      allowed([`echo '${other}' > note; ${add('content_disposition = on')}; wget http://h/x`], '/tmp/y')
      // The way out that the reason names: the folder in the command itself.
      allowed([`echo '${other}' > note; ${add('content_disposition = on')}; wget -P /tmp/x http://h/x`], HARNESS)
      // The folder is the command's own and lies above the harness's, so only what the settings say together refuses the last one.
      const above = `wget -P ${homedir()} http://h/made-up-folder/scrum/talk/a.json`
      allowed([above, `echo '${other}' > note; ${above}`])
      refused([`echo '${other}' > note; ${add('dirstruct = on')}; ${add('add_hostdir = off')}; ${above}`])
    }
    // A file that the line writes and `wget` does not read.
    allowed([`echo output_document=${TOP}/x.json > rc; wget --config=rc2 http://h/x`])
  })
})

describe('the command that is judged with the settings', () => {
  const given = (line: string): readonly string[] => withInputGiven(allCommands(line)).filter(({ isGiven }) => isGiven === true).map(({ words }) => words.join(' '))
  it('has the settings and the names that come of them, once for each way to read them', () => {
    assert.deepEqual(given('wget -e default_page=a http://h/'), ['wget -e default_page=a http://h/ --output-named ./index.html', 'wget -e default_page=a http://h/ --default-page a --output-named ./a'])
    assert.deepEqual(given('wget -e spider=on -e dir_prefix=b -e recursive=off http://h/a'), [
      '--output-named ./a', '--spider --directory-prefix b --no-recursive', '--directory-prefix b --no-recursive --directory-prefix . --output-named b/a --output-named ./a',
      '--directory-prefix b --no-recursive --directory-prefix . --directories --no-directories',
    ].map((words) => `wget -e spider=on -e dir_prefix=b -e recursive=off http://h/a ${words}`))
    assert.equal(given('wget -e spider=on -e dir_prefix=b http://h/a').length, 4)
  })
})

describe('a line of `wget`', () => {
  it('gets the answer that the same name would get written out', () => {
    refused(['wget http://h/config.json', 'wget -c http://h/a/config.json', 'wget "$URL"', 'wget -i list', 'wget -r -nd http://h/', 'xargs -n1 wget < list', 'cat list | sudo xargs wget -q', 'echo http://h/config.json | xargs wget'], HARNESS)
    refused(['wget -x http://scrum/config.json', 'wget -r http://scrum/', 'wget -r -nH http://h/', 'wget -r "$URL"', 'wget -P scrum http://h/config.json', `wget -P ${HARNESS} http://h/config.json`], TOP)
    refused(['wget -r -nH http://h/', 'wget -m "$URL"'], homedir())
    refused(['cd ~/made-up-folder/scrum && wget http://h/config.json', 'cd ~/made-up-folder/scrum && wget "$URL"'])
  })
  it('that writes elsewhere, or an ordinary name, goes through', () => {
    allowed(['wget http://h/a.iso', 'wget http://h/xargs', 'wget --hsts --proxy http://h/a.iso', 'wget -c http://h/a.tar.gz', 'wget -P /tmp/x "$URL"', 'wget -P out "$URL"', 'wget -r -P /tmp/x http://h/', 'wget -r http://h/docs/', 'cat list | xargs wget -P /tmp/x', 'wget --spider "$URL"', 'cd /tmp/x && wget "$URL"', 'wget -U a/b --header "A: $T" http://h/a.iso'], HARNESS)
    allowed(['wget http://h/config.json', 'wget -r http://h/docs/', 'wget -mk -np http://h/docs/'], TOP)
    allowed(['wget "$URL"', 'wget http://h/config.json', 'wget -r http://h/docs/', 'wget -i list'], homedir())
    allowed(['wget -r -nH http://h/', 'wget "$URL"', 'wget -i list', 'wget http://h/config.json'])
  })
  it('of many words is read in time', () => {
    const before = process.cpuUsage()
    for (const words of [Array(50_000).fill('http://h/a'), Array(50_000).fill('-r'), Array(50_000).fill('--dir'), [`http://h/${'a/'.repeat(50_000)}`], [`http://h/${'%'.repeat(100_000)}`], [`$${'{'.repeat(100_000)}`]]) foldersOfWget(words, false)
    readWords([`-${'q'.repeat(100_000)}`])
    settingsAsWords(`a${' '.repeat(100_000)}=${' '.repeat(100_000)}b`)
    settingsAsWords(`${'-'.repeat(100_000)}"`)
    const { user, system } = process.cpuUsage(before)
    assert.ok((user + system) / 1e6 < 5, `${(user + system) / 1e6} s`)
  })
})
