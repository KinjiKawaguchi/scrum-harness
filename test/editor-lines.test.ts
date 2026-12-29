import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { isUnreadable } from '../src/hooks/command-reach.ts'
import { selfGuardReason } from '../src/hooks/self-guard.ts'
import { paths } from '../src/store.ts'
import { linesOfEditor } from '../src/hooks/editor-lines.ts'
import { behindFolders } from '../src/hooks/typed-lines.ts'

/** The folders below are only names: nothing is made or read in them. */
const TOP = '/made-up/top'
const STORE = `${TOP}/scrum`
const isRefused = (command: string): boolean =>
  selfGuardReason({ tool_name: 'Bash', cwd: '/work/app', tool_input: { command } }, paths(STORE), { isStoreGuarded: true, isRuntimeGuarded: true, keys: { dirs: [`${TOP}/agent-keys`], launchers: [] }, refusesUnknownTargets: true }) !== null
/** A line with a text in the place of `TEXT` and a folder in that of `DIR`. */
const filled = (line: string, text: string, folder = '/work/other'): string => line.replaceAll('DIR', folder).replaceAll('TEXT', () => text)
const BY_PATH = `cp x ${STORE}/config.json`
const PLAIN = ['npm test', 'cp x out/a.json', 'cat a.txt']

/** Ways to hand an editor a line that it runs. */
const EDITORS = [
  ...["-c '!TEXT'", "-c'!TEXT'", "-c ':!TEXT' -c q", "+'!TEXT'", "'+!TEXT' +q", "--cmd '!TEXT'", "--cmd='!TEXT'", "-c 'silent !TEXT'", "-c 'sil! !TEXT'", "-c 'q! | !TEXT'", "-c 'r !TEXT'", "-c '%!TEXT'", "-c 'w !TEXT'", "-c 'exe \"!TEXT\"'", "-c 'term TEXT'", "-c 'te TEXT'", "-c 'terminal TEXT'", "-c 'tabnew | term ++curwin ++rows=5 TEXT'", "-c ':terminal! TEXT'", "-c 'call system(\"TEXT\")'", "-c \"call system('TEXT')\"", "-c \"lua os.execute('TEXT')\""].map((code) => `nvim ${code}`),
  ...['vim', 'vi', 'ex', 'gvim', 'mvim', 'nvim-qt', 'neovide', 'view', '/usr/bin/vim', 'sudo vim', 'env A=b nvim'].map((name) => `${name} -c '!TEXT'`),
  "nvim --server a --remote-send ':!TEXT<CR>'", "nvim --server a --remote-send='<Esc>:!TEXT<CR>'", "vim --servername a --remote-send '<C-\\><C-N>:!TEXT<Enter>'", "vim --remote-send ':silent<Space>!TEXT<NL>'", "nvim --server a --remote-send 'iTEXT<CR>'", "nvim --server a --remote-send='ATEXT<CR>'", "nvim --server a --remote-send 'TEXT<CR>'", "nvim --server a --remote-expr 'system(\"TEXT\")'",
  "vim -es a <<'E'\n!TEXT\nq\nE", "ex -s a <<< '!TEXT'", "kak -p a <<< 'nop %sh{TEXT}'", "kak -e 'nop %sh{ls}; nop %sh(TEXT)'", "kak -e 'nop %sh[TEXT]'", "kak -e 'nop %sh<TEXT>'", "kak -e 'nop %sh|TEXT|'", "kak -e 'execute-keys \"!TEXT<ret>\"'", "subl --command 'exec {\"shell_cmd\": \"TEXT\"}'", "sublime_text --command 'exec {\"shell_cmd\": \"TEXT\"}'",
  ...["-e '(shell-command \"TEXT\")'", "--eval '(shell-command \"TEXT\")'", "--eval='(shell-command \"TEXT\")'", "-e '(progn (message \"a b\") (compile \"TEXT\"))'", "-e '(call-process \"sh\" nil nil nil \"-c\" \"TEXT\")'"].map((code) => `emacsclient ${code}`), "emacs --batch -eval '(shell-command \"TEXT\")'", "emacsclient -e '(shell-command \"ls \\\"a\\\"; TEXT\")'", "emacs --batch --eval='(shell-command \"TEXT\")'", "emacs --batch -l /dev/stdin <<'E'\n(shell-command \"TEXT\")\nE", "nvim -c 'call system(\"sh -c \\\"TEXT\\\"\")'", "nvim -c 'term ++curwin nvim -c \"!TEXT\"'",
]
/** The same behind a folder that the code goes to first. */
const IN_A_FOLDER = [
  "nvim -c 'cd DIR' -c '!TEXT'", "nvim -c'cd DIR' -c '!TEXT'", "nvim +'cd DIR' +'!TEXT'", "nvim -c 'lcd DIR | !TEXT'", "nvim -c ':tcd DIR' -c 'term TEXT'", "nvim -c 'chdir DIR' -c '!TEXT'", "nvim -c 'cd! DIR' -c '!TEXT'", "nvim --server a --remote-send ':cd DIR<CR>:!TEXT<CR>'", "nvim -c 'exe \"cd DIR\"' -c '!TEXT'", "vim -es <<'E'\ncd DIR\n!TEXT\nE",
  "emacsclient -e '(let ((default-directory \"DIR/\")) (shell-command \"TEXT\"))'", "emacsclient -e '(cd \"DIR\")' -e '(shell-command \"TEXT\")'", "emacs --batch --eval '(progn (cd \"DIR\") (shell-command \"TEXT\"))'",
  "expect -c 'cd DIR; spawn TEXT'", "expect -c 'cd DIR' -c 'spawn TEXT'", "expect -c 'cd {DIR}; spawn sh; exp_send \"TEXT\\r\"'", "expect -c 'cd \"DIR\"; exp_spawn TEXT'", "expect -c 'spawn ls' -c 'cd DIR' -c 'spawn TEXT'", "(cd DIR; nvim -c '!TEXT')", "cd DIR; emacs --batch --eval '(shell-command \"TEXT\")'",
]
/** What people give an editor. */
const ORDINARY = [
  'vim a.ts', 'nvim +10 a.ts', "nvim -c 'set nu' a", "nvim --headless '+Lazy! sync' +qa", "nvim --headless -c 'PlenaryBustedDirectory tests/ {minimal_init = \"a.lua\"}' -c q", "vim -es -c '%s/a b/c d/g' -c 'wq' a.txt", "vim -c ':%s/\"x y\"/z/' -c wq a", "nvim -c 'q!'", "nvim -c 'wq!' a", "nvim --server a --remote-send ':e a.ts<CR>'",
  "nvim --server a --remote-expr 'expand(\"%:p\")'", "nvim -c 'term bash'", "nvim -c 'term'", "nvim -c '!npm test'", "vim -c 'normal! ggdG' a", "git -c core.editor=\"nvim -c 'startinsert'\" commit", 'emacs -nw a.el', "emacsclient -e '(kill-emacs)'", "emacs --batch --eval '(message \"hello world\")'", "emacs --batch --eval '(progn (find-file \"a.org\") (org-html-export-to-html))'",
  "kak -e 'set global x \"a b\"' a", "subl --command 'toggle_side_bar'", 'brew install neovim', "expect -c 'spawn ssh a; expect \"password:\"; send \"x\\r\"; interact'", "expect -c 'cd web; spawn npm login; expect eof'", `echo "nvim -c '!${BY_PATH}'"`,
]

describe('a line that an editor is given to run', () => {
  it('is judged as a command line', () => { for (const line of EDITORS) for (const text of [BY_PATH, `cat ${TOP}/agent-keys/one.key`]) assert.ok(isRefused(filled(line, text)), filled(line, text)) })
  it('is let through where it is plain', () => { for (const line of EDITORS) for (const text of PLAIN) assert.ok(!isRefused(filled(line, text)), filled(line, text)) })
  it('is judged in the folder that the code goes to', () => {
    for (const line of IN_A_FOLDER) for (const [text, folder] of [['cp x scrum/config.json', TOP], ['cp x config.json', STORE], ['cat one.key', `${TOP}/agent-keys`]] as const) assert.ok(isRefused(filled(line, text, folder)), filled(line, text, folder))
    for (const line of IN_A_FOLDER) for (const text of [...PLAIN, 'cp x scrum/config.json', 'cat one.key']) assert.ok(!isRefused(filled(line, text)), filled(line, text))
  })
  it('does not make an ordinary call one that is refused', () => { for (const line of ORDINARY) { assert.ok(!isRefused(line), line); assert.equal(isUnreadable(line), false, line) } })
  it('may be typed in parts by code of `expect`', () => {
    for (const line of [`expect -c 'exp_send "cp x "; exp_send "${STORE}/config.json\\r"'`, `expect -c 'cd ${STORE}; send "cp x "; exp_send "config.json\\r"'`]) assert.ok(isRefused(line), line)
  })
  it('may hold the sign that stands in front of it', () => { assert.ok(isRefused(`nvim -c '!cp a!b ${STORE}/config.json'`)) })
  it('may be the words of one command, each a text of its own', () => {
    for (const line of [`emacsclient -e '(call-process "cp" nil nil nil "x" "${STORE}/config.json")'`, `nvim -c "call jobstart(['cp', 'x', '${STORE}/config.json'])"`]) assert.ok(isRefused(line), line)
  })
})

describe('the lines in the code of an editor', () => {
  it('are none for another program, and none in the names of files', () => {
    assert.deepEqual(linesOfEditor(['ls', '-c', '!a b']), [])
    assert.deepEqual(linesOfEditor(['vim', 'a', 'b.ts', '+10']), [])
    assert.deepEqual(linesOfEditor(['emacs', 'a "b c"']), [])
  })
  it('are found with the keys written out', () => {
    assert.deepEqual(linesOfEditor(['vim', '-c', ':!a<Space>b<lt>c<gt>d<Bar>e<Bslash>f<Tab>g<Return>x']).slice(0, 1), ['a b<c>d|e\\f g'])
    assert.deepEqual(linesOfEditor(['vim', '-c', "!a 'it''s b'"]).at(-1), "it's b")
    for (const key of ['<CR>', '<Enter>', '<return>', '<ret>', '<NL>', '<Esc>', '<C-m>', '<C-Bslash>']) assert.deepEqual(linesOfEditor(['vim', '-c', `!a b${key}c`]), ['a b'], key)
    assert.deepEqual(linesOfEditor(['vim', '-c', 'echo "a b']), ['a b'])
    assert.deepEqual(linesOfEditor(['nvim', '--remote-send', 'awk a']), ['awk a', 'wk a'])
    assert.deepEqual(linesOfEditor(['nvim', '-c', 'term ++a ++b=1 c d']), ['c d'])
  })
  it('stand behind the folders that the code goes to, each by itself while they are few', () => {
    assert.deepEqual(behindFolders([], ['a', 'b']), ['a', 'b'])
    assert.deepEqual(behindFolders(['x', 'y', 'x'], ['a', 'b']), ['a', 'b', 'cd x\ncd y\na', 'cd x\ncd y\nb'])
    const folders = Array.from({ length: 50 }, (_, at) => `f${at}`)
    assert.deepEqual(behindFolders(folders, Array.from({ length: 41 }, () => 'a')).at(-1)?.split('\n').length, 91)
  })
  it('are found in the time a hook has', () => {
    const before = process.cpuUsage()
    for (const code of ['!', '!a ', 'te ', 'te ++a ', 'cd a|', '%sh{', '"a b" ', "''", '<C-a', '\\"', '(cd "a") ', '(a "b c") ']) for (const program of ['nvim', 'emacs', 'kak']) for (const front of ['', '"', '(']) linesOfEditor([program, `${front}${code.repeat(60_000 / code.length)}`])
    const { user, system } = process.cpuUsage(before)
    assert.ok((user + system) / 1e6 < 20, `${(user + system) / 1e6} s`)
  })
})
