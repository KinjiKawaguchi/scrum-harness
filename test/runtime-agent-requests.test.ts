import { beforeEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runRuntime, type RuntimeDeps } from '../src/agency-runtime/handle.ts'
import { parseRuntimeRequest } from '../src/agency-runtime/request.ts'
import { storedRequestOf } from '../src/agency-runtime/requests.ts'
import { requestCommand } from '../src/requests/command.ts'
import { close } from '../src/requests/model.ts'
import { lintRequests } from '../src/requests/rules.ts'
import { readRequest, readRequests, writeRequest } from '../src/requests/store.ts'
import { paths, type Paths } from '../src/store.ts'
import { fakePorts } from './fake-ports.ts'
import { config, NOW } from './helpers.ts'

const envelope = { runtime: 'agency-runtime/1', org: 'acme', team: 'app' }
const ask = (extra: object = {}) => ({ ...envelope, op: 'ask', from: 'SWE1', kind: 'question', title: 'Which port?', context: 'The tests need a free port.', options: [], ...extra })
type Answer = { result?: Record<string, unknown>; error?: { status: number; message: string } }

describe('the ask and reply ops', () => {
  let p: Paths
  const deps = (): RuntimeDeps => ({ p, config, now: NOW, ports: fakePorts(), spawnRefresh: () => undefined, spawnUsageIndex: () => undefined })
  const run = (request: object): { exitCode: number; body: Answer } => {
    const output = runRuntime(JSON.stringify(request), deps())
    return { exitCode: output.exitCode, body: JSON.parse(output.stdout) as Answer }
  }
  const filed = (extra: object = {}): string => {
    const { body } = run(ask(extra))
    assert.equal(typeof body.result?.id, 'string', body.error?.message)
    return body.result?.id as string
  }
  const reply = (id: string, extra: object = {}) => run({ ...envelope, op: 'reply', request: id, from: 'SWE1', text: 'Port 4100 works.', ...extra })

  beforeEach(() => {
    p = paths(mkdtempSync(join(tmpdir(), 'scrum-agent-requests-')))
  })

  describe('describe', () => {
    it('lists both, always', () => {
      const ops = (run({ ...envelope, op: 'describe' }).body.result as { ops: string[] }).ops
      assert.deepEqual(ops.filter((op) => op === 'ask' || op === 'reply'), ['ask', 'reply'])
    })
  })

  describe('ask', () => {
    it('files the request the command files, and answers its id', () => {
      const { exitCode, body } = run(ask({ issue: 'app#12', blocks: ['SWE2', 'app#13'], document: '# Plan' }))
      assert.equal(exitCode, 0)
      const id = body.result?.id as string
      assert.match(id, /^r-\d{8}-\d{6}-[a-z0-9]{4}$/)
      const viaCommand = ((): string => {
        requestCommand(p, ['add'], { from: 'SWE1' }, JSON.stringify({ title: 'Which port?', context: 'The tests need a free port.', kind: 'question', issue: 'app#12', blocks: ['SWE2', 'app#13'] }), NOW)
        return readRequests(p).find((one) => one.id !== id)?.id ?? ''
      })()
      const { id: _a, document: _b, ...mine } = readRequest(p, id) ?? { id }
      const { id: _c, ...theirs } = readRequest(p, viaCommand) ?? { id }
      assert.deepEqual(mine, theirs)
      assert.deepEqual([readRequest(p, id)?.from, readRequest(p, id)?.waiting, readRequest(p, id)?.document], ['SWE1', 'owner', '# Plan'])
    })

    it('shows in the team view as a request of that participant, to the owner when it names no addressee', () => {
      const id = filed()
      const view = storedRequestOf(readRequest(p, id)!)
      assert.deepEqual([view.from, view.to, view.title], ['SWE1', undefined, 'Which port?'])
    })

    it('takes a proposal with its options and keeps the recommended one', () => {
      const id = filed({ kind: 'proposal', title: 'Use Redis?', options: [{ key: 'a', text: 'Yes', isRecommended: true, detail: 'one more service' }, { key: 'b', text: 'No' }] })
      assert.deepEqual(readRequest(p, id)?.options, [{ key: 'a', text: 'Yes', isRecommended: true, detail: 'one more service' }, { key: 'b', text: 'No' }])
    })

    it('stores the addressee as the command does: the owner in any form it is given, and another participant of the team', () => {
      for (const to of ['owner', ' Owner ', 'OWNER', 'SWE2']) {
        const viaCommand = ((): string => {
          requestCommand(p, ['add'], { from: 'SWE1' }, JSON.stringify({ title: 'Which port?', context: 'The tests need a free port.', kind: 'question', to }), NOW)
          return readRequests(p).find((one) => one.to === to.trim())?.id ?? ''
        })()
        const { id: _a, ...mine } = readRequest(p, filed({ to }))!
        const { id: _b, ...theirs } = readRequest(p, viaCommand)!
        assert.deepEqual(mine, theirs, to)
        assert.equal(mine.to, to.trim())
      }
    })

    it('stores no addressee when it names none', () => {
      assert.equal('to' in readRequest(p, filed())!, false)
    })

    it('lets the lead file too', () => {
      assert.equal(run(ask({ from: 'TechLead' })).exitCode, 0)
    })

    it('refuses a name that is not a participant of the team (404), and the owner, the board and the unverified mark (403)', () => {
      assert.equal(run(ask({ from: 'stranger' })).body.error?.status, 404)
      for (const from of ['owner', 'Owner', 'board', 'unverified', 'OWNER']) assert.equal(run(ask({ from })).body.error?.status, 403, from)
      assert.deepEqual(readRequests(p), [])
    })

    it('refuses an addressee the team does not have, or that is the board (404)', () => {
      for (const to of ['stranger', 'board', 'unverified']) assert.equal(run(ask({ to })).body.error?.status, 404, to)
      assert.deepEqual(readRequests(p), [])
    })

    it('refuses what the command refuses, with its reason (400), and files nothing', () => {
      const bad: object[] = [
        { title: '' }, { title: 'x'.repeat(201) }, { context: 'x'.repeat(4001) }, { kind: 'poll' }, { kind: 'proposal', options: [{ key: 'a', text: 'Yes' }] }, { issue: 'twelve' },
        { blocks: Array.from({ length: 21 }, (_, i) => `n${i}`) }, { blocks: ['x'.repeat(81)] }, { document: 'x'.repeat(40_001) }, { options: Array.from({ length: 9 }, (_, i) => ({ key: `k${i}`, text: 't' })) },
        { options: [{ key: 'a', text: 'Yes' }, { key: 'a', text: 'No' }] }, { to: 7 },
      ]
      for (const extra of bad) assert.equal(run(ask(extra)).body.error?.status, 400, JSON.stringify(extra).slice(0, 80))
      assert.deepEqual(readRequests(p), [])
    })

    it('refuses a text that holds a control or invisible character, wherever it is, and does not echo it', () => {
      for (const extra of [{ title: 'a\u001b[2Jb' }, { context: 'a‮b' }, { document: 'a​b' }, { blocks: ['a\u0000b'] }, { options: [{ key: 'a', text: 'x⁠y' }] }, { options: [{ key: 'a', text: 'ok', detail: 'x\u007fy' }] }]) {
        const { body } = run(ask(extra))
        assert.equal(body.error?.status, 400, JSON.stringify(extra))
        assert.doesNotMatch(body.error?.message ?? '', /\u001b|‮|​|⁠/)
      }
      assert.deepEqual(readRequests(p), [])
    })

    it('keeps the line feed and the tab', () => {
      assert.equal(readRequest(p, filed({ context: 'line 1\n\tline 2' }))?.context, 'line 1\n\tline 2')
    })

    it('gives each request its own id', () => {
      assert.notEqual(filed(), filed())
    })
  })

  describe('reply', () => {
    it('adds to the thread as the command does, and the turn returns to the owner', () => {
      const id = filed()
      const stored = { ...readRequest(p, id)!, waiting: 'team' as const }
      writeRequest(p, stored)
      const { exitCode, body } = reply(id)
      assert.deepEqual([exitCode, body.result], [0, {}])
      const after = readRequest(p, id)!
      assert.equal(after.waiting, 'owner')
      assert.deepEqual(after.messages.map((one) => [one.from, one.text, one.at]), [['SWE1', 'Port 4100 works.', NOW.toISOString()]])
      const other = requestCommand(p, ['add'], { from: 'SWE1' }, JSON.stringify({ title: 'Other' }), NOW)
      const otherId = other.replace('added: ', '')
      requestCommand(p, ['reply', otherId], { from: 'SWE1', text: 'Port 4100 works.' }, '', NOW)
      assert.deepEqual(readRequest(p, otherId)?.messages, after.messages)
    })

    it('trims the text, and refuses an empty or a long one (400)', () => {
      const id = filed()
      assert.equal(reply(id, { text: '  ok  ' }).exitCode, 0)
      assert.equal(readRequest(p, id)?.messages[0]?.text, 'ok')
      for (const text of ['', '   ', 'x'.repeat(4001)]) assert.equal(reply(id, { text }).body.error?.status, 400)
      assert.equal(reply(id, { text: 'x'.repeat(4000) }).exitCode, 0)
      assert.equal(readRequest(p, id)?.messages.length, 2)
    })

    it('refuses a character that is not allowed (400), and keeps the line feed and the tab', () => {
      const id = filed()
      for (const text of ['a\u001bb', 'a‮b', 'a​b']) assert.equal(reply(id, { text }).body.error?.status, 400)
      assert.equal(reply(id, { text: 'a\n\tb' }).exitCode, 0)
      assert.equal(readRequest(p, id)?.messages.length, 1)
    })

    it('refuses a reply on a request another participant filed (403), the lead too, and writes nothing', () => {
      const id = filed({ from: 'SWE2' })
      for (const from of ['SWE1', 'TechLead']) assert.equal(reply(id, { from }).body.error?.status, 403, from)
      assert.deepEqual(readRequest(p, id)?.messages, [])
    })

    it('refuses the owner, the board and a stranger as the replier, before it looks at the request', () => {
      const id = filed()
      assert.equal(reply(id, { from: 'owner' }).body.error?.status, 403)
      assert.equal(reply(id, { from: 'stranger' }).body.error?.status, 404)
      assert.deepEqual(readRequest(p, id)?.messages, [])
    })

    it('refuses a request that is not there (404), and one that is closed (409)', () => {
      assert.equal(reply('r-20261008-060000-zzzz').body.error?.status, 404)
      const id = filed()
      writeRequest(p, close(readRequest(p, id)!, 'done', NOW))
      assert.equal(reply(id).body.error?.status, 409)
      assert.deepEqual(readRequest(p, id)?.messages, [])
    })

    it('does not put the text into a refusal', () => {
      const id = filed({ from: 'SWE2' })
      assert.doesNotMatch(reply(id, { text: 'secret words' }).body.error?.message ?? '', /secret words/)
    })
  })

  describe('close', () => {
    const closeIt = (id: string, extra: Record<string, unknown> = {}) => run({ ...envelope, op: 'close', request: id, from: 'SWE1', note: 'Used port 4100.', ...extra })
    /** A request of SWE1 that the owner has answered: the turn is the team's. */
    const answered = (extra: object = {}): string => {
      const id = filed(extra)
      writeRequest(p, { ...readRequest(p, id)!, waiting: 'team' as const })
      return id
    }

    it('closes an answered request as the command does, with the note, and answers {}', () => {
      const id = answered()
      const viaCommand = ((): string => {
        const other = answered()
        requestCommand(p, ['close', other], { note: 'Used port 4100.' }, '', NOW)
        return other
      })()
      assert.deepEqual(closeIt(id), { exitCode: 0, body: { result: {} } })
      const { id: _a, createdAt: _c, ...mine } = readRequest(p, id)!
      const { id: _b, createdAt: _d, ...theirs } = readRequest(p, viaCommand)!
      assert.deepEqual(mine, theirs)
      assert.deepEqual([readRequest(p, id)?.closedAt, readRequest(p, id)?.closeNote], [NOW.toISOString(), 'Used port 4100.'])
    })

    it('ends R-ANSWERED, which woke the lead, and leaves the thread as it was', () => {
      const id = answered()
      assert.deepEqual(lintRequests(readRequests(p), config).map((one) => one.rule), ['R-ANSWERED'])
      closeIt(id)
      assert.deepEqual(lintRequests(readRequests(p), config), [])
      assert.deepEqual(readRequest(p, id)?.messages, [])
    })

    it('takes no note, trims one, and keeps no empty note', () => {
      const none = answered()
      assert.equal(closeIt(none, { note: undefined }).exitCode, 0)
      assert.equal('closeNote' in readRequest(p, none)!, false)
      const blank = answered()
      closeIt(blank, { note: '   ' })
      assert.equal('closeNote' in readRequest(p, blank)!, false)
      const padded = answered()
      closeIt(padded, { note: '  Done.  ' })
      assert.equal(readRequest(p, padded)?.closeNote, 'Done.')
    })

    it('keeps the line feed and the tab in a note', () => {
      const id = answered()
      assert.equal(closeIt(id, { note: 'Done:\n\t- port 4100' }).exitCode, 0)
      assert.equal(readRequest(p, id)?.closeNote, 'Done:\n\t- port 4100')
    })

    it('refuses a note over 4,000 characters and one with a character that is not allowed (400), and closes nothing', () => {
      const id = answered()
      for (const note of ['x'.repeat(4001), 'a\u001bb', 'a\u202eb']) assert.equal(closeIt(id, { note }).body.error?.status, 400, note.slice(0, 10))
      assert.equal(readRequest(p, id)?.closedAt, undefined)
      assert.equal(closeIt(id, { note: 'x'.repeat(4000) }).exitCode, 0)
    })

    it('refuses a request that still waits for an answer (409), and one that is closed already (409)', () => {
      const waiting = filed()
      assert.equal(closeIt(waiting).body.error?.status, 409)
      assert.equal(readRequest(p, waiting)?.closedAt, undefined)
      const id = answered()
      closeIt(id)
      assert.equal(closeIt(id).body.error?.status, 409)
      assert.equal(readRequest(p, id)?.closeNote, 'Used port 4100.')
    })

    it('takes a request whose turn the owner gave back only after the next answer', () => {
      const id = answered()
      reply(id)
      assert.equal(closeIt(id).body.error?.status, 409)
      writeRequest(p, { ...readRequest(p, id)!, waiting: 'team' as const })
      assert.equal(closeIt(id).exitCode, 0)
    })

    it('refuses another participant\'s request (403), the lead too, and closes nothing', () => {
      const id = answered({ from: 'SWE2' })
      for (const from of ['SWE1', 'TechLead']) assert.equal(closeIt(id, { from }).body.error?.status, 403, from)
      assert.equal(readRequest(p, id)?.closedAt, undefined)
    })

    it('refuses the owner, the board and a stranger as the closer (403, 404), and a request that is not there (404)', () => {
      const id = answered()
      assert.equal(closeIt(id, { from: 'owner' }).body.error?.status, 403)
      assert.equal(closeIt(id, { from: 'stranger' }).body.error?.status, 404)
      assert.equal(closeIt('r-20261008-060000-zzzz').body.error?.status, 404)
      assert.equal(readRequest(p, id)?.closedAt, undefined)
    })

    it('does not put the note into a refusal', () => {
      const id = filed()
      assert.doesNotMatch(closeIt(id, { note: 'secret words' }).body.error?.message ?? '', /secret words/)
    })

    it('is listed by describe, and parsed with a request id, a name, and a note that is a string when it is given', () => {
      assert.ok((run({ ...envelope, op: 'describe' }).body.result?.ops as string[]).includes('close'))
      const parse = (extra: object) => parseRuntimeRequest(JSON.stringify({ ...envelope, op: 'close', request: 'r-20261008-060000-abcd', from: 'SWE1', ...extra }))
      assert.deepEqual(parse({}), { ...envelope, op: 'close', request: 'r-20261008-060000-abcd', from: 'SWE1' })
      assert.deepEqual(parse({ note: null }), { ...envelope, op: 'close', request: 'r-20261008-060000-abcd', from: 'SWE1' })
      for (const extra of [{ request: 'nope' }, { from: '' }, { note: 5 }]) assert.equal((parse(extra) as { status?: number }).status, 400, JSON.stringify(extra))
    })
  })

  describe('the limit on requests that wait for an answer', () => {
    const LIMIT = 20
    const fill = (count: number, extra: object = {}): string[] => Array.from({ length: count }, () => filed(extra))
    const add = (from: string): string => requestCommand(p, ['add'], { from }, JSON.stringify({ title: 'Which port?' }), NOW)

    it('refuses the 21st request of a participant with a 429, before anything is filed', () => {
      fill(LIMIT - 1)
      assert.equal(run(ask()).exitCode, 0)
      const { body } = run(ask())
      assert.equal(body.error?.status, 429)
      assert.match(body.error?.message ?? '', /already has 20 requests waiting/)
      assert.equal(readRequests(p).length, LIMIT)
    })

    it('counts the requests that wait for another participant too, and the lead\'s own', () => {
      fill(LIMIT, { to: 'SWE2' })
      assert.equal(run(ask({ to: 'SWE2' })).body.error?.status, 429)
      fill(LIMIT, { from: 'TechLead' })
      assert.equal(run(ask({ from: 'TechLead' })).body.error?.status, 429)
    })

    it('does not count another participant\'s requests', () => {
      fill(LIMIT)
      assert.equal(run(ask({ from: 'SWE2' })).exitCode, 0)
    })

    it('is lifted by an answer and by a close', () => {
      const ids = fill(LIMIT)
      assert.equal(run(ask()).body.error?.status, 429)
      writeRequest(p, { ...readRequest(p, ids[0]!)!, waiting: 'team' })
      assert.equal(run(ask()).exitCode, 0)
      assert.equal(run(ask()).body.error?.status, 429)
      writeRequest(p, close(readRequest(p, ids[1]!)!, 'done', NOW))
      assert.equal(run(ask()).exitCode, 0)
      assert.equal(run(ask()).body.error?.status, 429)
    })

    it('does not count a reply: the request stays one', () => {
      const ids = fill(LIMIT)
      reply(ids[0]!)
      assert.equal(readRequests(p).length, LIMIT)
      assert.equal(run(ask()).body.error?.status, 429)
    })

    it('holds `scrum request add` to the same number, by the same name, and files nothing over it', () => {
      for (let i = 0; i < LIMIT; i += 1) assert.match(add('SWE1'), /^added: /)
      assert.match(add('SWE1'), /^could not add: SWE1 already has 20 requests waiting/)
      assert.equal(readRequests(p).length, LIMIT)
      assert.match(add('SWE2'), /^added: /)
    })

    it('counts what the command filed against `ask`, and the other way round', () => {
      for (let i = 0; i < LIMIT - 1; i += 1) add('SWE1')
      assert.equal(run(ask()).exitCode, 0)
      assert.match(add('SWE1'), /^could not add/)
      assert.equal(run(ask()).body.error?.status, 429)
    })
  })

  describe('the request as parsed', () => {
    const parse = (extra: object) => parseRuntimeRequest(JSON.stringify(extra))
    it('takes an ask with the fields it knows, and leaves out an absent or null one and what it does not know', () => {
      assert.deepEqual(parse(ask({ to: null, document: undefined, extra: 1, blocks: ['SWE2'] })), { ...envelope, op: 'ask', from: 'SWE1', draft: { kind: 'question', title: 'Which port?', context: 'The tests need a free port.', options: [], blocks: ['SWE2'] } })
    })
    it('refuses an ask or a reply without a name or an id that fits (400)', () => {
      const bad = [ask({ from: undefined }), ask({ from: '' }), ask({ from: 'x'.repeat(81) }), ask({ from: 3 }), { ...envelope, op: 'reply', request: 'nope', from: 'SWE1', text: 'a' }, { ...envelope, op: 'reply', request: 'r-20261008-060000-abcd', from: '', text: 'a' }, { ...envelope, op: 'reply', request: 'r-20261008-060000-abcd', from: 'SWE1', text: 5 }]
      for (const one of bad) assert.equal((parse(one) as { status?: number }).status, 400, JSON.stringify(one))
    })
  })
})
