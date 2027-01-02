/** The process behind `bin/scrum-service`: it reads the machine, prepares the command, and runs it in the environment of the fixed configuration alone. */
import { execFileSync } from 'node:child_process'
import { lstatSync, readdirSync, readFileSync, readlinkSync, type Stats } from 'node:fs'
import { join } from 'node:path'
import { prepare, replaceEnvironment, type ServiceDeps } from './entry.ts'
import { environmentOf } from './fixed-config.ts'
import type { Entry, FileFacts } from './ownership.ts'

/** Written out here, so that no caller can name another file. */
const CONFIG_PATH = '/etc/scrum-harness/fixed.json'

const kindOf = (stats: Stats): Entry['kind'] => {
  if (stats.isSymbolicLink()) return 'link'
  if (stats.isDirectory()) return 'folder'
  return stats.isFile() ? 'file' : 'other'
}

const facts: FileFacts = {
  entry: (path) => {
    const stats = lstatSync(path, { throwIfNoEntry: false })
    return stats === undefined ? null : { uid: stats.uid, mode: stats.mode, kind: kindOf(stats) }
  },
  linkTarget: (path) => readlinkSync(path),
  names: (folder) => readdirSync(folder),
}

function accountUid(name: string): number | null {
  try {
    return Number(execFileSync('/usr/bin/id', ['-u', name], { encoding: 'utf8', env: {}, stdio: ['ignore', 'pipe', 'ignore'] }).trim())
  } catch {
    return null
  }
}

function readText(path: string): string | null {
  try {
    return readFileSync(path, 'utf8')
  } catch {
    return null
  }
}

function main(argv: readonly string[]): number {
  const deps: ServiceDeps = {
    configPath: CONFIG_PATH,
    programDir: join(import.meta.dirname, '..', '..'),
    readText,
    facts,
    accountUid,
    uid: process.getuid?.() ?? -1,
    callerUid: process.env.SUDO_UID,
  }
  const [name = '', ...args] = argv
  const prepared = prepare(name, deps)
  if ('refusal' in prepared) {
    process.stderr.write(`scrum-service: refused: ${prepared.refusal}\n`)
    return 1
  }
  replaceEnvironment(process.env, environmentOf(prepared.config))
  const done = prepared.command(prepared.config, args)
  for (const line of done.lines) (done.status === 0 ? process.stdout : process.stderr).write(`${line}\n`)
  return done.status
}

process.exitCode = main(process.argv.slice(2))
