import { after, before, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { startJudging, stopJudging } from '../src/hooks/judging-time.ts'
import { selfGuardReason } from '../src/hooks/self-guard.ts'
import { paths } from '../src/store.ts'

const root = mkdtempSync(join(tmpdir(), 'ot-'))
const work = join(root, 'work')
mkdirSync(join(work, 'd0'), { recursive: true })
const p = paths(join(root, 'st'))
const scope = { isStoreGuarded: true, isRuntimeGuarded: true, keys: null, refusesUnknownTargets: true, project: { root: work, files: [join(work, '.claude')] } }

const many = (count: number, make: (at: number) => string): string => Array.from({ length: count }, (_, at) => make(at)).join(' ')
const judge = (command: string): string | null => selfGuardReason({ tool_name: 'Bash', tool_input: { command }, cwd: work }, p, scope)

/** The shortest of a few judgings of a line: what else the machine does only makes one longer. */
const timed = (command: string): number =>
  Math.min(...[0, 1, 2].map(() => {
    const started = performance.now()
    judge(command)
    return performance.now() - started
  }))

/** How many times as many options the longer line has, and how many times as long it may take: about as many for a time that grows with the number, and that number squared for one that grows with its square. */
const [FEW, MORE, MOST_GROWTH] = [1000, 4000, 9]
/** A time below this says more of the clock than of the guard. */
const LEAST_TIME = 30

describe('the time to judge a command grows with the number of its options, not with its square', () => {
  // No deadline: a line that ran out of it would end early, and seem to grow slowly.
  before(() => startJudging(1e9))
  after(() => stopJudging())

  const kinds: readonly (readonly [string, (count: number) => string])[] = [
    ['options of many names', (count) => `mytool ${many(count, (at) => `--opt${at}=value${at}`)}`],
    ['folders from the root', (count) => `mytool ${many(count, (at) => `--dir${at}=/nowhere/d${at}`)}`],
    ['folders from one another', (count) => `git ${many(count, (at) => `-C sub${at}`)} status`],
    ['a folder that is there, again and again', (count) => `make ${many(count, () => '-C d0')}`],
    ['settings that are read as folders', (count) => `cmake ${many(count, (at) => `-DKEY${at}=value${at}`)} .`],
    ['folders that one program after another starts in', (count) => `env ${many(count, (at) => `--chdir=sub${at}`)} ls`],
    ['work trees', (count) => `git ${many(count, (at) => `--work-tree=sub${at}`)} status`],
  ]
  const grows = (line: (count: number) => string): void => {
    const [few, more] = [timed(line(FEW)), timed(line(MORE))]
    assert.ok(more < MOST_GROWTH * Math.max(few, LEAST_TIME), `${FEW} options: ${Math.round(few)} ms, ${MORE}: ${Math.round(more)} ms`)
  }
  for (const [kind, line] of kinds) it(kind, () => grows(line))

  // A value that stands for more than it says keeps its folder apart from every other: such a line is given up, and no more folders are made than it takes to tell.
  const values: readonly (readonly [string, (count: number) => string])[] = [
    ['values with a star, one from another', (count) => `git ${many(count, (at) => `-C sub${at}*`)} status`],
    ['values with braces', (count) => `make ${many(count, (at) => `-C {a,b}${at}`)}`],
    ['settings with brackets', (count) => `cmake ${many(count, (at) => `-DKEY${at}="(v${at})"`)} .`],
    ['a value with a star, then plain ones', (count) => `git -C p* ${many(count, (at) => `-C sub${at}`)} status`],
    ['plain values, then one with a star', (count) => `git ${many(count, (at) => `-C sub${at}`)} -C p* status`],
    ['the same value with a star again and again', (count) => `make ${many(count, () => '-C d*')}`],
  ]
  for (const [kind, line] of values) it(kind, () => grows(line))

  // Whatever the other words are, a line with many options is judged as one with few is: it is not given up as too long, which would take no time to speak of.
  const ANSWERED = 400
  for (const word of ['*.c', 'a.{c,h}', 'file?', '[ab]', '"(all)"', 'HEAD^', '%2e', 'x#1']) {
    for (const [kind, line] of kinds.slice(2)) {
      it(`${kind}, beside the word ${word}`, () => {
        const beside = (count: number): string => `${line(count)} ${word}`
        assert.equal(judge(beside(ANSWERED)), judge(beside(3)))
        grows(beside)
      })
    }
  }
})
