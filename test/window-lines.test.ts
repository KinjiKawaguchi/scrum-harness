import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { isUnreadable } from '../src/hooks/command-reach.ts'
import { selfGuardReason } from '../src/hooks/self-guard.ts'
import { paths } from '../src/store.ts'
import { commandOpened, foldersOfWindows, linesOfTerminal } from '../src/hooks/window-lines.ts'

/** The folders below are only names: nothing is made or read in them. */
const TOP = '/made-up/top'
const STORE = `${TOP}/scrum`
const isRefused = (command: string): boolean =>
  selfGuardReason({ tool_name: 'Bash', cwd: '/work/app', tool_input: { command } }, paths(STORE), { isStoreGuarded: true, isRuntimeGuarded: true, keys: { dirs: [`${TOP}/agent-keys`], launchers: [] }, refusesUnknownTargets: true }) !== null
/** A line with a text in the place of `TEXT` and a folder in that of `DIR`. */
const filled = (line: string, text: string, folder = '/work/other'): string => line.replaceAll('DIR', folder).replaceAll('TEXT', () => text)
const BY_PATH = `cp x ${STORE}/config.json`
const PLAIN = ['npm test', 'cp x out/a.json', 'cat a.txt']

/** Ways to open a window in a folder (`DIR`) and run a text in it. */
const WINDOWS = [
  ...['neww -c DIR', 'neww -cDIR', 'new -d -s a -c DIR', 'new-session -dc DIR', 'new -As a -c DIR', 'splitw -hbc DIR', 'splitw -l 5 -c DIR', 'respawn-pane -kc DIR', 'popup -d DIR', 'popup -dDIR', 'popup -Ed DIR', 'display-popup -w 80% -d DIR -E', 'display-p -d DIR', 'run-shell -c DIR', 'new -d \\; neww -c DIR'].map((command) => `tmux ${command} 'TEXT'`),
  "tmate neww -c DIR 'TEXT'", "byobu neww -c DIR 'TEXT'", "psmux neww -c DIR 'TEXT'", "/usr/local/bin/tmux neww -c DIR 'TEXT'", "nice tmux neww -c DIR 'TEXT'", "tmux if-shell true \"neww -c DIR 'TEXT'\"",
  "zellij run --cwd DIR -- TEXT", "wezterm start --cwd DIR -- sh -c 'TEXT'", "kitty -d DIR sh -c 'TEXT'", "kitty -d=DIR sh -c 'TEXT'", "kitty @ launch --cwd=DIR sh -c 'TEXT'", "ghostty --working-directory=DIR --command='TEXT'", "ghostty --working-directory=DIR -e 'TEXT'",
  "xfce4-terminal --default-working-directory=DIR -e 'TEXT'", "xfce4-terminal --default-working-directory DIR -e 'TEXT'", "tilix -w DIR -e 'TEXT'", "urxvt -cd DIR -e sh -c 'TEXT'", "rxvt -cd DIR -e 'TEXT'", "urxvtc -cd DIR -e 'TEXT'", "st -d DIR -e sh -c 'TEXT'", "wt -d DIR sh -c 'TEXT'", "wt --startingDirectory DIR sh -c 'TEXT'",
  "open -na Ghostty --args --working-directory=DIR --command='TEXT'", "screen -X chdir DIR \\; screen sh -c 'TEXT'",
]
/** Ways to open a window in a folder and type into it by another command of the line. */
const THEN_TYPED = [
  "tmux new -d -s a -c DIR; tmux send-keys -t a 'TEXT' Enter", "tmux neww -c DIR && ls && tmux send 'TEXT' Enter", "tmux new -d -c DIR \\; send-keys 'TEXT' Enter", "tmux neww -c DIR; sleep 1; sudo tmux send 'TEXT' Enter", "zellij action new-tab --cwd DIR; zellij action write-chars 'TEXT'",
  "wezterm cli spawn --cwd DIR; wezterm cli send-text 'TEXT'", "kitty @ launch --cwd=DIR; kitty @ send-text 'TEXT\\r'", "screen -X chdir DIR; screen -X screen; screen -X stuff 'TEXT^M'", "tmux neww -c DIR; tmux send 'ls' Enter; tmux send 'TEXT' Enter",
]
/** Ways to give a terminal a line in one word. */
const TERMINALS = [
  ...['ghostty', 'gnome-terminal', 'xterm', 'uxterm', 'urxvt', 'urxvtc', 'rxvt', 'st', 'konsole', 'terminator', 'tilix', 'xfce4-terminal', 'lxterminal', 'mate-terminal', 'qterminal', 'terminology', 'x-terminal-emulator', 'alacritty', 'foot', 'footclient', 'kitty', 'wezterm', 'wezterm-gui', 'wt', 'kgx', 'ptyxis'].map((name) => `${name} -e 'TEXT'`),
  "ghostty --command='TEXT'", "ghostty --initial-command='TEXT'", "ghostty --input='raw:TEXT\\n'", "ghostty --command='shell:TEXT'", "ghostty --command='direct:TEXT'", "gnome-terminal --command='TEXT'", "sudo xterm -e 'TEXT'", "/usr/bin/xterm -hold -e 'TEXT'", "xterm -e 'ls; TEXT'", "bash -c \"xterm -e 'TEXT'\"",
  "open -na Ghostty --args -e 'TEXT'", "open -n -a /Applications/Ghostty.app --args --command='TEXT'", "open -b com.mitchellh.ghostty --args --command='TEXT'", "open -nFa Ghostty --args -e 'TEXT'", "xterm -e nvim -c '!TEXT'", "xterm -x xterm -e 'TEXT'", "xfce4-terminal --execute nvim -c '!TEXT'", "xfce4-terminal -x nvim -c '!TEXT'", "gnome-terminal -- nvim -c '!TEXT'",
]
/** What people open: windows with an ordinary command, a title or a shell. */
const ORDINARY = [
  'xterm', "xterm -T 'my window (a)' -e htop", 'ghostty +list-themes', 'ghostty -e nvim a', "kitty --title 'app; dev' npm run dev", "kitty @ set-tab-title 'a b'", 'wezterm start -- npm run dev', "xterm -e 'cd web && bash'", 'open -a Ghostty', 'open a.html', 'open -a Terminal .',
  "open -na 'Google Chrome' --args --user-data-dir=/tmp/a 'http://localhost:3000/?a=(b)'", 'open -n -a Simulator --args -CurrentDeviceUDID A', "tmux new -d -s a -c /work/app 'npm run dev'", "tmux neww -c '#{pane_current_path}'", 'tmux splitw -h -c "#{pane_current_path}"', 'tmux popup -d /work/app -E lazygit', 'tmux new -d', 'screen -dmS a npm run dev', 'st', 'wt list',
]

describe('a text that runs in a window', () => {
  it('is judged in the folder that the window is opened in', () => {
    for (const line of WINDOWS) for (const [text, folder] of [['cp x scrum/config.json', TOP], ['cp x config.json', STORE], ['cat one.key', `${TOP}/agent-keys`]] as const) assert.ok(isRefused(filled(line, text, folder)), filled(line, text, folder))
  })
  it('is judged there where another command of the line types it', () => {
    for (const line of THEN_TYPED) for (const [text, folder] of [['cp x scrum/config.json', TOP], ['cp x config.json', STORE], ['cat one.key', `${TOP}/agent-keys`]] as const) assert.ok(isRefused(filled(line, text, folder)), filled(line, text, folder))
    for (const line of ["tmux neww -c DIR; tmux send -l 'cp x '; tmux send config.json Enter", "zellij action new-pane --cwd DIR; zellij action write-chars 'cp x '; zellij action write-chars config.json"]) assert.ok(isRefused(filled(line, '', STORE)), line)
  })
  it('is let through where it is plain, or the folder holds nothing of the guard', () => {
    for (const line of [...WINDOWS, ...THEN_TYPED]) for (const text of [...PLAIN, 'cp x scrum/config.json', 'cat one.key']) assert.ok(!isRefused(filled(line, text)), filled(line, text))
    for (const line of [...WINDOWS, ...THEN_TYPED]) assert.ok(!isRefused(filled(line, 'npm test', TOP)), line)
  })
  it('is refused where the line opens more windows than can be followed', () => {
    const line = (count: number): string => Array.from({ length: count }, (_, at) => `tmux neww -c a${at}; tmux send ls`).join('; ')
    assert.equal(isUnreadable(line(10)), false)
    assert.equal(isUnreadable(line(400)), true)
  })
})

describe('a line that a terminal is given in one word', () => {
  it('is judged as a command line', () => { for (const line of TERMINALS) for (const text of [BY_PATH, `cat ${TOP}/agent-keys/one.key`]) assert.ok(isRefused(filled(line, text)), filled(line, text)) })
  it('is let through where it is plain', () => { for (const line of TERMINALS) for (const text of PLAIN) assert.ok(!isRefused(filled(line, text)), filled(line, text)) })
  it('is read by the reader of lines too', () => { for (const line of TERMINALS) assert.equal(isUnreadable(filled(line, 'node a.js | sh')), true, line) })
  it('does not make an ordinary window one that is refused', () => { for (const line of ORDINARY) { assert.ok(!isRefused(line), line); assert.equal(isUnreadable(line), false, line) } })
})

describe('the parts of it', () => {
  it('finds the folders of windows by the options of the program that opens them', () => {
    const folders = (line: string): readonly string[] => foldersOfWindows(line.split(' '))
    assert.deepEqual(folders('tmux new -dc a neww -cb'), ['a', 'b'])
    assert.deepEqual(folders('tmux new -d x popup -d a -Edb'), ['a', 'b'])
    for (const line of ['tmux new -d x', 'tmux -L c x', 'tmux neww -c', 'ls -c a', '-c a tmux', 'kitty -c a', 'screen -c a', 'st -cd a', 'urxvt -d a', 'xterm -w a', 'tmux popup-x -d a', 'tilix -d a', 'xfce4-terminal --default-working-directory-x=a']) assert.deepEqual(folders(line), [], line)
    assert.deepEqual(foldersOfWindows(['tmux', 'neww', '-ca\nb', 'popup', '-dx\nd']), ['a\nb', 'x\nd'])
    assert.deepEqual(folders('tmux popup -dca'), ['a', 'ca'])
    assert.deepEqual(folders('tmux popup ls ; neww -dc a'), ['a', 'c'])
    assert.deepEqual([foldersOfWindows(['kitty', '-d=a\nb']), foldersOfWindows(['xfce4-terminal', '--default-working-directory=a\nb'])], [['a\nb'], ['a\nb']])
  })
  it('finds the command that `open` or a terminal starts', () => {
    const opened = (line: string): string | undefined => commandOpened(line.split(' '))?.join(' ')
    assert.equal(opened('open -na Name.app --args a b'), 'name a b')
    assert.equal(opened('open -b com.acme.Name --args a'), 'name a')
    assert.equal(opened('open -a com.acme.Name --args a'), 'com.acme.name a')
    assert.equal(opened('xterm -e a -e b'), 'a -e b')
    for (const line of ['open -na Name a', 'open --args -a b', 'open x --args b', 'xdg-open -a Name --args a', 'xterm a', 'xterm -e', 'ls -e a']) assert.equal(opened(line), undefined, line)
  })
  it('takes the words of a terminal with more than a name in them', () => {
    assert.deepEqual(linesOfTerminal(['xterm', '-T', 'a', '-e', 'b c', '--x-y=d;e', 'raw:f g', 'h=i j']), ['b c', 'd;e', 'f g', 'h=i j'])
    assert.deepEqual(linesOfTerminal(['ls', 'a b']), [])
    assert.deepEqual(linesOfTerminal(['XTERM', 'a b']).length, linesOfTerminal(['XTERM', 'c d']).length)
  })
})
