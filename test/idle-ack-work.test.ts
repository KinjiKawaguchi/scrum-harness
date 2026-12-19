import { beforeEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { saveSnapshot } from '../src/board/snapshot.ts'
import { ackCommand } from '../src/cli-commands.ts'
import { standbyCommand } from '../src/members/standby.ts'
import { paths, readJson, type Paths } from '../src/store.ts'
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
})
