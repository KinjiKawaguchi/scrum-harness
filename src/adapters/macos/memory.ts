import type { Run } from '../run.ts'

const MIB = 1024 * 1024

/**
 * The memory a new program can have on macOS, from `vm_stat`: free, inactive, speculative and purgeable pages (the system gives all of these back when it needs
 * them). null when the output is not in the shape it knows.
 */
export function macosFreeMemoryMB(run: Run): number | null {
  const result = run('vm_stat', [])
  if (result.status !== 0) return null
  const size = /page size of (\d+) bytes/.exec(result.stdout)?.[1]
  if (size === undefined) return null
  const pagesOf = (label: string): number => Number(new RegExp(`^${label}:\\s+(\\d+)\\.`, 'm').exec(result.stdout)?.[1] ?? Number.NaN)
  const pages = ['Pages free', 'Pages inactive', 'Pages speculative', 'Pages purgeable'].map(pagesOf)
  return pages.some(Number.isNaN) ? null : Math.floor((pages.reduce((sum, count) => sum + count, 0) * Number(size)) / MIB)
}
