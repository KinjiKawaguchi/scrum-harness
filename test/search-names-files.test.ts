import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { asFind } from '../src/hooks/search-operands.ts'

const GREP_NAMES = ['grep', 'egrep', 'fgrep', 'rgrep', 'zgrep', 'zegrep', 'zfgrep', 'bzgrep', 'xzgrep', 'zstdgrep']
/** Each way of writing an option that names files in some search, with the words that give it the files that end in `.ts`. */
const WRITTEN: Readonly<Record<string, readonly string[]>> = {
  '--include': ['--include=*.ts'], '-g': ['-g', '*.ts'], '--glob': ['--glob=*.ts'], '--iglob': ['--iglob=*.ts'], '-e': ['-e', 'ts'], '--extension': ['--extension=ts'],
}
/** The options of those that name the files each program takes in. */
const NAMES_FILES: Readonly<Record<string, readonly string[]>> = { grep: ['--include'], rg: ['-g', '--glob', '--iglob'], ag: [], fd: ['-e', '--extension'] }

describe('the options that name the files a search takes in', () => {
  it('are those of its program, under each of its names, and no option of another one', () => {
    for (const name of [...GREP_NAMES, 'rg', 'ag', 'fd']) {
      const program = GREP_NAMES.includes(name) ? 'grep' : name
      for (const [option, words] of Object.entries(WRITTEN)) {
        const rest = [...(program === 'grep' ? ['-r'] : []), ...words, 'x', 'src']
        const only = NAMES_FILES[program]?.includes(option) === true ? ['(', '-iname', '*.ts', ')'] : []
        assert.deepEqual(asFind(name, rest)?.tests, only, `${name} ${option}`)
      }
    }
  })
})
