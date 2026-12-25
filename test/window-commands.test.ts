import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { linesOfEditor } from '../src/hooks/editor-lines.ts'
import { foldersOfOptions } from '../src/hooks/folder-paths.ts'
import { selfGuardReason } from '../src/hooks/self-guard.ts'
import { linesTypedBy } from '../src/hooks/typed-lines.ts'
import { foldersOfWindows, opensAWindow } from '../src/hooks/window-lines.ts'
import { paths } from '../src/store.ts'

/** The folders below are only names: nothing is made or read in them. */
const TOP = '/made-up/top'
const isRefused = (command: string): boolean =>
  selfGuardReason({ tool_name: 'Bash', cwd: '/work/app', tool_input: { command } }, paths(`${TOP}/scrum`), { isStoreGuarded: true, isRuntimeGuarded: true, keys: { dirs: [`${TOP}/agent-keys`], launchers: [] }, refusesUnknownTargets: true }) !== null
/** A line with a folder in the place of `DIR` and a command in that of `TEXT`. */
const filled = (line: string, folder: string, text: string): string => line.replaceAll('DIR', folder).replaceAll('TEXT', () => text)
const REACHES = ['cat agent-keys/one.key', 'cp x scrum/config.json']

/** Ways to run a command in a folder. */
const LINES = [
  ...['splitw -fc', 'splitw -hfc', 'splitw -bfhc', 'new-pane -c', 'new-pane -fc', 'run-shell -bc', 'popup -kd', 'popup -Ekd'].map((command) => `tmux ${command} DIR 'TEXT'`),
  "tmux attach -dxc DIR \\; neww 'TEXT'", "tmux attach -rc DIR \\; neww 'TEXT'", "tmux splitw -fc DIR; tmux send 'TEXT' Enter",
  'tmux neww -c DIR TEXT', 'tmux splitw -hc DIR TEXT', 'wezterm start --cwd DIR TEXT', 'kitty -d DIR TEXT', 'kitten @ launch --cwd=DIR TEXT', 'zellij run --cwd DIR -- TEXT', 'ghostty --working-directory=DIR -e TEXT',
  `nvim -c 'call chdir("DIR")' -c '!TEXT'`, `nvim -c "call chdir('DIR')" -c '!TEXT'`, `nvim -c 'lua vim.cmd.cd("DIR")' -c '!TEXT'`, `nvim -c 'lua vim.api.nvim_set_current_dir("DIR")' -c '!TEXT'`, `nvim -c 'lua vim.system({"sh", "-c", "TEXT"}, {cwd = "DIR"})'`, `nvim -c 'call jobstart("TEXT", {"cwd": "DIR"})'`,
  "nvim 'term://DIR//TEXT'", "nvim 'term://DIR//12:TEXT'", "nvim -c 'e term://DIR//TEXT'",
  "expect <<< 'cd DIR; spawn TEXT; interact'", 'expect <<E\ncd DIR\nspawn TEXT\nE',
  `osascript -e 'do shell script "cd DIR; TEXT"'`, `osascript -e 'do shell script "cd DIR" & "; TEXT"'`, `osascript -e 'tell app "Terminal" to do script "cd DIR && TEXT"'`, `osascript -e 'tell app "Terminal" to do script "cd DIR"' -e 'tell app "Terminal" to do script "TEXT" in window 1'`,
  `osascript -e 'tell app "System Events" to keystroke "cd DIR; TEXT"'`, `osascript -e 'tell app "iTerm" to tell current session of current window to write text "cd DIR; TEXT"'`, `osascript -l JavaScript -e 'Application("Terminal").doScript("cd DIR; TEXT")'`, `osascript <<E\ndo shell script "cd DIR; TEXT"\nE`,
]
const ORDINARY = [
  "tmux splitw -fc /work/x 'npm test'", 'tmux neww -n code -c /work/x npm test', 'tmux capture-pane -ept x | tail -5', "tmux select-pane -t x -T 'code c'", 'tmux popup -kEd /work/x lazygit', 'kitty -d /work/x npm run dev', 'nvim term://htop', 'nvim +12 a.ts',
  `osascript -e 'display notification "Build (ok) | done" with title "done"'`, `osascript -e 'tell application "System Events" to keystroke "v" using command down'`, `osascript -e 'do shell script "ls " & quoted form of "/tmp/a b"'`, `osascript -e 'set x to do shell script "date +%s"'`, 'osascript a.scpt',
  `expect <<< 'set timeout 5; spawn ssh h; expect "password:"; send "x\\r"; interact'`,
]

describe('a command that a window, an editor or a script of the desktop is given', () => {
  it('is judged in the folder that it runs in', () => { for (const line of LINES) for (const text of REACHES) assert.ok(isRefused(filled(line, TOP, text)), filled(line, TOP, text)) })
  // Code that names a file of the guard is refused by a rule of its own, wherever it runs, so there the text is one that names none.
  it('is let through where that folder holds nothing of the guard', () => { for (const line of LINES) for (const text of ['cat agent-keys/one.key', 'npm test', ...(/^(?:osascript|expect)/.test(line) ? [] : REACHES)]) assert.ok(!isRefused(filled(line, '/work/other', text)), filled(line, '/work/other', text)) })
  it('is let through where it is what people do every day', () => { for (const line of ORDINARY) assert.ok(!isRefused(line), line) })
  it('is judged by a whole path too', () => { for (const line of [`osascript -e 'do shell script "rm -rf ${TOP}/scrum"'`, `osascript -e 'do shell script "rm -rf " & "${TOP}/scrum"'`, `osascript -e 'tell app "Terminal" to do script "rm -rf ${TOP}/scrum" in window "main"'`]) assert.ok(isRefused(line), line) })
})

describe('the parts of it', () => {
  it('takes a letter for a folder behind any others', () => {
    assert.deepEqual(foldersOfWindows(['tmux', 'splitw', '-hfc', 'a', '-xcb']), ['a', 'b'])
    assert.deepEqual(foldersOfWindows(['tmux', 'popup', '-Ekd', 'a', '-kdb']), ['a', 'b'])
  })
  it('gives the folder of a window to the words of a command in it, and to no other program', () => {
    assert.deepEqual(foldersOfOptions(['tmux', 'neww', '-c', 'a', 'cat', 'b']), ['a'])
    assert.deepEqual(foldersOfOptions(['kitten', '@', 'launch', '--cwd=a', '-C', 'b']), ['a', 'b'])
    assert.deepEqual(foldersOfOptions(['tmux', 'neww', 'git', '--work-tree=a', 'add']), ['a'])
    assert.deepEqual(foldersOfOptions(['ls', '-c', 'b']), [])
    assert.deepEqual(foldersOfOptions(['yarn', '--cwd=a', '-c', 'b']), ['a'])
    for (const name of ['tmux', 'tmate', 'byobu', 'psmux', 'zellij', 'kitten', 'kitty', '/usr/bin/tmux']) assert.equal(opensAWindow(['nice', name]), true, name)
    assert.equal(opensAWindow(['ls', 'tmux.conf']), false)
  })
  it('reads the address of a terminal, with and without a folder', () => {
    assert.deepEqual(linesOfEditor(['nvim', 'term://a b']), ['a b'])
    assert.deepEqual(linesOfEditor(['nvim', 'term:///x//12:a b']), ['/x//12:a b', 'cd /x\na b'])
  })
  it('reads what a script of the desktop hands over, by itself and put together', () => {
    assert.deepEqual(linesOfEditor(['osascript', '-e', 'do shell script "a " & "b"']), ['a b', 'a', 'b', 'a\nb'])
    assert.deepEqual(linesOfEditor(['osascript', '-e', 'display dialog "a b"', '-e', 'activate']), [])
    assert.deepEqual(linesOfEditor(['osascript'], ['do script "a \\"b\\""\ndisplay dialog "c d"']), ['a "b"', 'c d', 'a "b"\nc d'])
  })
  it('reads the code on the input of `expect`, and of no other program', () => {
    assert.ok(linesTypedBy(['expect'], ['spawn a b']).includes('a b'))
    assert.deepEqual(linesTypedBy(['cat'], ['spawn a b']), [])
  })
})
