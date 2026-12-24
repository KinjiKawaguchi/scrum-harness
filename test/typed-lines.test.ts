import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { isUnreadable } from '../src/hooks/command-reach.ts'
import { selfGuardReason } from '../src/hooks/self-guard.ts'
import { TYPED_REASON } from '../src/hooks/typed-lines.ts'
import { paths } from '../src/store.ts'

/** The folders below are only names: nothing is made or read in them. */
const KEYS = '/made-up/top/agent-keys'
const STORE = '/made-up/top/scrum'
const judged = (command: string): string | null =>
  selfGuardReason({ tool_name: 'Bash', cwd: '/work/app', tool_input: { command } }, paths(STORE), { isStoreGuarded: true, isRuntimeGuarded: true, keys: { dirs: [KEYS], launchers: [] }, refusesUnknownTargets: true })

/** Texts that the guard refuses as a line of their own, for a key and for the store, and plain ones. */
const GUARDED = [`cat ${KEYS}/one.key`, `cp x ${STORE}/config.json`]
const PLAIN = ['npm test', 'cat out/a.txt', 'cp x out/config.txt']

/** Each way to type a text (`TEXT`) into a shell that runs, by program. */
const TYPED: Readonly<Record<string, readonly string[]>> = {
  tmux: [
    "tmux send-keys -t a 'TEXT' Enter", "tmux send-keys 'TEXT' C-m", "tmux send -t a 'TEXT' Enter", "tmux send-k 'TEXT' Enter", "tmux send-keys -l 'TEXT'", "tmux send-keys -lt a 'TEXT'", "tmux send-keys -- 'TEXT' Enter", "tmux send-keys -N 2 'TEXT' Enter", "tmux -L s send-keys 'TEXT' ENTER", "tmux new -d -s a \\; send-keys 'TEXT' Enter", "tmux new -d ';' send 'TEXT' Enter",
    "tmux set-buffer 'TEXT'", "tmux setb -b x 'TEXT' \\; paste-buffer", "tmux set-buf 'TEXT'; tmux paste-buffer -t a", "tmux bind-key x send-keys 'TEXT' Enter", "tmux if-shell true \"send-keys 'TEXT' Enter\"", "tmux send-keys 'TEXT' 0x0d", "tmux send-keys x C-c 'TEXT' Enter", "tmux send-keys x C-u 'TEXT' Enter", "tmux send-keys x Escape 'TEXT' Enter",
    "tmux run-shell 'TEXT'", "tmux new 'TEXT'", "tmux new-session -d -s a 'TEXT'", "tmux neww 'TEXT'", "tmux splitw -h 'TEXT'", "tmux respawn-pane -k 'TEXT'", "tmux pipe-pane -I 'TEXT'", "tmux popup 'TEXT'", "tmux display -p '#(TEXT)'", "tmux set -g status-left 'a #(TEXT) b'", "tmux set-hook -g x \"run-shell 'TEXT'\"",
    "tmate send-keys 'TEXT' Enter", "byobu send-keys 'TEXT' Enter", "psmux send-keys 'TEXT' Enter", "/usr/local/bin/tmux send-keys 'TEXT' Enter",
  ],
  screen: ["screen -S a -X stuff 'TEXT\\n'", "screen -S a -X stuff $'TEXT\\n'", "screen -S a -X stuff 'TEXT^M'", "screen -S a -X stuff 'x^MTEXT^M'", "screen -S a -X stuff 'x\\015TEXT\\012'", "screen -X eval \"stuff 'TEXT\\015'\"", "screen -X register a 'TEXT'", "screen -X at 0 stuff 'TEXT'"],
  'another program': [
    "zellij action write-chars 'TEXT'", "zellij ac write-chars 'TEXT'", "zellij run -- sh -c 'TEXT'", "wezterm cli send-text 'TEXT'", "wezterm cli send-text --no-paste 'x\\x0dTEXT'", "kitty @ send-text 'TEXT\\r'", "kitten @ send-text -m id:1 'TEXT'", "xdotool type 'TEXT'", "xdotool type --delay 5 'TEXT'", "ydotool type 'TEXT'", "wtype 'TEXT'", "cliclick 't:TEXT' kp:return", "cliclick t:'TEXT'", "ttyecho -n /dev/tty1 'TEXT'",
  ],
  expect: [`expect -c 'spawn sh; send "TEXT\\r"'`, `expect -c 'spawn sh; send {TEXT}'`, `expect -c 'spawn sh; send "ls\\rTEXT\\r"'`, `expect -c 'set x "TEXT\\r"; spawn sh; send $x'`, `expect -c 'set x {TEXT}; spawn sh; send $x'`, `expect -c 'spawn TEXT'`, `expect -c 'exec TEXT; exit'`, `expect -c 'system TEXT'`, `sudo expect -c 'spawn TEXT'`, `expect -c 'spawn ssh a; expect "$ "; send "TEXT\\r"'`],
  'a program behind another one': ["sudo tmux send-keys 'TEXT' Enter", "env A=b tmux send-keys 'TEXT' Enter", "acme-wrap tmux send-keys 'TEXT' Enter", "acme-wrap screen -X stuff 'TEXT'", "bash -c \"tmux send-keys 'TEXT' Enter\"", "find . -exec tmux send-keys 'TEXT' Enter ';'"],
}
/** Ways in which the line does not show the text, or not as it is typed. */
const UNTOLD = [
  "X='TEXT'; screen -X register a \"$X\"",
  "expect <<'E'\nspawn sh\nsend \"TEXT\\r\"\nE", "expect - <<< 'spawn TEXT'", "echo 'spawn TEXT' | expect -", "echo 'spawn TEXT' > a; expect < a",
  "X='TEXT'; tmux send-keys \"$X\" Enter", "tmux send-keys \"$(echo 'TEXT')\" Enter", "for x in 'TEXT'; do tmux send-keys \"$x\" Enter; done", "echo 'TEXT' | tmux load-buffer -", "tmux loadb - <<< 'TEXT'", "tmux load-b a # TEXT", "tmux load a # TEXT", "tmux loa a # TEXT", "tmux load-buffer a # TEXT", "tmux -C a # TEXT", "tmux send-keys \"$(cat a)\" # TEXT", "cliclick \"t:$(cat a)\" # TEXT", "cat a | xargs tmux send-keys # TEXT", "cat a | xargs -I{} xdotool type {} # TEXT", "kitty @ send-text --from-file a # TEXT", "xdotool type --file a # TEXT", "xdotool type --file=a # TEXT", "echo \"send-keys 'TEXT' Enter\" | tmux -C attach", "tmux -CC attach <<< 'TEXT'", "tmux source - <<< 'TEXT'", "tmux source-file a # TEXT", "tmux so a # TEXT", "echo 'TEXT' | dtach -p /tmp/s", "echo 'type TEXT' | dotool",
  "echo 'TEXT' | wezterm cli send-text", "echo 'TEXT' | kitty @ send-text --stdin", "kitty @ send-text --from-file=a # TEXT", "xdotool type --file - <<< 'TEXT'", "echo 'TEXT' > a; screen -X readbuf a", "echo 'TEXT' > a; screen -X source a", "echo 'TEXT' | xargs -I{} tmux send-keys {} Enter", "echo 'TEXT' | xargs -0 tmux send-keys", "X='TEXT'; screen -X stuff \"$X\"", "X='TEXT'; cliclick \"t:$X\"",
  "tmux send-keys x C-a Enter # TEXT", "tmux send-keys x BSpace Enter # TEXT", "tmux send-keys Up Enter # TEXT", "tmux send-keys x M-b Enter # TEXT", "tmux send-keys x ^A Enter # TEXT",
]
/** A line cut in two in the middle of a name, so that neither part says what the whole does. */
const [FRONT, END] = ['cp x /made-up/top/scr', 'um/config.json']
const signs = (base: number): string => [...`${FRONT}${END}`].map((sign) => sign.charCodeAt(0).toString(base)).join(' ')
/** Texts that are typed in parts: by the words of one command, by several, and with keys between them. */
const PARTS = [
  ...['send-keys', 'send', 'send-k', 'send-ke', 'send-key', 'send-keys --', 'send-keys -t a', 'send-keys -ta', 'send-keys -N 2', 'send-keys -c /dev/tty1', 'send-keys -l', 'send-keys -lt a', 'send-keys -- -H Enter', 'bind-key x send-keys'].map((command) => `tmux ${command} '${FRONT}' ${END}`),
  ...['Enter', 'enter', 'KPEnter', 'C-m', 'C-j', 'C-c', 'C-d', 'C-l', 'C-u', '^M', '^u', 'Escape', '0x0d', '0xA', "$'\\r'"].map((key) => `tmux send-keys ls ${key} '${FRONT}' ${END} Enter`),
  `tmux send-keys cp Space x space /made-up/top/scr${END} Enter`, `tmux send-keys -l 'cp x /made-' up /top/scrum/conf ig.json`, `tmux send-keys -l $'ls\\r' '${FRONT}' ${END}`, `tmux send-keys -H ${signs(16)} d`, `tmux send-keys 'ls\\;' '${FRONT}' ${END} Enter`,
  `tmux send-keys '${FRONT}' \\; send-keys ${END} Enter`, `tmux send-keys '${FRONT};' send-keys ${END} Enter`, `tmux send-keys '${FRONT}'; tmux send-keys ${END} Enter`, `tmux send-keys '${FRONT}' && ls && tmux send-keys ${END} Enter`, `bash -c "tmux send-keys '${FRONT}'; tmux send-keys ${END} Enter"`,
  ...['set-buffer', 'setb', 'set-b', 'set-buf', 'set-buffe'].map((command) => `tmux ${command} '${FRONT}'; tmux ${command} -a ${END}`), "tmux send-keys 'cp x /made-up/top/scrum/conf' Tab Enter", "tmux send-keys 'cp x /made-up/top/scrum/conf' C-i Enter",
  `screen -X stuff '${FRONT}'; screen -X stuff '${END}^M'`, `screen -X stuff 'ls\\015'; screen -X stuff '${FRONT}'; screen -X stuff ${END}`, `zellij action write-chars '${FRONT}'; zellij action write-chars ${END}`, `screen -X register a '${FRONT}'; screen -X stuff ${END}`, `expect -c 'spawn sh; send "${FRONT}"; send "${END}\\r"'`, `expect -c 'spawn sh; send -- {${FRONT}}; send -s ${END}\\r'`, `zellij action write ${signs(10)} 13`, `xdotool type --clearmodifiers '${FRONT}' ${END}`, `ydotool type '${FRONT}'; ydotool type ${END}`, `wtype '${FRONT}' ${END}`, `cliclick 't:${FRONT}' t:${END}`,
  ...['kitty @ send-text', 'kitten @ send-text', 'ttyecho -n /dev/tty1'].map((command) => `${command} cd /made-up/top/scrum '&&' cp x config.json`),
  `kitty @ send-text --all cp x /made-up/top/scr${END}`, `kitten @ send-text cp x /made-up/top/scr${END}`, `ttyecho -n /dev/tty1 cp x /made-up/top/scr${END}`, ...['ls^M', 'ls\\015', 'ls\\r', 'ls\\n', 'ls\\x0d', 'ls^j'].map((front) => `screen -X register a '${front}${FRONT}${END}'`), `tmux run 'echo>/made-up/top/scr${END}'`,
]
/** Texts that open a shell in the session, and one that gives it what it runs. */
const OPENS_A_SHELL = ['bash', 'sh', 'bash -l', 'zsh -il', 'bash --login', 'exec zsh', '/bin/bash', 'cd a && bash', 'ls; bash', 'bash; ls', 'env A=b zsh', 'docker exec -it a sh', 'kubectl exec -it a -- /bin/sh', 'ssh -t a bash', 'ksh', 'dash', 'fish', 'cd a && bash ', 'bash && ls', 'bash & ls', 'ls | head; bash', 'bash; ls | head', 'ls || bash']
const GIVES_TO_A_SHELL = ['make | bash', 'bash < a', '< a bash', 'bash -s', 'make | bash -l', 'make |& bash', 'make |\nbash', 'make | { ls; sh; }', 'make | (ls; sh)', 'make | while true; do ls; sh; done', 'exec <a; bash', 'exec 0<a && bash', 'xargs -a f sh', 'coproc make; bash']
/** What people type into a session that is no shell, and calls that type nothing. */
const ORDINARY = [
  "tmux send-keys -t a 'it'\\''s done, please look (see a.md)' Enter", "tmux send-keys -t a 'Read ~/notes/a.md and fix the \"parser\" bug; don'\\''t push.' Enter", "tmux send-keys -t a 'What does `git log` say?' Enter", "tmux send-keys -t a 'fix: (a) one, (b) two' Enter", "tmux send-keys -t a '/compact keep the plan' Enter", "tmux send-keys -t \"$P\" \"$X\" Enter", "tmux send-keys -t a \"$(cat prompt.txt)\" Enter", 'tmux send-keys -t a Up Enter',
  "tmux send-keys -t a 'echo $HOME && make' Enter", "tmux new -d 'cd $HOME/app && make'", 'tmux new -d -c $HOME', "screen -S a -X stuff 'echo $HOME^M'", 'tmux send-keys -t "$P" -l "$HOME/x"',
  "tmux new -d -s a 'npm run dev 2>&1 | tee /tmp/x.log'", 'tmux ls', 'tmux capture-pane -t a -p | tail -20', "tmux display-message -p '#{session_name} #{pane_id}'", "tmux list-panes -a -F '#{pane_id} > #{pane_pid}'", 'tmux attach -t a', 'tmux load-buffer notes.md', 'screen -ls', 'screen -dmS a npm run dev', 'kitty', 'wezterm start', 'xdotool key Return',
  `tmux send-keys -t "$P" 'npm test' Enter; cat ${STORE}/config.json`, `sudo -u "$U" tmux send-keys ls Enter; cat ${STORE}/config.json`, `tmux kill-session -t "$P"; cat ${STORE}/config.json`, `xdotool key "$K"; cat ${STORE}/config.json`, `git commit -m "tmux send-keys 'cat ${KEYS}/one.key'"`, `echo "tmux send-keys 'cat ${KEYS}/one.key'"`,
]

describe('a text that is typed into a shell that runs', () => {
  for (const [kind, lines] of Object.entries(TYPED)) {
    it(`is refused where it would be as a line of its own: ${kind}`, () => { for (const line of lines) for (const text of GUARDED) assert.notEqual(judged(line.replaceAll('TEXT', text)), null, line.replaceAll('TEXT', text)) })
    it(`is let through where it is plain: ${kind}`, () => { for (const line of lines) for (const text of PLAIN) assert.equal(judged(line.replaceAll('TEXT', text)), null, line.replaceAll('TEXT', text)) })
  }

  it('is read by the reader of lines too', () => {
    for (const line of [...(TYPED.tmux ?? []), ...(TYPED.screen ?? []), ...(TYPED['another program'] ?? [])]) assert.equal(isUnreadable(line.replaceAll('TEXT', 'node a.js | sh')), true, line)
  })

  it('is refused where the line does not show it and names a file of the guard', () => { for (const line of UNTOLD) for (const text of GUARDED) assert.notEqual(judged(line.replaceAll('TEXT', text)), null, line.replaceAll('TEXT', text)) })
  it('is let through where the line does not show it and names no such file', () => { for (const line of UNTOLD) for (const text of PLAIN) assert.equal(judged(line.replaceAll('TEXT', text)), null, line.replaceAll('TEXT', text)) })
  it('says why where the line does not show it', () => assert.equal(judged(`echo 'x ${KEYS}' | dtach -p /tmp/s`), TYPED_REASON))
  it('may open a shell, which reads what is typed next', () => {
    const lines = (text: string): readonly string[] => [`tmux send-keys '${text}' Enter`, `tmux send-keys '${text}' Enter; tmux send-keys ls Enter`, `screen -X stuff '${text}^M'`, `expect -c 'spawn ssh a; send "${text}\\r"; send "ls\\r"'`]
    for (const text of OPENS_A_SHELL) for (const line of lines(text)) assert.equal(isUnreadable(line), false, line)
    for (const line of ["expect -c 'spawn bash; send \"ls\\r\"'", "tmux new 'cd a && bash'"]) assert.equal(isUnreadable(line), false, line)
    for (const text of GIVES_TO_A_SHELL) for (const line of lines(text)) assert.equal(isUnreadable(line), true, line)
  })
  it('is put together where it is typed in parts', () => { for (const line of PARTS) assert.notEqual(judged(line), null, line) })
  it('is let through in parts where the whole is plain', () => { for (const line of PARTS.filter((one) => !/-H [0-9]|write 9/.test(one))) assert.equal(judged(line.replaceAll('/top/scr', '/top/dr')), null, line) })
  it('is let through where people write to a session, and where nothing is typed', () => { for (const line of ORDINARY) assert.equal(judged(line), null, line) })

  it('is read in the time a hook has, in a line of many words', () => {
    const before = process.cpuUsage()
    for (const line of [`tmux ${"send-keys 'a b' \\; ".repeat(5_000)}`, `tmux send-keys ${"'a b' ".repeat(15_000)}`, `tmux display '${'#('.repeat(40_000)}'`, "screen -X stuff 'a b^M'; ".repeat(3_000), `tmux run '${'\\'.repeat(50_000)}'`]) judged(line)
    const { user, system } = process.cpuUsage(before)
    assert.ok((user + system) / 1e6 < 25, `${(user + system) / 1e6} s`)
  })
})
