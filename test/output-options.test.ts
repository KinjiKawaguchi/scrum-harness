import assert from 'node:assert/strict'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { namedForOutput } from '../src/hooks/output-options.ts'
import { selfGuardReason } from '../src/hooks/self-guard.ts'
import { UNKNOWN_READER_REASON } from '../src/hooks/store-readers.ts'
import { paths } from '../src/store.ts'

/** The folders below are only names: nothing is made or read in them. */
const TOP = join(homedir(), 'made-up-folder')
/** A folder that is not in the home: there the folder above the harness's may be named by itself, so that only the whole path decides. */
const ELSEWHERE = '/made-up/top'
const judged = (command: string, top = TOP): string | null =>
  selfGuardReason({ tool_name: 'Bash', cwd: '/work/app', tool_input: { command } }, paths(join(top, 'scrum')), { isStoreGuarded: true, isRuntimeGuarded: true, keys: { dirs: [join(top, 'agent-keys')], launchers: [] }, refusesUnknownTargets: true })
/** A line with its file in place of `@`, the folder of the file in place of `@D`, and its name in place of `@N`. */
const at = (line: string, folder: string, name: string): string => line.replaceAll('@D', folder).replaceAll('@N', name).replaceAll('@', folder === '.' ? name : `${folder}/${name}`)

/** What names a file or a folder for output, by interpreter. */
const OUTPUT: Readonly<Record<string, readonly string[]>> = {
  'node, by an option': [
    'node --cpu-prof --cpu-prof-name=@ -e 1', 'node --cpu-prof --cpu-prof-dir=@D --cpu-prof-name=@N -e 1', 'node --heap-prof --heap-prof-name @ -e 1', 'node --trace-event-categories=node --trace-event-file-pattern=@ -e 1', 'node --snapshot-blob=@ --build-snapshot a.js',
    'node --test --test-reporter=tap --test-reporter-destination=@ a.test.js', 'node --test --test-rerun-failures=@ a.test.js', 'node --tls-keylog=@ tls.js', 'node --prof --logfile=@ --no-logfile-per-isolate -e 1', 'node --redirect-code-traces --redirect-code-traces-to=@ --trace-deopt hot.js',
    'node --trace-turbo --trace-turbo-cfg-file=@ hot.js', 'node --trace-turbo --trace-turbo-path=@D hot.js', 'node --diagnostic-dir=@D --cpu-prof -e 1', 'node --perf-prof --perf-prof-path=@D hot.js', 'node --redirect-warnings=@ warn.js', 'node --redirect-warnings @ warn.js',
    'node --report-uncaught-exception --report-filename=@ throw.js', 'node --report-uncaught-exception --report-dir @D throw.js', 'node --localstorage-file=@ store.js', 'node --title x --cpu-prof --cpu-prof-name=@ a.js', 'node -r ./a.js --cpu-prof-name=@ b.js', 'node --cpu_prof_dir ./x --cpu_prof_name=@ a.js', 'node --env_file ./x --redirect_warnings @ warn.js', 'node --not-known-yet 5 --cpu-prof-name=@ a.js', ...['-e', '-p', '-pe', '--eval', '--print'].map((option) => `node ${option} 1 --cpu-prof --cpu-prof-name=@`),
  ],
  'bun and deno, by an option': [
    'bun --cpu-prof --cpu-prof-name=@ a.js', 'bun build a.js --outfile=@', 'bun build a.js --outfile @', 'bun build a.js --outdir=@D', 'bun build as.js --outdir=@D --asset-naming=@N', 'bun --cwd=@D build a.js --outfile=@N', 'bun --cwd @D --cpu-prof --cpu-prof-name=@N a.js', 'bun -c build a.js --outfile=@', 'bun --config build a.js --outfile=@', 'deno install --root=@D a.js', 'bun build a.js --outdir=o --metafile=@', 'bun --smol build a.js --outfile @', 'bun run --cpu-prof-name=@ a.js', 'bun --smol run --cpu-prof-name=@ a.js',
    'bun test --reporter=junit --reporter-outfile=@ a.test.js', 'bun test a.test.js --coverage --coverage-dir=@D', 'bun pm pack --filename=@', 'bun pm pack --destination=@D', 'deno compile -o @ a.js', 'deno compile -o@ a.js', 'deno compile --output=@ a.js', 'deno run --coverage=@D a.js', 'deno run --lock=@ --frozen=false a.js', 'deno test --junit-path=@ a.test.js',
    'deno run --v8-flags=--log,--logfile=@,--no-logfile-per-isolate a.js',
  ],
  'perl, ruby and php, by an option': [
    'perl -MO=Xref,-o@ a.pl', 'perl -W -MO=Xref,-o@ a.pl', 'ruby -p --crash-report=@ a.rb', 'ruby -W -c --crash-report=@ a.rb', 'ruby -I lib -r set --crash-report=@ a.rb', 'ruby --yjit --yjit-log=@ hot.rb', 'ruby --zjit --zjit-stats=@ hot.rb', 'ruby --crash-report=@ crash.rb', 'php -d mail.log=@ a.php', 'php -B 1 -d mail.log=@ a.php', 'php -R 1 -d mail.log=@', 'ruby -E utf-8 --crash-report=@ a.rb', 'php -d session.save_path=@D a.php', 'php -dopcache.file_cache=@D a.php', 'php -d log_errors=1 -d error_log=@ a.php',
  ],
  'python, by an option or a module': [
    'python3 -X pycache_prefix=@D imp.py', 'python3 -Xpycache_prefix=@D imp.py', 'python3 -W ignore -X pycache_prefix=@D imp.py', 'python3 -m trace --count --coverdir=@D a.py', 'python3 -m zipfile -e a.zip @D', 'python3 -mzipfile --extract a.zip @D', 'python3 -Im tarfile -e a.tar @D', 'python3 -m tarfile --extract=a.tar @D',
    'cd @D && python3 -m tarfile -e /tmp/a.tar', 'python3 -m tarfile --filter data -e a.tar @D', 'python3 -m zipfile --metadata-encoding utf-8 -e a.zip @D', 'python3 -m tarfile -ve a.tar @D', 'cd @D && python3 -m tarfile -e/tmp/a.tar', 'cd @D && python3 -m tarfile -ve /tmp/a.tar', 'cd @D && python3 -m tarfile --filter data -e /tmp/a.tar', 'cd @D && python3 -m tarfile --extract=/tmp/a.tar', 'python3 -m pytest --junitxml=@', 'python3 -m pytest --log-file @', 'python3 -m pytest -o log_file=@', 'python3 -m pytest -o cache_dir=@D', 'python3 -m pytest -c a.ini --debug=@', 'python3 -m mypy --config-file=a.ini --junit-xml=@ a.py', 'python3 -m uu a.js @', 'python3 -m pip --log @ config list', 'python3 -m pip --log=@ config list', 'python3 -m pip download -d @D x', 'python3 -m pip install --target=@D x',
  ],
  'a variable of the environment': [
    'NODE_OPTIONS="--cpu-prof --cpu-prof-name=@" node -e 1', "NODE_OPTIONS='--redirect-warnings=\"@\"' node warn.js", 'NODE_OPTIONS=--redirect-warnings=@ npm test', 'NODE_REDIRECT_WARNINGS=@ node warn.js', 'env NODE_REDIRECT_WARNINGS=@ node warn.js', 'export NODE_REDIRECT_WARNINGS=@; node warn.js', 'export NODE_OPTIONS+=" --redirect-warnings=@"; node warn.js', 'NODE_V8_COVERAGE=@D node a.js',
    'NODE_COMPILE_CACHE=@D node a.js', 'NODE_REPL_HISTORY=@ node', 'RUBYOPT=--yjit-log=@ ruby hot.rb', 'RUBY_CRASH_REPORT=@ ruby crash.rb', 'PERLDB_OPTS="NonStop=1 TTY=@" perl -d a.pl', 'PYTHONPYCACHEPREFIX=@D python3 imp.py', 'PIP_LOG=@ python3 -m pip config list', 'DENO_DIR=@D deno run a.js', 'SSLKEYLOGFILE=@ python3 a.py',
    'BUN_OPTIONS=--cpu-prof-name=@ bun a.js', 'npm_config_cache=@D npm test', 'npm_config_userconfig=@ npm config set fund=false', 'NPM_CONFIG_GLOBALCONFIG=@ npm config set -g fund=false', 'npm_config_prefix=@D npm install -g ./pkg', 'BUN_INSTALL=@D bun install -g x', 'COVERAGE_FILE=@ pytest',
  ],
}
/** What only reads a file, or is given to a script: judged by the script's code, not here. */
const READS = [
  'node --env-file=@ a.js', 'node --env-file @ a.js', 'node a.js --cpu-prof-name=@', 'node ./a.js @', 'node --test a.test.js --note=@', 'bun a.js --note=@', 'python3 -m json.tool @', 'python3 -m pytest -c @', 'python3 -m zipfile -l @', 'python3 -m zipfile -c out.zip @', 'python3 a.py -d @', 'python3 -m cProfile -s time a.py @',
  'NODE_EXTRA_CA_CERTS=@ node a.js', 'OUT=@; node a.js', 'python3 -mjson.tool @', 'node -- a.js --cpu-prof-name=@', 'node build --x=@', 'node --no-warnings a.js --x=@', 'node --no-warnings bin/a --x=@', ...['-e', '-p', '--eval', '--print'].map((option) => `node ${option} '"x @ y"'`), ...['-B', '-R'].map((option) => `php ${option} '"x @ y"'`), 'node --env_file=@ a.js', "ruby -rfileutils -e 'puts 1' @", "perl -MJSON -0777 -ne 'print JSON->new->decode($_)->{new}' @", 'node --stack-size=100 @', 'node run --x=@', 'python3 -m profile -s time a.py @', 'python3 -m trace --count a.py @', 'python3 -m pickletools @', 'python3 -m zipapp @ -o out',
]
/** Lines whose place is a variable that the line does not show: only an option that says that it writes is judged. */
const OF_A_VARIABLE = ['python3 -m zipfile -e $ARCHIVE out', 'python3 -m tarfile --filter data -e $ARCHIVE out', 'python3 -m pytest $DIR', 'python3 -m pip show $PACKAGE', 'node --import=$HOOK a.js', 'node --max-old-space-size=$SIZE a.js', 'NODE_OPTIONS="$NODE_OPTIONS --no-warnings" npm test', 'node --test $FILES', 'python3 -W $LEVEL a.py', 'ruby -I $LIB a.rb']

describe('a file that an interpreter is told to write by something other than its code', () => {
  for (const [by, lines] of Object.entries(OUTPUT)) {
    it(`is refused where it is a file of the harness: ${by}`, () => {
      for (const line of lines) {
        assert.notEqual(judged(at(line, join(TOP, 'scrum'), 'config.json')), null, line)
        assert.notEqual(judged(`cd ${join(TOP, 'scrum')}; ${at(line, '.', 'config.json')}`), null, `in the folder: ${line}`)
        assert.notEqual(judged(at(line, join(TOP, 'agent-keys'), 'one.key')), null, `a key: ${line}`)
      }
    })
    it(`is let through where it is a file of the project: ${by}`, () => {
      for (const line of lines) for (const folder of ['/work/app/out', 'out', '.']) assert.equal(judged(at(line, folder, 'o.json')), null, at(line, folder, 'o.json'))
    })
  }

  it('is put together from the folder in one place and the name in another', () => {
    for (const line of [
      'node --cpu-prof --cpu-prof-dir=@D --cpu-prof-name=@N a.js', 'node --cpu-prof --cpu-prof-name @N --cpu-prof-dir @D a.js', 'node --heap-prof --heap-prof-dir=@D --heap-prof-name=@N a.js', 'node --report-uncaught-exception --report-dir=@D --report-filename=@N a.js', 'bun --cpu-prof --cpu-prof-dir=@D --cpu-prof-name=@N a.js',
      'bun build a.js --outdir=@D --entry-naming=@N', 'bun build a.js --outdir=@D --asset-naming=@N', "bun build a.js --outdir=@D '--asset-naming=[dir]/@N'", 'bun --cwd=@D build a.js --outfile=@N', 'bun --cwd @D build a.js --outfile=@N', 'ruby -C @D --yjit --yjit-log=@N a.rb', 'ruby -X @D --yjit --yjit-log=@N a.rb',
      'NODE_OPTIONS="--cpu-prof --cpu-prof-dir=@D --cpu-prof-name=@N" npm test', 'NODE_OPTIONS=--cpu-prof-dir=@D node --cpu-prof --cpu-prof-name=@N a.js', 'export NODE_OPTIONS="--cpu-prof-dir=@D --cpu-prof-name=@N"; node a.js',
    ]) for (const [folder, name] of [['scrum', 'config.json'], ['agent-keys', 'one.key']] as const) {
      for (const top of [TOP, ELSEWHERE]) assert.notEqual(judged(at(line, top, `${folder}/${name}`), top), null, at(line, top, `${folder}/${name}`))
      assert.equal(judged(at(line, '/work/app', `${folder}/${name}`)), null, at(line, '/work/app', `${folder}/${name}`))
    }
    for (const line of ["bun build a.js --outdir=@D '--entry-naming=scrum/config.[ext]'", "bun build a.js --outdir=@D '--asset-naming=scrum/[name].json'", "bun build a.js '--asset-naming=@D/scrum/[name].json'", "cd @D/scrum && bun build a.js '--asset-naming=[dir]/config.json'", 'node --cpu-prof-dir=@D/scrum --cpu-prof-name=config.json a.js'])
      assert.notEqual(judged(at(line, ELSEWHERE, ''), ELSEWHERE), null, line)
    for (const line of ['bun --cwd=scrum build a.js --outdir=@D', 'bun build a.js --outdir=@D --outfile=/scrum/config.json', 'bun build a.js --outdir=@D', 'ruby -X @D/scrum a.rb', 'ruby -C @D/scrum a.rb']) assert.equal(judged(at(line, ELSEWHERE, ''), ELSEWHERE), null, line)
    assert.notEqual(judged('node --cpu-prof-dir=scrum --cpu-prof-name=scrum a.js', '/work/app/scrum'), null, 'the same name twice')
    for (const line of ['bun --cwd=@D/scrum run x', 'bun --cwd @D/scrum test a.test.js', 'node -C @D/scrum a.js']) assert.equal(judged(at(line, TOP, '')), null, line)
  })

  it('is the folder of an archive only where the line names it, or names none', () => {
    for (const line of ['python3 -m zipfile -e a.zip out', 'python3 -m tarfile --filter data -e a.tar out', 'python3 -m tarfile -e/tmp/a.tar out']) assert.equal(judged(`cd ${TOP}; ${line}`), null, line)
    for (const line of ['python3 -m tarfile --extract /tmp/a.tar', 'python3 -m tarfile -ve /tmp/a.tar', 'python3 -m zipfile -e /tmp/a.zip']) assert.notEqual(judged(`cd ${ELSEWHERE}/scrum; ${line}`, ELSEWHERE), null, line)
    for (const line of ['python3 -m zipfile -l a.zip', 'python3 -m tarfile -t a.tar']) assert.equal(judged(`cd ${join(TOP, 'scrum')}; ${line}`), null, line)
  })

  it('is not one that is only read, or that a script is given', () => {
    assert.equal(judged(at('echo --note=a,@', join(TOP, 'agent-keys'), 'one.key')), null, 'a program that runs none of its words')
    // No line of these is taken for output. A store file goes to an interpreter only where all its code is in the line, so the others are refused as a program that is not known to only read.
    for (const line of READS) {
      assert.equal(judged(at(line, join(TOP, 'scrum'), 'config.json')), /^(?:python3 -m ?json\.tool |python3 -m zipfile -l |NODE_EXTRA_CA_CERTS=|OUT=|node (?:-e|-p|--eval|--print) |php -[BR] )/.test(line) ? null : UNKNOWN_READER_REASON, line)
      assert.equal(judged(at(line, '/work/app/out', 'o.json')), null, line)
    }
  })

  it('is found behind an option that takes a word, and behind the words of a subcommand', () => {
    const valued = [
      'allow-fs-write', 'bench-reporter', 'build-sea', 'build-snapshot-config', 'conditions', 'console-depth', 'cpu-prof-interval', 'crash-report', 'debug-port', 'diagnostic-dir', 'disable-proto', 'disable-warning', 'dns-result-order', 'elide-lines', 'encoding', 'external-encoding', 'internal-encoding',
      'experimental-package-map', 'experimental-sea-config', 'experimental-test-isolation', 'experimental-test-tag-filter', 'ext', 'fetch-preconnect', 'filter', 'heap-prof-dir', 'heapsnapshot-near-heap-limit', 'heapsnapshot-signal', 'input-type', 'inspect-port', 'inspect-publish-uid', 'install', 'localstorage-file', 'location', 'lock',
      'max-http-header-size', 'max-old-space-size-percentage', 'network-family-autoselection-attempt-timeout', 'port', 'process-timeout', 'redirect-warnings', 'report-dir', 'report-directory', 'report-filename', 'report-signal', 'run', 'secure-heap', 'secure-heap-min', 'seed', 'shell', 'snapshot-blob', 'stack-trace-limit',
      'test-reporter', 'title', 'tls-cipher-list', 'tls-keylog', 'trace-event-categories', 'trace-require-module', 'unhandled-rejections', 'use-largepages', 'user-agent', 'v8-pool-size', 'vfs-load', 'watch-kill-signal',
    ].map((name) => `node --${name} ./x --cpu-prof-name=@ a.js`)
    const words = ['add', 'build', 'bundle', 'cache', 'compile', 'coverage', 'doc', 'install', 'pm', 'test', 'vendor'].map((word) => `deno ${word} a.js --x=@`)
    for (const line of [...valued, ...words, 'python3 -X ./x -X pycache_prefix=@ a.py', 'python3 -W ignore -E -X pycache_prefix=@ a.py', 'php -d a=./b -d c=@ a.php', 'bun serve --x=@ a.js', 'deno run -c deno.json --coverage=@ a.js', 'deno run --config deno.json --coverage=@ a.js', 'python3 -m made_up -c @', 'python3 -m made_up --config-file=@']) assert.notEqual(judged(at(line, join(TOP, 'scrum'), 'config.json')), null, line)
    // These take no word, so `a.js` is the script and what stands behind it is the script's: not output, and refused only because a script is not known to only read.
    for (const flag of ['only', 'update-snapshots', 'force-exit']) {
      assert.equal(judged(at(`node --test-${flag} a.js --x=@`, join(TOP, 'scrum'), 'config.json')), UNKNOWN_READER_REASON, flag)
      assert.equal(judged(at(`node --test-${flag} a.js --x=@`, '/work/app/out', 'o.json')), null, flag)
    }
  })

  it('is not one that an option, a variable or a module is known to read', () => {
    const options = [
      '--allow-fs-read', '--allow-read', '--cert', '--check', '--config', '--config-file', '--cwd', '--env-file', '--env-file-if-exists', '--experimental-loader', '--icu-data-dir', '--import', '--import-map', '--loader', '--openssl-config', '--preload', '--require', '--test-global-setup', '--tsconfig-override', '--watch-path',
    ].flatMap((name) => [`node ${name}=@ a.js`, `node ${name} @ a.js`])
    const letters = ['-c', '-C', '-f', '-F', '-I', '-r', '-t', '-W', '-z'].map((name) => `php ${name} @ a.php`)
    const variables = ['NODE_PATH', 'NODE_EXTRA_CA_CERTS', 'NODE_ICU_DATA', 'PYTHONPATH', 'PYTHONHOME', 'PIP_CONFIG_FILE', 'PIP_CERT', 'PIP_FIND_LINKS', 'PIP_REQUIREMENT', 'RUBYLIB', 'PERLLIB', 'PERL5LIB']
    const modules = ['ast', 'base64', 'dis', 'http.server -d', 'json', 'json.tool', 'mypy --config-file', 'pytest -c', 'tabnanny', 'timeit -s', 'tokenize', 'unittest'].map((name) => `python3 -m ${name} @`)
    // None is taken for output. Where a script or another module has the file, it is refused as a program that is not known to only read.
    for (const line of [...options, ...letters, ...variables.map((name) => `${name}=@ x`), ...modules]) {
      assert.equal(judged(at(line, join(TOP, 'scrum'), 'config.json')), /^(?:php -r |python3 -m json\.tool |[A-Z0-9_]+=)/.test(line) ? null : UNKNOWN_READER_REASON, line)
      assert.equal(judged(at(line, '/work/app/out', 'o.json')), null, line)
    }
  })

  it('is judged with a variable that the line does not show only where the option says that it writes', () => {
    for (const line of OF_A_VARIABLE) assert.equal(judged(line), null, line)
    const options = [
      'coverage-dir', 'coverdir', 'cpu-prof-dir', 'cpu-prof-name', 'crash-report', 'destination', 'diagnostic-dir', 'filename', 'heap-prof-dir', 'heap-prof-name', 'junit-path', 'localstorage-file', 'log', 'logfile', 'metafile', 'metafile-md', 'outdir', 'outfile', 'output', 'perf-basic-prof-path', 'perf-prof-path',
      'redirect-code-traces-to', 'redirect-warnings', 'report-dir', 'report-directory', 'report-filename', 'reporter-outfile', 'test-reporter-destination', 'test-rerun-failures', 'tls-keylog', 'trace-event-file-pattern', 'trace-turbo-cfg-file', 'trace-turbo-path', 'yjit-log', 'zjit-stats',
    ].map((name) => `node --${name}=$OUT a.js`)
    for (const line of [...options, 'bun build a.js --outdir=$OUT', 'bun build a.js --outfile $OUT', 'node --cpu-prof --cpu-prof-dir=$OUT a.js', 'node --redirect_warnings=$OUT a.js', 'python3 -m zipfile -e a.zip $OUT', 'python3 -m tarfile -e/tmp/a.tar $OUT', 'python3 -m tarfile --filter data -e a.tar $OUT', 'python3 -m trace --count --coverdir=$OUT a.py', 'python3 -m acme --output=$OUT --name=$OUT', 'python3 -m acme --name=$OUT --output=$OUT']) assert.notEqual(judged(line), null, line)
  })

  it('is not put together from two words of one list, so that a formatter may be given many files', () => {
    const files = Array.from({ length: 100 }, (_, at) => `src/f${at}.py`)
    for (const line of [`python3 -m black ${files.join(' ')}`, `python3 -m acme ${files.map((file) => `-I${file}`).join(' ')}`, `python3 -m acme ${files.map((file) => `-l${file}`).join(' ')}`, `python3 -m acme ${files.slice(0, 15).map((file) => `-D${file}=1`).join(' ')}`, `python3 -m black -q ${files.join(' ')} --line-length 100`, `ruby ${files.map((file) => `-I${file}`).join(' ')} a.rb`, `bun build a.ts --outdir out ${files.map((file) => `--define A=${file}`).join(' ')}`, `node --watch-preserve=${files.join(',')} a.js`, `python3 -m acme --only=${files.join(',')}`, `python3 -m cProfile a.py ${files.map((file) => `--only=${file}`).join(' ')}`, `python3 -m acme ${files.map((file) => `--ignore ${file}`).join(' ')}`, `python3 -m acme ${files.map((file) => `--ignore=${file}`).join(' ')}`, `node ${files.map((file) => `--watch-preserve=${file}`).join(' ')} a.js`]) {
      assert.equal(judged(line), null, line.slice(0, 40))
      // Each with each would be 10,000 and more.
      const words = line.split(' ')
      assert.ok(namedForOutput(words, words).length < 2000, `${namedForOutput(words, words).length} places: ${line.slice(0, 40)}`)
    }
    assert.notEqual(judged(`python3 -m app ${files.join(' ')} ${files.join('x ')} ${files.join('y ')}; rm ${join(TOP, 'scrum', 'config.json')}`), null)
    for (const line of ['python3 -m acme --out-dir @D scrum/config.json', 'python3 -m acme a.py @D --name=scrum/config.json', 'python3 -m acme --out-dir @D --name scrum/config.json', 'python3 -m acme --a=@D,x --b=y,scrum/config.json', 'python3 -m trace --a=@D --b=scrum/config.json', 'python3 -m acme @D --name @D --x scrum/config.json', 'php -d acme.dir=@D -d acme.name=scrum/config.json a.php', 'python3 -m acme -outdir @D -outname scrum/config.json', 'python3 -m acme -out_dir=@D -out_name=scrum/config.json', 'php -dacme.dir=@D -dacme.name=scrum/config.json a.php', 'python3 -m acme --out-dir=@D --name=-x/../scrum/config.json']) assert.notEqual(judged(at(line, ELSEWHERE, ''), ELSEWHERE), null, line)
  })

  it('takes no longer to find than a hook has, in a line of many words', () => {
    for (const line of [`node ${'--a=b '.repeat(30_000)}`, `node ${'--a b '.repeat(30_000)}`, `NODE_OPTIONS="${'--a=b '.repeat(30_000)}" node`, `python3 -m x ${'--a b '.repeat(30_000)}`, `bun build ${',=-a'.repeat(40_000)}`, `node --a=${'-'.repeat(190_000)}`, `node --a=${'a.'.repeat(90_000)}`]) {
      const from = performance.now()
      judged(line)
      assert.ok(performance.now() - from < 8000, line.slice(0, 30))
    }
  })
})
