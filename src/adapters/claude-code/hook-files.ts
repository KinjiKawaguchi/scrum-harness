import { createHash } from 'node:crypto'
import { accessSync, constants, readFileSync, realpathSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { standingHooks } from '../../hooks-standing.ts'
import type { HookFile } from '../../ports/index.ts'

const OWN_BIN = fileURLToPath(new URL('../../../bin/scrum', import.meta.url))

/** What a settings file holds, or null when it is missing or is not valid. */
export function readSettings(path: string): unknown {
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as unknown
  } catch {
    return null
  }
}

const realOf = (path: string): string => {
  try {
    return realpathSync(path)
  } catch {
    return path
  }
}

function canRun(path: string): boolean {
  try {
    accessSync(path, constants.X_OK)
    return true
  } catch {
    return false
  }
}

const printOf = (text: string): string => createHash('sha256').update(text).digest('hex').slice(0, 16)

/**
 * What each settings file says of the harness's hooks, with the live sessions under its directory (`sessionsOf(i)`: null when the directory of the i-th file is not
 * known). A file that is missing or not valid is among them, as one that is not read. No value and no command of a file is passed on, only a fingerprint.
 */
export function readHookFiles(paths: readonly string[], sessionsOf: (index: number) => readonly string[] | null, tools: readonly string[], ownBin: string = OWN_BIN): readonly HookFile[] {
  return paths.map((path, index) => {
    const { gaps, bins, others } = standingHooks(readSettings(path), tools)
    return {
      path,
      sessions: sessionsOf(index),
      gaps,
      elsewhere: bins.filter((bin) => realOf(bin) !== realOf(ownBin)).map((bin) => ({ bin, isThere: canRun(bin) })),
      others: others.map(({ label, text }) => ({ label, print: printOf(text) })),
    }
  })
}
