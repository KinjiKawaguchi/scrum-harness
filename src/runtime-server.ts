import { spawn } from 'node:child_process'
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, statSync, unlinkSync, chmodSync } from 'node:fs'
import { connect, createServer, type Socket } from 'node:net'
import { dirname, isAbsolute, join } from 'node:path'
import { releaseLock, replaceFile, tryLock } from './store.ts'

/**
 * A long-lived process that answers `scrum runtime` calls, so that a call does not start node and load the harness's modules (about 0.2 CPU-s and, on a
 * machine that swaps, seconds). `bin/scrum runtime` connects to its socket with `nc -U`, and falls back to answering by itself when there is none.
 *
 * A request is the state directory on one line, then the JSON request exactly as the node wrote it. The answer is the same JSON line the command prints,
 * and the connection closes. One server answers for every state directory (every team of the node), one request at a time: what it does for a request
 * is synchronous and short (it never waits for `gh`: a board read and the transcripts' reading are started in processes of their own).
 */
export type RuntimeServerOptions = {
  readonly socketPath: string
  /** The answer to a request for a state directory: the line the runtime command prints. Called with `SCRUM_STATE_DIR` left to it. */
  readonly answer: (stateDir: string, input: string) => string
  /** A value that changes when the source the server runs from changes: the server ends then, and the next call starts one that has the new source. */
  readonly sourceStamp: () => string
  /** How long without a request before it ends (default 20 minutes) */
  readonly idleMs?: number
  /** How often the source is looked at while no request comes (default 5 seconds), so that a change ends the server when it happens and not at the next call */
  readonly sourcePollMs?: number
  /** How long it runs at most (default 6 hours), so that nothing it holds grows without end */
  readonly maxAgeMs?: number
  /**
   * When this process began, in milliseconds (default: now minus the time the process has run). A stop asked for from then on (`requestStop`) ends the server
   * as soon as it listens: it reaches a server that was still loading when the stop came, which found no socket to ask.
   */
  readonly startedAtMs?: number
  /** Called when the server is listening */
  readonly onListening?: () => void
}

const DEFAULT_IDLE_MS = 20 * 60_000
const DEFAULT_MAX_AGE_MS = 6 * 3_600_000
/** A client that sent nothing complete in this long is dropped. */
const CLIENT_MS = 10_000
/** How often the source is looked at (a request after that checks it again). */
const STAMP_EVERY_MS = 1000
const DEFAULT_SOURCE_POLL_MS = 5000

/** The file a stop leaves next to the socket: the time, in milliseconds, at which it was asked for. */
export const stopMarkOf = (socketPath: string): string => `${socketPath}.stop`

/** How far ahead of now a mark may be dated: a clock that is a little ahead is no reason to disbelieve it, one that is far ahead would end every server that starts. */
const STOP_MARK_AHEAD_MS = 60_000

/** Whether a stop was asked for at or after `sinceMs`. A mark of an earlier stop says nothing about a server that began after it, and one dated more than a minute ahead says nothing true. */
function isStopAsked(socketPath: string, sinceMs: number): boolean {
  try {
    const at = Number(readFileSync(stopMarkOf(socketPath), 'utf8'))
    return Number.isFinite(at) && at >= sinceMs && at <= Date.now() + STOP_MARK_AHEAD_MS
  } catch {
    return false
  }
}

/**
 * `scrum runtime-stop`: leaves the mark first and then asks over the socket, so that a stop reaches every server there is: one that listens answers it, and one
 * that is still loading (it has no socket yet: the successor of an update, or a server a call started) finds the mark when it listens, and ends. The mark is
 * written before the socket is tried so that no moment is left in which a server listens without having seen it and the socket was refused. Resolves with
 * whether a server was reached.
 *
 * Where the server would not have started (a path too long for a socket, a directory that others can write or that is not the user's: `socketPathProblem` and
 * `socketDirectoryProblem`) there is no server of ours to reach, and nothing is written there or connected to: the mark would be the one thing such a directory
 * could make this command write. The mark is put in place with `replaceFile`, which replaces a link at its path and does not write through it.
 */
export function requestStop(socketPath: string, nowMs: () => number = Date.now): Promise<boolean> {
  if (socketPathProblem(socketPath) !== null || socketDirectoryProblem(dirname(socketPath)) !== null) return Promise.resolve(false)
  try {
    replaceFile(stopMarkOf(socketPath), `${nowMs()}\n`)
  } catch {
    // A directory that cannot be written has no server that could have been started in it either; a server that listens still gets the request over the socket.
  }
  return new Promise((resolve) => {
    const client = connect(socketPath)
    client.once('error', () => resolve(false))
    client.once('connect', () => client.end('!shutdown\n'))
    client.once('close', () => resolve(true))
    client.on('data', () => undefined)
  })
}

const errorLine = (status: number, message: string): string => `${JSON.stringify({ error: { status, message } })}\n`

/** The lock that keeps one server for a socket: the process id of the server, in a file next to the socket. */
export const lockPathOf = (socketPath: string): string => `${socketPath}.lock`

/** Whether a server already answers on the socket. */
function isServed(socketPath: string): Promise<boolean> {
  return new Promise((resolve) => {
    const probe = connect(socketPath)
    probe.once('connect', () => (probe.destroy(), resolve(true)))
    probe.once('error', () => resolve(false))
  })
}

/** The longest path a Unix socket can have, in bytes (the system's `sun_path` less its end mark): 104 on macOS, 108 on Linux. */
export const longestSocketPath = (): number => (process.platform === 'darwin' ? 103 : 107)

/** Why the socket cannot be at this path, or null: a Unix socket's path is short, and a longer one cannot be bound (a long home directory, or a path someone set). */
export function socketPathProblem(socketPath: string): string | null {
  const length = Buffer.byteLength(socketPath, 'utf8')
  return length > longestSocketPath() ? `the path ${socketPath} is ${length} bytes, more than a Unix socket path can be on this system (${longestSocketPath()})` : null
}

/**
 * Why a directory is not one to keep the socket, the lock and the marks of a runtime server in, or null when it is: it is a directory (not a link to one), it
 * belongs to the user that runs the server, and no one else can write in it. Only the directory itself is judged: the ones above it may be writable by the user's own group.
 */
export function socketDirectoryProblem(directory: string): string | null {
  let stat
  try {
    stat = lstatSync(directory)
  } catch {
    return `${directory} does not exist`
  }
  if (!stat.isDirectory()) return `${directory} is not a directory`
  const uid = process.getuid?.()
  if (uid !== undefined && stat.uid !== uid) return `${directory} belongs to another account`
  if ((stat.mode & 0o022) !== 0) return `${directory} can be written by its group or by others`
  return null
}

/** The newest modification time among the source files of a directory tree, as a string. */
export function newestMtime(root: string): string {
  let newest = 0
  try {
    for (const name of readdirSync(root, { recursive: true, encoding: 'utf8' })) {
      if (!name.endsWith('.ts')) continue
      newest = Math.max(newest, statSync(join(root, name)).mtimeMs)
    }
  } catch {
    // A file that goes away while it is looked at changes the answer on the next look.
  }
  return String(newest)
}

/** Splits a request into its state directory and the JSON, once the JSON is complete (or the client has said all it will). */
function parse(received: string, isEnded: boolean): { readonly stateDir: string; readonly input: string } | 'shutdown' | null {
  const newline = received.indexOf('\n')
  if (newline === -1) return isEnded ? { stateDir: received, input: '' } : null
  const stateDir = received.slice(0, newline)
  if (stateDir === '!shutdown') return 'shutdown'
  const input = received.slice(newline + 1)
  if (isEnded) return { stateDir, input }
  try {
    JSON.parse(input)
    return { stateDir, input }
  } catch {
    return null
  }
}

/** Runs until it has been idle, has run its time, the source changed, or it was asked to stop. Resolves with the reason. Resolves at once, with `already`, when a server answers. */
export async function serveRuntime(options: RuntimeServerOptions): Promise<'idle' | 'age' | 'source' | 'stopped' | 'already' | 'unsafe'> {
  const { socketPath, sourceStamp } = options
  // A path that is too long for a socket is refused before anything is made for it.
  if (socketPathProblem(socketPath) !== null) return 'unsafe'
  // The directory is made when it is not there (0700: whatever the umask is, no more than that), and then judged like any other.
  try {
    mkdirSync(dirname(socketPath), { recursive: true, mode: 0o700 })
  } catch {
    // The check below says what is wrong.
  }
  // Before anything is created: a socket in a directory that other accounts can write could be taken over or planted by them, and a lock or mark next to it linked away.
  if (socketDirectoryProblem(dirname(socketPath)) !== null) return 'unsafe'
  // One server at most: the lock is what says so. A socket that refuses a connection is not proof that no server holds it (a busy server's queue is full,
  // and a machine under load fills it), so a socket is never taken from a server by looking at the socket alone.
  const lock = lockPathOf(socketPath)
  if (!tryLock(lock)) return 'already'
  if (existsSync(socketPath)) {
    // A server of a version that had no lock may still hold it.
    if (await isServed(socketPath)) {
      releaseLock(lock)
      return 'already'
    }
    try {
      unlinkSync(socketPath)
    } catch {
      // The listen below says what is wrong.
    }
  }
  const startStamp = sourceStamp()
  let lastStampAt = 0
  let isChanged = false
  const hasChanged = (): boolean => {
    if (!isChanged && Date.now() - lastStampAt >= STAMP_EVERY_MS) {
      lastStampAt = Date.now()
      isChanged = sourceStamp() !== startStamp
    }
    return isChanged
  }
  return new Promise((resolve, reject) => {
    let idleTimer: NodeJS.Timeout | undefined
    let pollTimer: NodeJS.Timeout | undefined
    let isEnding = false
    const finish = (reason: 'idle' | 'age' | 'source' | 'stopped'): void => {
      if (isEnding) return
      isEnding = true
      clearTimeout(idleTimer)
      clearInterval(pollTimer)
      server.close()
      try {
        unlinkSync(socketPath)
      } catch {
        // Already gone.
      }
      releaseLock(lock)
      resolve(reason)
    }
    const arm = (): void => {
      clearTimeout(idleTimer)
      idleTimer = setTimeout(() => finish('idle'), options.idleMs ?? DEFAULT_IDLE_MS)
      idleTimer.unref()
    }
    const respond = (client: Socket, received: string, isEnded: boolean): boolean => {
      const request = parse(received, isEnded)
      if (request === null) return false
      if (request === 'shutdown') {
        client.end('ok\n', () => finish('stopped'))
        return true
      }
      if (hasChanged()) {
        // No answer: the caller answers by itself, and the next call starts a server with the new source.
        client.end(() => finish('source'))
        return true
      }
      let line: string
      if (!isAbsolute(request.stateDir) || !existsSync(join(request.stateDir, 'config.json'))) line = errorLine(503, 'scrum-harness is not configured')
      else {
        try {
          line = options.answer(request.stateDir, request.input)
        } catch (error) {
          line = errorLine(503, `the runtime cannot act now: ${(error instanceof Error ? error.message : String(error)).slice(0, 200)}`)
        }
      }
      client.end(line)
      arm()
      return true
    }
    const server = createServer((client) => {
      let received = ''
      let isDone = false
      client.setEncoding('utf8')
      client.setTimeout(CLIENT_MS, () => client.destroy())
      client.on('error', () => client.destroy())
      client.on('data', (chunk: string) => {
        if (isDone) return
        received += chunk
        isDone = respond(client, received, false)
      })
      client.on('end', () => {
        if (!isDone) {
          isDone = true
          respond(client, received, true)
        }
      })
    })
    // The socket is made with the umask that leaves it to its owner, so that no moment passes in which another account could connect to it (a chmod after
    // listen would leave one). The umask of the process is put back as soon as the socket exists, or when it could not be made.
    const previousMask = process.umask(0o177)
    server.once('error', (error) => {
      process.umask(previousMask)
      releaseLock(lock)
      reject(error)
    })
    server.listen(socketPath, () => {
      process.umask(previousMask)
      try {
        chmodSync(socketPath, 0o600)
      } catch {
        // The directory's own permissions still apply.
      }
      // A stop that came while this process was loading found no socket: it left its mark, and this server ends now, without ever answering.
      if (isStopAsked(socketPath, options.startedAtMs ?? Date.now() - process.uptime() * 1000)) {
        finish('stopped')
        return
      }
      arm()
      pollTimer = setInterval(() => {
        if (hasChanged()) finish('source')
      }, options.sourcePollMs ?? DEFAULT_SOURCE_POLL_MS)
      pollTimer.unref()
      const age = setTimeout(() => finish('age'), options.maxAgeMs ?? DEFAULT_MAX_AGE_MS)
      age.unref()
      options.onListening?.()
    })
  })
}

/**
 * Starts the server of the new source in a process of its own, for the server that ended because its source changed: the new one loads and compiles the
 * harness now, at the update, and not in the first calls that come after it (on a loaded machine that took longer than the node waits). It is started after the old
 * one has let go of the socket and the lock. The start is marked as `bin/scrum` marks its own, so that a call does not start a second one. Returns whether the
 * process was started (it has a pid); a server that could not be started leaves the calls to answer by themselves and start one, as when there was none.
 */
export function startSuccessor(socketPath: string, cli: string, spawnProcess: typeof spawn = spawn, nowSeconds: () => number = () => Math.floor(Date.now() / 1000)): boolean {
  try {
    const child = spawnProcess(process.execPath, ['--no-warnings', cli, 'runtime-serve'], { detached: true, stdio: 'ignore', env: process.env })
    child.on('error', () => undefined)
    // Node does not throw when it cannot start the process (no such program, no process or file descriptor left): it returns a child with no pid, and the
    // error comes later. That is a start that did not happen, and it is not marked, or every call would wait for a server that never comes.
    if (child.pid === undefined) return false
    child.unref()
    replaceFile(`${socketPath}.started`, `${nowSeconds()}\n`)
    return true
  } catch {
    return false
  }
}

/** Serves until the server ends, and when it ended because its source changed starts the server of the new source. Whether that start succeeded changes nothing for this one: it has ended. */
export async function serveThenSucceed(options: RuntimeServerOptions, cli: string, start: (socketPath: string, cli: string) => boolean = startSuccessor): ReturnType<typeof serveRuntime> {
  const reason = await serveRuntime(options)
  if (reason === 'source') start(options.socketPath, cli)
  return reason
}
