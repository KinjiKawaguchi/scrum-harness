import { beforeEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { saveSnapshot } from '../src/board/snapshot.ts'
import { ackCommand } from '../src/cli-commands.ts'
import { standbyCommand } from '../src/members/standby.ts'
import { paths, readJson, writeJson, type Paths } from '../src/store.ts'
import type { Ack } from '../src/findings/acks.ts'
import { config, issue, NOW, snapshot } from './helpers.ts'

const ANSWER = "Waiting for the owner's answer"

describe('a T-IDLE acknowledgement while work waits for the member', () => {
  let p: Paths
  const ack = (member: string, reason = ANSWER) => ackCommand(p, ['T-IDLE', member], { for: '1h', reason }, config, NOW)
  const acked = (): readonly Ack[] => readJson<readonly Ack[]>(p.acks, [])
  beforeEach(() => {
    p = paths(mkdtempSync(join(tmpdir(), 'scrum-idle-ack-work-')))
  })

  it('is refused when ready work waits for the member, names the work, and says how to keep the member idle on purpose; nothing is recorded', () => {
    saveSnapshot(p, snapshot([issue(1, { status: 'Next' }), issue(2, { status: 'Next', assignee: 'SWE1' })]))
    for (const reason of [ANSWER, 'slot 15:30', 'Waiting on CI app#12']) {
      const text = ack('SWE1', reason)
      assert.match(text, /^SWE1 could take ready work: app#2, app#1\./, reason)
      assert.match(text, /assign one with SendMessage, or if the member is kept idle on purpose, say so with .* member standby SWE1 --reason/, reason)
    }
    assert.deepEqual(acked(), [])
  })

  it('is recorded when no ready work waits: work of another member, a blocked item, an epic with sub-issues, or nothing', () => {
    saveSnapshot(p, snapshot([issue(3, { status: 'Next', assignee: 'SWE2' }), issue(4, { status: 'Next', reason: 'Needs decision' }), issue(5, { status: 'In Progress', assignee: 'SWE1' }), issue(6, { status: 'Next', subIssues: 2 })]))
    assert.match(ack('SWE1'), /^Acknowledged: T-IDLE SWE1/)
    assert.equal(acked().length, 1)
  })

  it('is recorded for a member on standby, which is how the lead says the work waits on purpose', () => {
    saveSnapshot(p, snapshot([issue(1, { status: 'Next' })]))
    assert.match(ack('SWE1'), /could take ready work/)
    assert.match(standbyCommand(p.memberStandby, config, { name: 'SWE1', off: false, reason: 'the order of reviews', until: undefined, caller: '' }, NOW), /on standby/)
    assert.match(ack('SWE1'), /^Acknowledged: T-IDLE SWE1/)
  })

  it('is recorded when the board copy has not been read, and for a name that is not a member of the team', () => {
    assert.match(ack('SWE1'), /^Acknowledged: T-IDLE SWE1/)
    saveSnapshot(p, snapshot([issue(1, { status: 'Next' })]))
    assert.match(ack('Stranger'), /^Acknowledged: T-IDLE Stranger/)
  })

  it('is not asked of the other rules: an acknowledgement of another rule is recorded whatever waits', () => {
    saveSnapshot(p, snapshot([issue(1, { status: 'Next' })]))
    assert.match(ackCommand(p, ['T-WAITING', 'SWE1'], { for: '1h', reason: 'the person is told' }, config, NOW), /^Acknowledged: T-WAITING SWE1/)
  })

  describe('of a reader, while a pull request waits for a PASS', () => {
    const gated = { ...config, readerGate: { repos: ['example-org/app'], readers: ['Rita', 'Sam'], check: 'pr-result', minutes: 30, everyMinutes: 10 } } as unknown as typeof config
    const askGated = (member: string, rule = 'T-IDLE', reason = ANSWER) => ackCommand(p, [rule, member], { for: '1h', reason }, gated, NOW)
    const waiting = (...numbers: readonly number[]) =>
      writeJson(p.readerGate, { at: NOW.toISOString(), repos: { 'example-org/app': Object.fromEntries(numbers.map((number, index) => [String(number), { head: 'a'.repeat(40), since: new Date(NOW.getTime() - (60 - index) * 60_000).toISOString(), title: `change ${number}`, url: '' }])) } })

    it('is refused for a reader, with the pull requests named, oldest first, and nothing is recorded', () => {
      saveSnapshot(p, snapshot([]))
      waiting(7, 9)
      const text = askGated('Rita')
      assert.match(text, /^pull requests wait for the PASS of a reader, and Rita is one: example-org\/app#7 \(change 7\), example-org\/app#9 \(change 9\)\. A T-IDLE acknowledgement is not for a member while work waits/)
      assert.deepEqual(acked(), [])
      assert.match(askGated('sam'), /^pull requests wait/, 'the name is read in any case')
    })

    it('names the first five pull requests and no more', () => {
      saveSnapshot(p, snapshot([]))
      waiting(1, 2, 3, 4, 5, 6)
      const text = askGated('Rita')
      assert.match(text, /app#5 \(change 5\)\. A T-IDLE/)
      assert.doesNotMatch(text, /app#6/)
    })

    it('names the ready work too, for a reader that is a member of the team', () => {
      saveSnapshot(p, snapshot([issue(1, { status: 'Next' })]))
      waiting(7)
      assert.match(askGated('SWE1'), /^SWE1 could take ready work: app#1/)
      const both = { ...gated, readerGate: { ...gated.readerGate, readers: ['SWE1'] } } as unknown as typeof config
      assert.match(ackCommand(p, ['T-IDLE', 'SWE1'], { for: '1h', reason: ANSWER }, both, NOW), /^SWE1 could take ready work: app#1; pull requests wait for the PASS of a reader, and SWE1 is one: example-org\/app#7/)
    })

    it('is recorded when nothing waits for a PASS or no read was made, for a name that is no reader, with no gate configured, and for a reader on standby', () => {
      saveSnapshot(p, snapshot([]))
      assert.match(askGated('Rita'), /^Acknowledged: T-IDLE Rita/)
      writeJson(p.readerGate, { at: NOW.toISOString(), repos: { 'example-org/app': {} } })
      assert.match(askGated('Rita'), /^Acknowledged: T-IDLE Rita/)
      waiting(7)
      assert.match(askGated('Stranger'), /^Acknowledged: T-IDLE Stranger/)
      assert.match(ackCommand(p, ['T-IDLE', 'Rita'], { for: '1h', reason: ANSWER }, { ...gated, readerGate: undefined } as unknown as typeof config, NOW), /^Acknowledged: T-IDLE Rita/)
      const both = { ...gated, readerGate: { ...gated.readerGate, readers: ['SWE1'] } } as unknown as typeof config
      assert.match(ackCommand(p, ['T-IDLE', 'SWE1'], { for: '1h', reason: ANSWER }, both, NOW), /pull requests wait/)
      assert.match(standbyCommand(p.memberStandby, both, { name: 'SWE1', off: false, reason: 'reading elsewhere', until: undefined, caller: '' }, NOW), /standby/)
      assert.match(ackCommand(p, ['T-IDLE', 'SWE1'], { for: '1h', reason: ANSWER }, both, NOW), /^Acknowledged: T-IDLE SWE1/)
    })
  })
})
