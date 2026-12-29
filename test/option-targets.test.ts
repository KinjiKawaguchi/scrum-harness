import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { selfGuardReason } from '../src/hooks/self-guard.ts'
import { UNKNOWN_READER_REASON } from '../src/hooks/store-readers.ts'
import { paths } from '../src/store.ts'

/** The folders below are only names: nothing is made or read in them. */
const TOP = '/made-up/top'
const judged = (command: string): string | null =>
  selfGuardReason({ tool_name: 'Bash', cwd: '/work/app', tool_input: { command } }, paths(`${TOP}/scrum`), { isStoreGuarded: true, isRuntimeGuarded: true, keys: { dirs: [`${TOP}/agent-keys`], launchers: [] }, refusesUnknownTargets: true })

/** `@` is a file, and `@D` its folder. */
const at = (line: string, folder: string, name: string): string => line.replaceAll('@D', folder).replaceAll('@', folder === '.' ? name : `${folder}/${name}`)

/** Options that name a file to write, by the kind of program. Each is asked in both spellings where the option is a long one. */
const LONG: Readonly<Record<string, readonly (readonly [string, string, string])[]>> = {
  'a package manager': [
    ['npm', '--userconfig', 'config set a=b'], ['npm', '--globalconfig', 'config set -g a=b'], ['npm', '--prefix', 'install x'], ['npm', '--cache', 'install x'], ['npm', '--usercon', 'config set a=b'], ['npm', '-userconfig', 'config set a=b'], ['npx', '--userconfig', ''], ['=npm', '--prefix', 'install x'],
    ['pnpm', '--userconfig', 'config set a b'], ['pnpm', '--dir', 'install'], ['yarn', '--use-yarnrc', 'config set a b'], ['yarn', '--modules-folder', 'install'], ['yarnpkg', '--cwd', 'install'], ['pip', '--log', 'install x'], ['pip3', '--report', 'install x'], ['pip3.12', '--cache-dir', 'install x'],
    ['uv', '--directory', 'sync'], ['uv', '--project', 'add x'], ['poetry', '--directory', 'add x'], ['pdm', '--project', 'add x'], ['cargo', '--target-dir', 'build'], ['cargo', '--manifest-path', 'add x'], ['gem', '--config-file', 'sources --add x'], ['bundle', '--gemfile', 'install'], ['composer', '--working-dir', 'install'],
    ['go', '-coverprofile', 'test x'], ['go', '-modfile', 'get x'], ['brew', '--file', 'bundle dump'], ['conda', '--file', 'env export'], ['mamba', '--prefix', 'create x'], ['mvn', '--log-file', 'x'], ['gradle', '--project-dir', 'x'], ['pipenv', '--keyring', 'x'], ['micromamba', '--rc-file', 'x'], ['pipx', '--x', 'install x'], ['pnpx', '--x', ''], ['uvx', '--x', ''], ['bundler', '--x', 'y'],
  ],
  'another program': [
    ['curl', '--output', 'http://h/x'], ['curl', '--dump-header', 'http://h/x'], ['curl', '--cookie-jar', 'http://h/x'], ['curl', '--trace-ascii', 'http://h/x'], ['curl', '--stderr', 'http://h/x'], ['curl', '--etag-save', 'http://h/x'], ['curl', '--hsts', 'http://h/x'], ['curl', '--alt-svc', 'http://h/x'], ['curl', '--libcurl', 'http://h/x'],
    ['wget', '--output-file', 'http://h/x'], ['wget', '--output-document', 'http://h/x'], ['wget', '--append-output', 'http://h/x'], ['wget', '--save-cookies', 'http://h/x'], ['wget', '--warc-file', 'http://h/x'], ['acme', '--logfile', 'x'], ['acme', '--logs', 'x'], ['acme', '--report', 'x'], ['./x.test', '-test.coverprofile', ''], ['acme', '--outfile', 'x'], ['acme', '--outdir', 'x'], ['acme', '--out', 'x'], ['acme', '--dest', 'x'], ['acme', '--destination', 'x'],
    ['openssl', '-out', 'rand 10'], ['jest', '--outputFile', 'x'], ['tsc', '--tsBuildInfoFile', 'x'], ['tsc', '--generateTrace', 'x'], ['eslint', '--cache-location', '.'], ['docker', '--iidfile', 'build .'], ['docker', '--cidfile', 'run x'], ['esbuild', '--metafile', 'a.js'], ['mysql', '--tee', 'x'], ['kubectl', '--kubeconfig', 'config set a b'], ['prettier', '--write', 'x'], ['eslint', '--fix', 'x'],
    ['sort', '--outp', 'x'], ['sort', '--outpu', 'x'], ['cp', '--target-directory', 'x'], ['acme', '--log_file', 'x'], ['acme', '--LOG-FILE', 'x'], ['acme', '-cpuprofile', 'x'], ['acme', '-memprofile', 'x'], ['acme', '-blockprofile', 'x'], ['acme', '-mutexprofile', 'x'], ['=curl', '--output', 'http://h/x'],
    ['wget', '--directory-prefix', 'http://h/x'], ['wget', '--append', 'http://h/x'], ['wget', '--append-o', 'http://h/x'], ['wget', '--append-ou', 'http://h/x'], ['wget', '--sav', 'http://h/x'], ['curl', '--etag-s', 'http://h/x'], ['curl', '--etag-sa', 'http://h/x'], ['curl', '--etag-sav', 'http://h/x'], ['sort', '--o', 'x'], ['sort', '--ou', 'x'], ['aria2c', '--dir', 'http://h/x'], ['hyperfine', '--export-json', 'ls'], ['openssl', '-keyout', 'req'], ['openssl', '-writerand', 'rand 1'],
    ['rsync', '--backup-dir', 'a b'], ['rsync', '--partial-dir', 'a b'], ['rsync', '--temp-dir', 'a b'], ['pytest', '--junitxml', 'x'], ['pytest', '--basetemp', 'x'], ['docker', '--metadata-file', 'buildx build .'], ['mysqldump', '--result-file', 'x'], ['patch', '--reject-file', 'x'], ['git', '--separate-git-dir', 'clone http://h/x'], ['coverage', '--data-file', 'run x'],
  ],
}
const longLines = (kind: string): readonly string[] => (LONG[kind] ?? []).flatMap(([program, option, rest]) => [`${program} ${option}=@ ${rest}`, `${program} ${rest} ${option}=@`, `${program} ${option} @ ${rest}`, `${program} ${rest} ${option} @`])

/** Options of one letter. */
const LETTERS: readonly string[] = [
  'curl -o@ http://h/x', 'curl -fsSLo @ http://h/x', 'curl -D @ http://h/x', 'curl -sD@ http://h/x', 'curl -c @ http://h/x', 'wget -o @ http://h/x', 'wget -a @ http://h/x', 'wget -qO@ http://h/x', 'wget2 -a @ http://h/x', 'wget2 -O @ http://h/x', 'wget2 -qO@ http://h/x', '=curl -o @ http://h/x', 'wget2 -o @ http://h/x', 'npx --package x --prefix @D y', 'ssh -o UserKnownHostsFile=@ h', 'gh release download -O @', 'gh run download -D @D', 'ssh -E @ h', 'ssh-keygen -f @', 'tcpdump -w @', 'tshark -w @', 'mvn -l @ x',
  'psql -L @', 'psql -o @', 'gcc -o @ a.c', 'cc -o@ a.c', 'clang -o @ a.c', 'acme -o @', 'acme -o=@', 'acme -vo @', 'npm -C @D install', 'npm -C@D install', 'pip install -d @D x', 'uv build -o @D', 'yarn pack -f @',
  'curl -#o @ http://h/x', 'curl -4o @ http://h/x', 'wget -P @D http://h/x', 'wget2 -P @D http://h/x', 'aria2c -d @D http://h/x', 'yt-dlp -P @D http://h/x', 'pg_dump -f @ x', 'mysqldump -r @ x', 'javac -d @D x', 'helm package -d @D x', 'ctags -f @ x', 'gcc -MF @ a.c', 'nmap -oN @ h', 'nmap -oX @ h', 'nmap -oG @ h', 'nmap -oA @ h', 'nmap -oS @ h', 'acme -oFile=@',
]
/** Lines whose options name a file that is only read, or that belongs to another program. */
const READS: readonly string[] = [
  'grep -o @ x', 'zgrep -o @ x', 'ggrep -o @ x', 'rg -o @ x', 'ag -o @ x', 'ack -o @ x', 'ls -lo @', 'lsof -o @', 'test -f x -o @', '[ -f x -o @ ]', '[[ -f x -o @ ]]', 'od -o @', 'strings -o @', 'rsync -ao @ /tmp/x', 'jq -r .a @', 'acme --input=@', 'acme --input @', 'curl -K @ http://h/x', 'curl -X/a/o @', 'pip install -r @ x', 'pip install --requirement=@ x', 'uv pip install -c @ x', 'pip install --editable=@D x', 'pip install -e . --constraint @ x',
  'npx acme --input=@', 'pnpx acme --input=@', 'uvx acme --input=@', 'npm x acme --input=@', 'npm exec acme --input=@', 'pnpm dlx acme --input @', 'yarn run acme --input @', 'npm run x -- --input=@', 'npm test -- --input @', 'cat --log-level=3 @', 'npm view x @',
  'go run ./a -config=@', 'go run ./a --config @', 'acme -config=@', 'acme --dir=@D', 'acme -config-file=@', 'rsync --backup @ x', 'sort @', 'ls -d @D', 'jq --arg o @ .a x',
]

describe('a file that an option of a program names to write to', () => {
  for (const [kind, lines] of [...Object.keys(LONG).map((name) => [name, longLines(name)] as const), ['a program with an option of one letter', LETTERS] as const]) {
    it(`is refused where it is a file of the harness: ${kind}`, () => {
      for (const line of lines) {
        assert.notEqual(judged(at(line, `${TOP}/scrum`, 'config.json')), null, line)
        assert.notEqual(judged(`cd ${TOP}/scrum && ${at(line, '.', 'config.json')}`), null, `in the folder: ${line}`)
        assert.notEqual(judged(at(line, `${TOP}/agent-keys`, 'one.key')), null, `a key: ${line}`)
      }
    })
    it(`is let through where it is a file of the project: ${kind}`, () => { for (const folder of ['out', '/work/app/out', '.']) for (const line of lines) assert.equal(judged(at(line, folder, 'out.json')), null, at(line, folder, 'out.json')) })
  }

  it('is not one that is only read, or that belongs to a program behind it', () => {
    // None is taken for output. A program that is not on the list of those that only read is refused a file of the store, and has a file of the project.
    for (const line of READS) {
      assert.equal(judged(at(line, `${TOP}/scrum`, 'config.json')), /^(?:(?:grep|zgrep|ggrep|rg|ag|ack|ls|lsof|test|od|strings|jq|sort|cat) |\[|pip install --editable=|acme --dir=)/.test(line) ? null : UNKNOWN_READER_REASON, line)
      assert.equal(judged(at(line, '/work/app/out', 'o.json')), null, line)
    }
  })

  it('is found where the option of `wget` for its folder is cut short', () => {
    const lines = ['--directory-prefix', '--directory-pre', '--directory-', '--directory'].flatMap((option) => [`wget ${option} @D http://h/x`, `wget ${option}=@D http://h/x`])
    for (const line of lines) {
      assert.notEqual(judged(at(line, `${TOP}/scrum`, '')), null, line)
      assert.equal(judged(at(line, '/work/app/out', '')), null, line)
    }
    // Another option, and one of another program, name no folder to write in.
    for (const line of ['wget --director=@D http://h/x', 'wget --directories @D', 'wget --directory-prefixes=@D http://h/x', 'curl --directory=@D http://h/x']) assert.equal(judged(at(line, `${TOP}/scrum`, '')), null, line)
  })

  it('is judged with a variable that the line does not show as before', () => {
    for (const line of ['curl --output=$X http://h/x', 'curl --output $X http://h/x', 'wget --output-document=$X http://h/x']) assert.notEqual(judged(line), null, line)
    for (const line of ['npm --userconfig=$X config list', 'npm --prefix $DIR test', 'curl --cookie-jar=$JAR http://h/x', 'acme --log-file=$LOG', 'acme --output-format=$F', 'acme -o $X', 'gh api x --cache $T']) assert.equal(judged(line), null, line)
  })

  it('takes no longer to find than a hook has, in a line of many words', () => {
    const before = process.cpuUsage()
    for (const line of [`npm ${'--a b '.repeat(20_000)}`, `acme --log=${'a,'.repeat(50_000)}`, `acme -${'a'.repeat(100_000)}o x`]) judged(line)
    const { user, system } = process.cpuUsage(before)
    assert.ok((user + system) / 1e6 < 20, `${(user + system) / 1e6} s`)
  })
})
