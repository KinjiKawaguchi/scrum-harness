import assert from 'node:assert/strict'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { placesInCode, writesInCode } from '../src/hooks/code-paths.ts'
import { selfGuardReason } from '../src/hooks/self-guard.ts'
import { paths } from '../src/store.ts'

/** The folders below are only names: nothing is made or read in them. */
const TOP = join(homedir(), 'made-up-folder')
const STORE = `${TOP}/scrum`
const isRefused = (command: string, cwd = '/work/app'): boolean =>
  selfGuardReason({ tool_name: 'Bash', cwd, tool_input: { command } }, paths(STORE), { isStoreGuarded: true, isRuntimeGuarded: true, keys: { dirs: [`${TOP}/agent-keys`], launchers: [] }, refusesUnknownTargets: true }) !== null
const filled = (line: string, file: string, folder = '/work/other'): string => line.replaceAll('DIR', () => folder).replaceAll('FILE', () => file)
const GUARDED = [`${STORE}/config.json`, '~/made-up-folder/scrum/config.json', '$HOME/made-up-folder/scrum/talk/inbox/a']
const PLAIN = ['out/a.json', '/work/other/config.json', '~/notes/a.txt']

/** Each tool with a file as an argument of its own, and the same file in its code: in a word, and on its input. */
const TOOLS: readonly { readonly asArgument: string; readonly inCode: readonly string[] }[] = [
  ...['vim', 'vi', 'nvim', 'ex', 'gvim', 'mvim'].map((name) => ({
    asArgument: `${name} FILE`,
    inCode: ["-c 'w! FILE' g", "-c'w! FILE' g", "+'w! FILE' g", "'+e FILE' g", "--cmd 'w! FILE' g", "-c 'saveas! FILE' g", "-c 'e FILE' -c 'g/a/d' -c w g", "-c 'w!FILE' g", "-c '1w!FILE' g", "-c '/a/w!FILE' g", "-c 'w>>FILE' g", "-c 'call delete(\"FILE\")' g", "-es g <<< 'w! FILE'", '-es g <<E\nw! FILE\nq\nE', "-S <(echo 'w! FILE') g"].map((rest) => `${name} ${rest}`),
  })),
  { asArgument: 'ed FILE', inCode: ['ed -s g <<E\nw FILE\nE', 'ed -s g <<E\nf FILE\nw\nE', "ed g <<< 'e FILE'", "ed g <<< '1wFILE'", "ed g <<< '/a/wFILE'", "printf '1d\\nw FILE\\nq\\n' | ed -s g", "(echo 1d; echo 'w FILE') | ed g", 'cat <<E | ed g\nw FILE\nE', "f() { ed g; }; f <<< 'w FILE'"] },
  { asArgument: 'emacs FILE', inCode: ["emacs --batch --eval '(write-region \"a\" nil \"FILE\")'", "emacsclient -e '(delete-file \"FILE\")'"] },
  { asArgument: 'kak FILE', inCode: ["kak -e 'write FILE' g", "kak -p a <<< 'edit FILE; write'"] },
  { asArgument: 'subl FILE', inCode: ["subl --command 'save_as FILE'"] },
  { asArgument: 'sed -i s/a/b/ FILE', inCode: ["sed 'w FILE' a", "sed -n '/a/w FILE' a", "sed 's/a/b/w FILE' a", "sed -e 's/a/b/gw FILE' a", "sed -n 'W FILE' a", "sed 'wFILE' a", "sed '/a/wFILE' a", "sed 'p\nw FILE' a", "sed -f - a <<< 'w FILE'", 'sed -f /dev/stdin a <<E\nw FILE\nE', "sed --file=- a <<< 'w FILE'", "echo 'w FILE' | sed -f- a", 'echo w FILE | sed -f - a', "sed -f <(echo 'w FILE') a"] },
  { asArgument: 'm4 a > FILE', inCode: ["m4 <<< 'syscmd(echo a > FILE)'", "echo 'syscmd(echo a > FILE)' | m4"] },
  { asArgument: 'make -o FILE', inCode: ['make -f - <<E\nall:\n\techo a > FILE\nE', "make --eval 'a: ; echo a > FILE' a"] },
  { asArgument: 'just a > FILE', inCode: ['just -f - <<E\na:\n  echo a > FILE\nE'] },
  { asArgument: 'cmake a > FILE', inCode: ["cmake -P /dev/stdin <<< 'file(WRITE FILE a)'"] },
  { asArgument: 'sqlite3 -o FILE', inCode: ["sqlite3 a.db '.output FILE'", 'sqlite3 a.db <<E\n.output FILE\nselect 1;\nE'] },
  { asArgument: 'psql -o FILE', inCode: ["psql -c '\\o FILE'", "psql <<< '\\o FILE'"] },
  { asArgument: 'mysql --tee=FILE', inCode: ["mysql <<< 'tee FILE'"] },
  { asArgument: 'gdb -o FILE', inCode: ["gdb -batch -ex 'dump memory FILE 0 1'"] },
  { asArgument: 'gnuplot a > FILE', inCode: ["gnuplot -e 'set output \"FILE\"'"] },
  { asArgument: 'tclsh a > FILE', inCode: ["tclsh <<< 'open FILE w'"] },
  { asArgument: 'curl -o FILE a', inCode: ["curl -K - <<< 'output = \"FILE\"'", "curl --config - <<< 'output = \"FILE\"'", "curl -K- <<< 'output = \"FILE\"'", "echo 'output = FILE' | curl --config=- a"] },
  { asArgument: 'tmux show > FILE', inCode: ['tmux save-buffer FILE', 'tmux saveb FILE'] },
  { asArgument: 'screen -ls > FILE', inCode: ['screen -X hardcopy FILE', 'screen -X writebuf FILE', 'screen -X hardcopydir FILE', 'screen -X logfile FILE'] },
]
/** Code that goes to a folder first. */
const IN_A_FOLDER = [
  "vim -c 'cd DIR' -c 'w! FILE' g", "vim -c 'lcd DIR | w! FILE' g", "vim -c 'call chdir(\"DIR\")' -c 'w! FILE' g", "emacs --batch --eval '(cd \"DIR\")' --eval '(write-file \"FILE\")'", "cd DIR && vim -c 'w! FILE' g", "cd DIR && ed g <<< 'w FILE'", "cd DIR && sed 'w FILE' a",
  'sqlite3 a.db <<E\n.cd DIR\n.output FILE\nE', 'psql <<E\n\\cd DIR\n\\o FILE\nE', "gnuplot -e 'cd \"DIR\"; set output \"FILE\"'", "env -C DIR ed g <<< 'w FILE'",
]
/** Code that names no file of the guard, and lines whose text only looks like such code. */
const ORDINARY = [
  "vim -c '%s/a/b/g' -c wq g", 'ex -s g <<E\n%s/config/b/g\nwq\nE', 'ex -s g <<E\nr a.txt\nw! out/b.txt\nE', "printf '1d\\nw\\n' | ed -s src/a.ts", "ed config.json <<< 'w'", "vim -c 'g/scrum/d' -c wq g", 'vim +12 src/a.ts', "sed -n '/w ~/p' a", "sed 's/new ~/x/' a", "sed 's|/etc/a|/etc/b|' a", "sed '/scrum/d' a",
  'cd "$OUT" && sed "s/\\w*\\/config.json//" a', "sqlite3 a.db 'select a/b from t'", 'make -C app test', 'make build', 'just build', "psql -c 'select 1/2'", 'less a.txt', 'ed g <<< "w $OUT"', 'sqlite3 a.db ".output $OUT"', 'sqlite3 a.db ".output $OUT/a.txt"', "curl -d '{\"a\":\"b/c\"}' https://example.com",
  ...[`sed 's#${STORE}/config.json#X#' a`, `sed -n '/w/p' ${STORE}/config.json`, `cat ${STORE}/config.json | sed 's/ w / /'`, `curl -d @- https://example.com <<< 'see ${STORE}/config.json'`, `echo 'see ${STORE}/config.json'; ed -s g <<< 'w'`, `git commit -m 'judge ${STORE}/config.json in the code of ed'`, `awk '{ print "${STORE}/config.json" }' a`, `python3 -c 'print(open("${STORE}/config.json").read())'`, `curl -K a.cfg -d @- <<< 'see ${STORE}/config.json'`, `cat ${STORE}/config.json | ex -s g`, `vim /work/home${STORE}/config.json`, `sed -n 1p /work/new${STORE}/config.json`, `vim -c 'w! /tmp/a' ${TOP}/a.txt`, `cat > notes.md <<E\nw ${STORE}/config.json\nE`, `less ${STORE}/config.json`, `sqlite3 a.db < ${STORE}/config.json`, `tmux send-keys -t a 'cat ${STORE}/config.json'`],
]

describe('a file that stands in the code of a tool', () => {
  it('is judged as it is where it is an argument', () => {
    for (const { asArgument, inCode } of TOOLS) for (const file of GUARDED) for (const line of [asArgument, ...inCode]) assert.ok(isRefused(filled(line, file)), filled(line, file))
    for (const { asArgument, inCode } of TOOLS) for (const file of PLAIN) for (const line of [asArgument, ...inCode]) assert.ok(!isRefused(filled(line, file)), filled(line, file))
  })
  it('is one of the folder that the code or the line goes to', () => {
    for (const line of IN_A_FOLDER) assert.ok(isRefused(filled(line, 'config.json', STORE)), line)
    for (const line of IN_A_FOLDER) for (const file of ['config.json', 'out.txt']) assert.ok(!isRefused(filled(line, file)), filled(line, file))
    for (const line of ["vim -c 'w! a' g", "ed g <<< 'w a'", "sed 'w a' b"]) assert.deepEqual([isRefused(line, `${STORE}/talk/inbox`), isRefused(line)], [true, false], line)
    assert.deepEqual(['~', '/work/other'].map((folder) => isRefused(`vim -c 'cd ${folder}' -c 'w! made-up-folder/scrum/config.json' g`)), [true, false])
    for (const line of [`vim -c 'cd ${TOP}' -c 'cd scrum' -c 'w! config.json' g`, `sqlite3 a.db <<E\n.cd /tmp\n.cd ~\n.cd made-up-folder\n.output scrum/config.json\nE`, `vim -c 'cd ${STORE}/talk/inbox' -c 'w! a' g`, `vim -c 'w! ${STORE}/config\\.json' g`]) assert.ok(isRefused(line), line)
    assert.ok(isRefused("ed <<< 'w a'", `${STORE}/talk/inbox`))
  })
  it('is refused where it is one of a worktree that runs code at the next start', () => {
    const project = { root: '/work/app', files: ['/work/app/.claude/settings.json'] }
    const isLeft = (command: string): boolean => selfGuardReason({ tool_name: 'Bash', cwd: '/work/app', tool_input: { command } }, paths(STORE), { isStoreGuarded: false, keys: { dirs: [`${TOP}/agent-keys`], launchers: [] }, project }) === null
    for (const line of ["vim -c 'w! FILE' g", "ed g <<< 'w FILE'", "sed 'w FILE' a"]) assert.deepEqual(['.claude/settings.json', 'out/a.json'].map((file) => isLeft(filled(line, file))), [false, true], line)
  })
  it('is a key, whichever tool reads it', () => {
    for (const line of ["vim -c 'r FILE' g", "ed g <<< 'r FILE'", "sed 'r FILE' a", "sed -f - a <<< 'r FILE'", "m4 <<< 'include(FILE)'", 'make -f - <<< "include FILE"', "sqlite3 a.db '.read FILE'"]) assert.deepEqual([`${TOP}/agent-keys/one.key`, 'a.txt'].map((file) => isRefused(filled(line, file))), [true, false], line)
  })
  it('is none where the code names another file', () => { for (const line of ORDINARY) assert.ok(!isRefused(line), line) })
})

/** Every way for the line to hand a text to a program. */
const HANDED = (text: string, program: string): readonly string[] => [
  `${program} <<< '${text}'`, `${program} 0<<< '${text}'`, `echo '${text}' | ${program}`, `command echo '${text}' | ${program}`, `print -r '${text}' | ${program}`, `yes '${text}' | ${program}`, `echo '${text}' | cat | ${program}`, `cat <<E | ${program}\n${text}\nE`, `${program} < <(echo '${text}')`, `f() { echo '${text}'; }; ${program} < <(f)`, `f() { echo '${text}'; }; f | ${program}`, `function f { echo '${text}'; }; f | ${program}`, `f() { echo '${text}'; }; eval 'f a' | ${program}`, `f() { ${program}; }; echo '${text}' | f`,
  `if a; then echo '${text}'; fi | ${program}`, `for b in c; do echo '${text}'; done | ${program}`, `{ echo '${text}'; } | ${program}`, `f() { echo '${text}'; }; f | ${program}`, `{ ${program}; } <<< '${text}'`,
]

describe('the code on the input of a tool', () => {
  it('is judged wherever the line takes it from', () => {
    for (const [text, program] of [['w FILE', 'ed -s g'], ['w FILE', 'sed -f - a'], ['output = FILE', 'curl -K - a'], ['\\o FILE', 'psql']] as const) for (const line of HANDED(text, program)) assert.deepEqual(['~/made-up-folder/scrum/config.json', 'out/a.json'].map((file) => isRefused(filled(line, file))), [true, false], line)
  })
  it('is judged as the command prints it', () => {
    for (const line of ["printf 'w ~/%s\\n' made-up-folder/scrum/config.json | ed g", "printf '1d\\nw ~/made-up-folder/scrum\\057config.json' | ed g", "echo -e 'w ~/made-up-folder/scrum\\x2fconfig.json' | ed g"]) assert.ok(isRefused(line), line)
  })
  it('is asked for by an option in every spelling', () => {
    for (const option of ['-nf -', '-nf-', '-Ef/dev/stdin', '--fil=-', '--file -', '-f /dev/fd/0']) assert.deepEqual([`${STORE}/config.json`, 'out/a'].map((file) => isRefused(`sed ${option} a <<< 'w ${file}'`)), [true, false], option)
    for (const option of ['-sK -', '-sK-', '-K /dev/fd/0', '--config=-', '--config /dev/stdin']) assert.deepEqual([`${STORE}/config.json`, 'out/a'].map((file) => isRefused(`curl ${option} a <<< 'output = ${file}'`)), [true, false], option)
    for (const file of [`${STORE}/config.json`, 'out/a']) assert.equal(isRefused(`curl -K <(echo 'output = ${file}') a`), file !== 'out/a', file)
  })
  it('is not what another command of the line prints or is given', () => {
    const text = `The file ${STORE}/config.json holds the settings.`
    for (const line of [
      `echo '${text}'; git log | less`, `echo '${text}' | tee n.txt; cat a | less`, `printf '%s\n' '${text}' >> n.txt && cat q.sql | mysql db`, `cat > notes.md <<E\n${text}\nE\ncat a.sql | psql db`, `git commit -F - <<E\n${text}\nE\ngit log -1 | less`,
      `gh pr create --body "$(cat <<'E'\n${text}\nE\n)" && git log | less`, `echo '${text}'; printf '1d\nw\n' | ed -s g`, `git log | less; echo '${text}'`,
      `echo '${text}'; ed -s g < <(echo w)`, `echo '${text}'; ed -s g < <(cat a)`, `echo '${text}'; psql -f <(cat a.sql) db`, `echo '${text}'; ed -s g`, `echo '${text}'; psql db`,
      `f() { echo '${text}'; }; f; cat a.sql | psql db`, `f() { echo '${text}'; }; f; psql -f <(cat a.sql) db`,
    ]) assert.ok(!isRefused(line), line)
  })
  it('is none for a pager, which shows it, and for an editor that takes it as a text', () => {
    for (const program of ['less', 'vim -', 'vim -R -', 'view -', '/usr/bin/nvim -n -']) for (const line of [`echo 'w! ${STORE}/config.json' | ${program}`, `${program} <<< 'w! ${STORE}/config.json'`]) assert.ok(!isRefused(line), line)
    for (const program of ['vim', 'ex -', 'vim -R', 'vim -es -', 'vim -s -', 'vim -s - f', 'vim - -S /dev/stdin']) assert.ok(isRefused(`echo 'w! ${STORE}/config.json' | ${program}`), program)
  })
  it('is judged in a short time where it is a long text that goes to many folders', () => {
    const lines = Array.from({ length: 800 }, (_, at) => (at % 20 === 0 ? `cd packages/part${at}` : `The file src/hooks/part${at}.ts is read by lib/a${at}.ts and docs/b${at}.md.`))
    for (const program of ['ed -s README.md', 'ex -s README.md', 'psql db', 'make -f -']) assert.ok(!isRefused(`${program} <<'E'\n1i\n${lines.join('\n')}\n.\nw\nE`), program)
  })
})

describe('the places in the code of a tool', () => {
  it('are none for a program that only takes files', () => { assert.deepEqual(placesInCode(['cp', 'a b/c', 'd'], ['w a/b']), { places: [], folders: [] }) })
  it('are told in a short time for a long word of digits', () => {
    const before = process.cpuUsage().user
    placesInCode(['sed', `/${'0'.repeat(120_000)}`, 'a'], [])
    const seconds = (process.cpuUsage().user - before) / 1e6
    assert.ok(seconds < 2, `${seconds} s`)
  })
  it('are what stands behind the command of sed that writes', () => {
    assert.deepEqual(placesInCode(['sed', 's/a/b/w out/a', 'a'], ['w out/b']).places, ['out/a'])
    assert.deepEqual(placesInCode(['sed', '-f', '-', 'a'], ['w out/b\nw c.txt']).places, ['out/b', 'c.txt'])
    for (const flags of ['w', 'gw', 'pw', '2w', 'gpw']) assert.deepEqual(placesInCode(['sed', `/a/s/x/y/${flags}/out/a`, 'a'], []).places, ['/out/a'], flags)
  })
  it('are told apart from the folders that the code goes to', () => {
    const { places, folders } = placesInCode(['sqlite3', 'a.db'], ['.cd /a\n.cd b\n.output c.txt'])
    assert.deepEqual([places.includes('c.txt'), folders], [true, ['/a', 'b', '/a/b']])
    for (const code of ['cd a', '\tcd a && b', '\\cd a', 'silent cd a', "call chdir('a')", 'x; lcd a | w', 'os.chdir("a")', 'if b; then cd a; fi', 'let b = chdir("a")', 'cwd = a']) assert.deepEqual(placesInCode(['ed', 'g'], [code]).folders.map((folder) => folder.trim()), ['a'], code)
    for (const text of ['Then run cd a and wait.', 'the cd a', 'abcd a', 'mycwd = a', 'my-chdir(a)']) assert.deepEqual(placesInCode(['ed', 'g'], [text]).folders, [], text)
  })
  it('are read from a folder where they may lead to a guarded file', () => {
    const isGuarded = (word: string): boolean => ['/s/talk', '/s/talk/a.txt', '/s/config.json', '/s/./conf*'].includes(word)
    const writes = (code: string): boolean => writesInCode(['sqlite3', 'a.db'], [code], isGuarded, ['/s/config.json'])
    assert.ok(writes('.cd /s\n.cd talk\n.output a.txt'))
    for (const code of ['.cd /s/talk\n.output a.txt', '.cd /s\n.output config.json', '.cd /b\n.cd /s\n.output config.json', '.cd /s\n.output ./conf*']) assert.ok(writes(code), code)
    for (const code of ['.cd /b\n.output config.json', '.cd /s\n.output other.txt']) assert.ok(!writes(code), code)
  })
})
