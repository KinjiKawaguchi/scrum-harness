// A line that takes longer than the guard has is refused, whatever it says. The clock is a stand-in, so the machine's speed does not matter.
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { selfGuardReason } from '../src/hooks/self-guard.ts'
import { paths } from '../src/store.ts'

describe('a line that is not judged in time', () => {
  for (const [kind, command] of [['a word', 'rm a'], ['a later command', 'ls; ls']]) {
    it(`is refused at ${kind}, and the next call has its own time`, (t) => {
      let now = 0
      const clock = t.mock.method(performance, 'now', () => (now += 4000))
      const judge = (): string | null => selfGuardReason({ tool_name: 'Bash', tool_input: { command }, cwd: '/w/app' }, paths('/zz/st'))
      assert.match(judge() ?? 'allowed', /in the time a hook has/)
      clock.mock.restore()
      assert.equal(judge(), null)
    })
  }
})
