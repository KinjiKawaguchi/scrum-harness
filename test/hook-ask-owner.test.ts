import { beforeEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { saveSnapshot } from '../src/board/snapshot.ts'
import { bashActionReader } from '../src/adapters/github/action-reader.ts'
import { askingSentence, chatAskReason } from '../src/hooks/ask-owner.ts'
import { handleHook, type HookDeps } from '../src/hooks/handlers.ts'
import { paths, type Paths } from '../src/store.ts'
import { fakePorts } from './fake-ports.ts'
import { config, NOW, snapshot } from './helpers.ts'

/** Messages a lead wrote to the owner in chat that ask the owner to decide, approve or answer: each must be stopped. */
const ASKING: readonly (readonly [string, string])[] = [
  ['a choice between two ways', '方針AとBのどちらにしますか？ご判断をお願いします。'],
  ['a go-ahead for a merge', 'テストは通りました。#142 のマージを進めてよろしいですか。'],
  ['waiting for the owner', '作業は止めています。ownerの回答をお待ちしています。'],
  ['a signal to resume', '再開の合図をください。それまで待機します。'],
  ['a decision to be made', 'この件は決めてください。選択肢は2つです。'],
  ['a question about an approval', 'リリースを承認してもらえますか？'],
  ['waiting for a decision, as a heading', '## 判断待ち\n- 予算の上限をどうするか'],
  ['may I continue', '続けてよいですか？'],
  ['which do you prefer', 'どちらがよいでしょうか。'],
  ['please decide, in English', 'Both options work. Please decide between A and B.'],
  ['waiting for your approval', 'The PR is ready. Waiting for your approval.'],
  ['tell me if', 'Tell me if I should continue with the migration.'],
  ['ok to merge', 'CI is green. OK to merge #42?'],
  ['should I', 'Should I start the second epic now?'],
  ['your call', 'It is your call whether we ship on Friday.'],
]

/** Messages that report, tell, or name a request that is filed already: none may be stopped. */
const PASSING: readonly (readonly [string, string])[] = [
  ['a merge report', '#142 をマージしました。CI は通っています。次は #143 に進みます。'],
  ['a failure and what is done about it', 'テストが失敗しました。原因は設定の読み込みです。直して再実行します。'],
  ['a request that was filed, with its id', '依頼 r-20261201-093000-ab12 を出しました。回答待ちです。'],
  ['a request through ask_owner', 'ask_owner で予算の上限について承認をお願いしました。'],
  ['the inbox', '判断が必要な件は、受信箱に入れてあります。お待ちしています。'],
  ['a decision that was made', '#118 は 11-27 に決定済みなので、そのまま進めます。'],
  ['a quoted line', '> ご判断をお願いします\n上の依頼は閉じました。'],
  ['a command in code', '`scrum request add` で出します。\n```\nご判断をお願いします\n```\nと書いて出しました。'],
  ['a report in English', 'Merged #12. Waiting for CI on #13, then I will merge it.'],
  ['a notice', 'The weekly budget is at 85%. I will pause the second epic until the reset.'],
  ['a check that was done', 'ご指摘の点を確認しました。修正は #150 に入っています。'],
  ['an empty message', ''],
]

describe('a lead message that asks the owner to decide, in chat', () => {
  for (const [name, message] of ASKING) {
    it(`is found: ${name}`, () => {
      assert.notEqual(askingSentence(message), null, message)
    })
  }
})

describe('a lead message that reports, or names a request filed already', () => {
  for (const [name, message] of PASSING) {
    it(`is let through: ${name}`, () => {
      assert.equal(askingSentence(message), null, message)
    })
  }
})

describe('what the lead is told', () => {
  it('quotes the sentence, says to check whether it was decided, and to file it with ask_owner or scrum request add, telling in chat only that it was filed', () => {
    const reason = chatAskReason('Please decide between A and B.')
    assert.match(reason, /"Please decide between A and B\."/)
    assert.match(reason, /check whether it was decided already/)
    assert.match(reason, /operational call, decide it yourself/)
    assert.match(reason, /ask_owner.*scrum request add/)
    assert.match(reason, /in chat only that you filed it/)
  })

  it('cuts a long sentence', () => {
    assert.ok((askingSentence(`Please decide ${'between the very long options '.repeat(20)}now.`) ?? '').length <= 160)
  })
})

describe('the lead\'s Stop', () => {
  let p: Paths
  const deps = (name: string | null, overrides: Partial<HookDeps> = {}): HookDeps => ({
    p,
    config: { ...config, isStopBlockEnabled: true },
    now: NOW,
    identity: name === null ? null : { sessionId: `sid-${name}`, name, pid: null },
    ports: { actions: bashActionReader(config), code: fakePorts().code, sessions: fakePorts().sessions },
    spawnRefresh: () => undefined,
    spawnMoveRefused: () => undefined,
    spawnCheckpoint: () => undefined,
    ...overrides,
  })
  const stop = (message: string, name: string | null = 'TechLead', input: Record<string, unknown> = {}, overrides: Partial<HookDeps> = {}) =>
    handleHook('Stop', { last_assistant_message: message, ...input }, deps(name, overrides)).stdout as { decision?: string; reason?: string } | undefined

  beforeEach(() => {
    p = paths(mkdtempSync(join(tmpdir(), 'scrum-ask-owner-')))
    saveSnapshot(p, snapshot([]))
  })

  it('stops a message that asks the owner to decide, once, with the instruction', () => {
    const output = stop('Please decide between A and B.')
    assert.equal(output?.decision, 'block')
    assert.match(output?.reason ?? '', /ask_owner/)
    assert.match(output?.reason ?? '', /Please decide between A and B\./)
  })

  it('does not stop the turn that goes on from that stop, so the lead is stopped once', () => {
    assert.equal(stop('Please decide between A and B.', 'TechLead', { stop_hook_active: true }), undefined)
  })

  it('does not stop a message that reports', () => {
    assert.equal(stop('Merged #12. CI is green.'), undefined)
  })

  it('does not stop a member, or a session outside the team', () => {
    assert.equal(stop('Please decide between A and B.', 'SWE1'), undefined)
    assert.equal(stop('Please decide between A and B.', null), undefined)
  })

  it('is off with the rest of the Stop blocking', () => {
    assert.equal(stop('Please decide between A and B.', 'TechLead', {}, { config: { ...config, isStopBlockEnabled: false } }), undefined)
  })

  it('reads the lead\'s last reply from its transcript when the hook was not given the message', () => {
    const lastReply = () => 'Waiting for your approval.'
    const output = stop('', 'TechLead', { last_assistant_message: undefined }, { ports: { ...deps('TechLead').ports, transcripts: { lastReply } as never } })
    assert.equal(output?.decision, 'block')
  })
})
