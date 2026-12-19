import { randomUUID } from 'node:crypto'
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { LaunchPlan, MemberHost } from '../../ports/index.ts'
import { asUserWindow, startFolderOf } from '../as-user.ts'
import { realRun, runOrThrow, type Run } from '../run.ts'

/** Waits without a loop of work: used between typing a command and pressing Enter. */
function sleepSync(milliseconds: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, milliseconds)
}

/** How long a typed command waits before Enter. Codex treats Enter that arrives with the text as part of it and does not run the command. */
const TYPE_THEN_ENTER_MS = 1000

/** The size of a session the harness makes. A person who attaches sees the windows at the size of their own terminal. */
const SESSION_COLUMNS = 200
const SESSION_ROWS = 50

/**
 * tmux refuses a command line of about 16 KB or more ("command too long"). A first prompt that carries a long issue can pass that, so the arguments longer
 * than this together are handed to the window through a script file instead of the tmux command line.
 */
const MAX_INLINE_BYTES = 8000

const shellWord = (word: string): string => (/^[A-Za-z0-9_@%+=:,./-]+$/.test(word) ? word : `'${word.replace(/'/g, `'\\''`)}'`)

/**
 * A script that runs `argv` as one command and removes itself first, in a folder only the user can open, so a long prompt does not go through the tmux
 * command line and stays unreadable to other users until the session has it. Returns its path.
 */
function writeStartScript(argv: readonly string[]): string {
  const folder = mkdtempSync(join(tmpdir(), 'scrum-start-'))
  const path = join(folder, 'start.sh')
  writeFileSync(path, `rm -f "$0"; rmdir "$(dirname "$0")" 2>/dev/null\nexec ${argv.map(shellWord).join(' ')}\n`, { mode: 0o600 })
  chmodSync(path, 0o600)
  return path
}

/**
 * The same script for a window that another user runs: a file in that user's start folder, which the user can read and remove (the group is the user's), where the
 * harness's own temporary folder is closed to every other account. Returns its path.
 */
function writeStartScriptFor(folder: string, argv: readonly string[], name: string): string {
  const path = join(folder, `start-${name}.sh`)
  // `wx`: a name that is there already (a link the user put in the folder) is refused, never written through.
  writeFileSync(path, `rm -f "$0"\nexec ${argv.map(shellWord).join(' ')}\n`, { mode: 0o660, flag: 'wx' })
  chmodSync(path, 0o660)
  return path
}

const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** The windows of a tmux session, and starting a member in one. */
export function tmuxHost(run: Run = realRun, sleep: (milliseconds: number) => void = sleepSync, startFolderFor: (user: string) => string = startFolderOf, scriptName: () => string = randomUUID): MemberHost {
  const hasSession = (session: string): boolean => run('tmux', ['has-session', '-t', `=${session}`]).status === 0
  /** The window is named by its id: a name can match more than one window, and an id is exact. Null when the session or the window is not there. */
  const windowId = (session: string, name: string): string | null => {
    const result = run('tmux', ['list-windows', '-t', `=${session}`, '-F', '#{window_id} #{window_name}'])
    if (result.status !== 0) return null
    return result.stdout.split('\n').map((line) => line.trim().split(' ')).find(([, ...words]) => words.join(' ') === name)?.[0] ?? null
  }
  /**
   * The pane of the window that holds the session the harness started for this member, or an error when there is none. tmux keeps the command a pane was
   * started with, and the harness starts a member with its name in the environment (`SCRUM_NAME=<name>`, quoted by tmux when it holds a space). Keys go to
   * that pane by its id: to the window they would go to whichever pane has the focus, and a window can hold a sidebar or a shell next to the member. A window
   * with no such pane (a shell, a sidebar, another program, a pane that has ended) gets no keys: a program that reads them may do something with each line.
   */
  /**
   * The member's pane in the window: its id, null when the window's panes were read and none is the member's, and undefined when they could not be read (tmux
   * refused or did not answer). The two are not the same: a pane that could not be seen is not a pane that is gone, and nothing is closed on that.
   */
  const paneOf = (id: string, name: string): string | null | undefined => {
    const result = run('tmux', ['list-panes', '-t', id, '-F', '#{pane_id}\t#{pane_dead}\t#{pane_start_command}'])
    if (result.status !== 0) return undefined
    const named = new RegExp(`(^|\\s)"?SCRUM_NAME=${escapeRegExp(name)}"?(\\s|$)`)
    const pane = result.stdout.split('\n').map((line) => line.split('\t')).find(([, dead = '', command = '']) => dead === '0' && named.test(command))?.[0]
    return pane === undefined || pane === '' ? null : pane
  }
  /**
   * The pane whose text stands for the member: its own pane, or the window's only pane when the window was not started by the harness (no name in its command).
   * Not the pane that has the focus: a window can hold a sidebar next to the member, and a capture of the window by its id is a capture of whichever has the focus,
   * which stays the same however much the member does. Null when the panes cannot be read, or the window holds several and none is the member's.
   */
  const readablePane = (id: string, name: string): string | null => {
    const own = paneOf(id, name)
    if (own !== undefined && own !== null) return own
    const result = run('tmux', ['list-panes', '-t', id, '-F', '#{pane_id}\t#{pane_dead}'])
    if (result.status !== 0) return null
    const panes = result.stdout.split('\n').map((line) => line.split('\t')).filter(([pane = '']) => pane !== '')
    return panes.length === 1 && panes[0]?.[1] === '0' ? (panes[0][0] ?? null) : null
  }
  const memberPane = (id: string, session: string, name: string): string => {
    const pane = paneOf(id, name)
    if (pane === undefined) throw new Error(`the panes of the window ${name} in the tmux session ${session} could not be read, so nothing was typed into it`)
    if (pane === null) throw new Error(`the window ${name} in the tmux session ${session} holds no session the harness started for ${name}, so nothing was typed into it`)
    return pane
  }
  /** Typed as text (`-l`, so a word of it is never read as a key), then Enter a moment later, as a person does: Enter sent with the text was not taken as a command by Codex. */
  const typeLine = (session: string, name: string, text: string): void => {
    const id = windowId(session, name)
    if (id === null) throw new Error(`there is no window named ${name} in the tmux session ${session}`)
    const pane = memberPane(id, session, name)
    runOrThrow(run, 'tmux', ['send-keys', '-t', pane, '-l', text])
    sleep(TYPE_THEN_ENTER_MS)
    runOrThrow(run, 'tmux', ['send-keys', '-t', pane, 'Enter'])
  }
  return {
    holdsMember: (session, name) => {
      const id = windowId(session, name)
      if (id === null) return null
      const pane = paneOf(id, name)
      return pane === undefined ? null : pane !== null
    },
    windows: (session) => {
      const result = run('tmux', ['list-windows', '-t', `=${session}`, '-F', '#{window_name}'])
      return result.status === 0 ? result.stdout.split('\n').map((line) => line.trim()).filter((line) => line !== '') : null
    },
    screen: (session, name) => {
      const id = windowId(session, name)
      if (id === null) return null
      const pane = readablePane(id, name)
      if (pane === null) return null
      const result = run('tmux', ['capture-pane', '-p', '-t', pane])
      return result.status === 0 ? result.stdout : null
    },
    press: (session, name, key) => {
      const id = windowId(session, name)
      if (id === null) throw new Error(`there is no window named ${name} in the tmux session ${session}`)
      runOrThrow(run, 'tmux', ['send-keys', '-t', memberPane(id, session, name), key])
    },
    say: (session, name, text) => typeLine(session, name, text),
    stop: (session, name, how) => {
      if (how === 'kill') {
        const id = windowId(session, name)
        if (id === null) throw new Error(`there is no window named ${name} in the tmux session ${session}`)
        runOrThrow(run, 'tmux', ['kill-window', '-t', id])
      } else typeLine(session, name, '/exit')
    },
    start: (session, plan: LaunchPlan) => {
      // A session made with no terminal is 80 by 24, where a member's questions break and scroll off the screen the harness reads: make it wide and tall.
      // The folder of a window another user runs may not be one the harness's own user can enter, so the session is made where the harness is.
      const startIn = plan.asUser === undefined ? ['-c', plan.dir] : []
      if (!hasSession(session)) runOrThrow(run, 'tmux', ['new-session', '-d', '-s', session, '-n', 'home', '-x', String(SESSION_COLUMNS), '-y', String(SESSION_ROWS), ...startIn])
      const env = Object.entries(plan.env).map(([key, value]) => `${key}=${value}`)
      const isLong = [...env, ...plan.argv].reduce((total, word) => total + Buffer.byteLength(word) + 1, 0) > MAX_INLINE_BYTES
      // The environment stays on the command line: the harness finds a member's pane by its name there.
      const { asUser } = plan
      // What a session of another user writes to its terminal must not reach the clipboard of the terminal that the harness user's tmux is shown on: tmux sets that clipboard only when it copies itself.
      if (asUser !== undefined) runOrThrow(run, 'tmux', ['set-option', '-s', 'set-clipboard', 'external'])
      const script = isLong ? (asUser === undefined ? writeStartScript(plan.argv) : writeStartScriptFor(startFolderFor(asUser), plan.argv, scriptName())) : null
      const words = script === null ? plan.argv : ['sh', script]
      try {
        runOrThrow(run, 'tmux', ['new-window', '-d', '-t', `=${session}`, '-n', plan.name, ...startIn, ...(asUser === undefined ? ['env', ...env, ...words] : asUserWindow(asUser, plan.dir, env, words))])
      } catch (error) {
        if (script !== null) rmSync(asUser === undefined ? join(script, '..') : script, { recursive: true, force: true })
        throw error
      }
    },
  }
}
