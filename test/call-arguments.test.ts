import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { argumentsOfEach } from '../src/hooks/call-arguments.ts'

describe('the arguments of each call', () => {
  it('are given with the place where the call ends', () => {
    assert.deepEqual(argumentsOfEach('f(a, "b,c") g([d, e])', [2, 14]), [{ args: ['a', '"b,c"'], end: 11 }, { args: ['[d, e]'], end: 21 }])
    assert.deepEqual(argumentsOfEach('f(a)', []), [])
  })
  it('are not given where the calls stand in one another more often than there is time to read', () => {
    const places = (count: number): readonly number[] => Array.from({ length: count }, (_, at) => at * 2 + 2)
    assert.equal(argumentsOfEach('f('.repeat(3_000), places(3_000)), null)
    assert.equal(argumentsOfEach('f('.repeat(300), places(300))?.length, 300)
  })
})
