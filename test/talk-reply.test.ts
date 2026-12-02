import { beforeEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { claudeCodeTranscripts } from '../src/adapters/claude-code/transcripts.ts'
import { lastAssistantText } from '../src/adapters/claude-code/transcript-lines.ts'
import { composeTranscripts } from '../src/adapters/compose-transcripts.ts'
import { saveSnapshot } from '../src/board/snapshot.ts'
import type { Config } from '../src/config.ts'
import { handleHook, type HookDeps } from '../src/hooks/handlers.ts'
import { deliverQueued } from '../src/talk/deliver.ts'
import { captureReply, MAX_ANSWERED, replyText } from '../src/talk/reply.ts'
import { looksSecret } from '../src/talk/secrets.ts'
import { awaitingOf, appendFeed, readFeed, readMessage, writeDefinition } from '../src/talk/store.ts'
import { talkWithOf } from '../src/talk/target.ts'
import { paths, type Paths } from '../src/store.ts'
import { fakePorts } from './fake-ports.ts'
import { config as baseConfig, issue, snapshot } from './helpers.ts'
import { NOW, queue, talkConfig, world, type World } from './talk-fixture.ts'

const ID = '00112233445566778899aabbccddeeff'
const idOf = (n: number): string => n.toString(16).padStart(32, '0')

describe('the text of a reply', () => {
  it('keeps the line feed and the tab, turns every character the rule refuses into ?, and trims', () => {
    assert.equal(replyText('  line one\n\tline two‮\u0000\r\n  '), 'line one\n\tline two???')
  })

  it('is cut at 4,000 characters with a note, and no longer than that in all', () => {
    const cut = replyText('x'.repeat(5000))
    assert.equal([...cut].length <= 4000, true)
    assert.match(cut, /\n\[Cut: the reply was longer than 4,000 characters\.\]$/)
    assert.equal(replyText('x'.repeat(4000)), 'x'.repeat(4000))
    assert.equal([...replyText('\u{1F680}'.repeat(4500))].length <= 4000, true)
  })
})

describe('what looks like a secret', () => {
  it('holds a private key block, tokens of GitHub, Anthropic, AWS and Slack, a JSON web token, and a key written next to the word that names it', () => {
    for (const text of [
      '-----BEGIN OPENSSH PRIVATE KEY-----\nabc',
      '-----BEGIN PRIVATE KEY-----',
      `the token is ghp_${'a1B2'.repeat(6)}`,
      `gho_${'x'.repeat(30)}`,
      `github_pat_${'A1_'.repeat(10)}`,
      'use sk-ant-api03-abcdefghijklmn',
      'key AKIAABCDEFGHIJKLMNOP here',
      `xoxb-${'1234567890-'.repeat(2)}abc`,
      'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dBjftJeZ4CVPmB92K27uhbUJU1p1r',
      `private key = ${Buffer.alloc(32, 7).toString('base64')}`,
      'curl -H "Authorization: Bearer abcdefghijklmnopqrstuvwxyz012345" https://x',
      'bearer c2VjcmV0LXRva2VuLTEyMzQ1Njc4OTA',
      `aws_secret_access_key = ${'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY'}`,
      `AWS_SECRET_ACCESS_KEY=${'A'.repeat(40)}`,
      `account.key holds:\n${Buffer.alloc(32, 9).toString('base64')}\nthat is all`,
      `cat ~/node/root-keys/acme.key\n${Buffer.alloc(32, 3).toString('base64')}`,
      `security find-generic-password -s agency -w\n${Buffer.alloc(32, 5).toString('base64')}`,
    ])
      assert.equal(looksSecret(text), true, text)
  })

  it('does not hold a long hyphenated word after bearer, nor a base64 digest near the word secret, and still holds the tokens and keys that look like them', () => {
    const digest = Buffer.alloc(32, 8).toString('base64')
    for (const text of [
      'the bearer authentication-token-validation-flow is described in the docs',
      'bearer token-based-authentication-explained',
      'Bearer authorization-header-format-reference',
      `the secret integrity: sha256-${digest}`,
      `secret sauce hash ${digest}`,
      `secret: the digest is ${digest}`,
      `the secret checksum ${digest}`,
    ])
      assert.equal(looksSecret(text), false, text)
    for (const text of [
      'bearer abcdEFGH1234ijklMNOP5678',
      'Authorization: Bearer 3f2c9a1b-7d4e-4c8a-9b5f-0e1d2c3b4a59',
      'bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dBjftJeZ4CVPmB92K27uhbUJU1p1r',
      'bearer a.b-c_d~e+f/g=hijklmnopq',
      `secret: ${digest}`,
      `the seed = ${digest}`,
      `signing key ${digest}`,
    ])
      assert.equal(looksSecret(text), true, text)
  })

  it('leaves ordinary words alone, including hashes and ids', () => {
    for (const text of ['The sign-in page is done; PR #12 is open.', `commit ${'a'.repeat(40)} is on main`, `sha256 ${'b'.repeat(64)} of the build`, 'the key idea is to keep it small', 'Bearer tokens are described in docs/auth.md', 'AKIA is a prefix', 'Bearer abc', 'the bearer of the news', 'aws_secret_access_key is the name of the setting', `x ${'0e'.repeat(32)} y`, `${'0e'.repeat(32)}`, `security find-generic-password -s agency -w\n${'ab'.repeat(32)}`, `account.key was rotated; the digest of the backup is\n${'cd'.repeat(32)}`, `seed: ${'0e'.repeat(32)}`, `sha256sum of the build:\n${'ab'.repeat(32)}`, Buffer.alloc(32, 9).toString('base64'), `the public key of the owner is\n${Buffer.alloc(32, 4).toString('base64')}\nas the definition says`])
      assert.equal(looksSecret(text), false, text)
  })
})

describe('the last response of a transcript', () => {
  let dir: string
  const line = (record: object): string => `${JSON.stringify(record)}\n`
  const assistant = (requestId: string, content: object[]): string => line({ type: 'assistant', requestId, timestamp: '2026-11-29T12:00:00Z', message: { id: `m-${requestId}`, model: 'claude-opus-5-5', content } })
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'scrum-transcript-'))
  })
  const write = (...lines: string[]): string => {
    const path = join(dir, 'session.jsonl')
    writeFileSync(path, lines.join(''))
    return path
  }

  it('is the text blocks of the last response, in order, and nothing a tool printed or the agent thought', () => {
    const path = write(
      line({ type: 'user', message: { role: 'user', content: 'start' } }),
      assistant('r1', [{ type: 'text', text: 'I will look at the page.' }, { type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'ls' } }]),
      line({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: 'SECRET TOOL OUTPUT' }] } }),
      assistant('r2', [{ type: 'thinking', thinking: 'private thoughts', text: 'LEAK OF THOUGHTS' }, { type: 'tool_result', text: 'LEAK OF A TOOL' }]),
      assistant('r2', [{ type: 'text', text: 'The page is done.' }]),
      assistant('r2', [{ type: 'text', text: 'Anything else?' }]),
    )
    assert.equal(lastAssistantText(path), 'The page is done.\n\nAnything else?')
  })

  describe('a turn that is not over', () => {
    const prompt = line({ type: 'user', message: { role: 'user', content: 'the message of the owner' } })
    const toolResult = line({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: 'SECRET TOOL OUTPUT' }] } })
    const say = (blocks: object[], ids: { requestId?: string } = {}): string => line({ type: 'assistant', timestamp: '2026-11-29T12:00:00Z', ...ids, message: { role: 'assistant', content: blocks } })
    const letMeLook = { type: 'text', text: 'Let me look.' }
    const bash = { type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'ls' } }

    it('is not ready while the turn goes on after a tool: what the agent said before the call is not the reply, and the final line may not be written yet', () => {
      // The prompt, "Let me look." and the tool call, and the result of the tool: the final response is not written when Stop runs.
      assert.equal(lastAssistantText(write(prompt, say([letMeLook], { requestId: 'r1' }), say([bash], { requestId: 'r1' }), toolResult)), null)
      assert.equal(lastAssistantText(write(prompt, say([letMeLook, bash], { requestId: 'r1' }), toolResult)), null)
      assert.equal(lastAssistantText(write(prompt, say([letMeLook]), say([bash]), toolResult)), null)
      assert.equal(lastAssistantText(write(prompt, say([letMeLook, bash]), toolResult)), null)
    })

    it('is not ready while the last response calls a tool that has not answered yet', () => {
      assert.equal(lastAssistantText(write(prompt, say([letMeLook], { requestId: 'r1' }), say([bash], { requestId: 'r1' }))), null)
      assert.equal(lastAssistantText(write(prompt, say([letMeLook, bash]))), null)
      assert.equal(lastAssistantText(write(prompt, say([letMeLook]), say([bash]))), null)
      assert.equal(lastAssistantText(write(prompt, line({ type: 'assistant', message: { stop_reason: 'tool_use', content: [letMeLook] } }))), null)
    })

    it('is not ready when a line of the user follows an earlier response that has no tool call: a new prompt arrived, and its response is not written yet', () => {
      // Without the rule the reader would step over the last line and give the earlier turn's final response as if it were this one's.
      assert.equal(lastAssistantText(write(prompt, say([{ type: 'text', text: 'EARLIER: the password is hunter2' }], { requestId: 'r1' }), prompt)), null)
      assert.equal(lastAssistantText(write(prompt, say([{ type: 'text', text: 'EARLIER' }]), toolResult)), null)
    })

    it('is not ready while the turn has no response yet, and is the final response once it is written', () => {
      assert.equal(lastAssistantText(write(prompt)), null)
      const done = [prompt, say([letMeLook], { requestId: 'r1' }), say([bash], { requestId: 'r1' }), toolResult]
      assert.equal(lastAssistantText(write(...done, say([{ type: 'text', text: 'It is done.' }], { requestId: 'r2' }))), 'It is done.')
      assert.equal(lastAssistantText(write(...done, line({ type: 'assistant', message: { stop_reason: 'end_turn', content: [{ type: 'text', text: 'It is done.' }] } }))), 'It is done.')
    })

    it('takes the final response when the lines that follow it are not lines of the user: a system line, a summary, the last prompt', () => {
      const done = line({ type: 'assistant', message: { stop_reason: 'end_turn', content: [{ type: 'text', text: 'It is done.' }] } })
      assert.equal(lastAssistantText(write(prompt, done, line({ type: 'system', subtype: 'stop_hook_summary' }), line({ type: 'last-prompt' }), line({ type: 'data-flow-records' }))), 'It is done.')
    })
  })

  it('never takes what the agent said in an earlier turn: a reply is only the last response, with ids and without any', () => {
    const noId = (text: string): string => line({ type: 'assistant', timestamp: '2026-11-29T12:00:00Z', message: { role: 'assistant', content: [{ type: 'text', text }] } })
    const turns = (response: (text: string) => string): string[] => [
      line({ type: 'user', message: { role: 'user', content: 'first prompt' } }),
      response('EARLIER terminal talk: the password is hunter2'),
      line({ type: 'user', message: { role: 'user', content: 'the message of the owner' } }),
      response('The reply.'),
    ]
    assert.equal(lastAssistantText(write(...turns(noId))), 'The reply.')
    assert.equal(lastAssistantText(write(...turns((text) => assistant(`r-${text.length}`, [{ type: 'text', text }])))), 'The reply.')
    assert.equal(lastAssistantText(write(...turns((text) => line({ type: 'assistant', message: { id: `m-${text.length}`, content: [{ type: 'text', text }] } })))), 'The reply.')
  })

  it('stops at the first line of the user, also before a tool call of the same turn, and passes over lines of other kinds', () => {
    const path = write(
      line({ type: 'user', message: { role: 'user', content: 'start' } }),
      assistant('r1', [{ type: 'text', text: 'I will look at it.' }, { type: 'tool_use', id: 't1', name: 'Bash', input: {} }]),
      line({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: 'output' }] } }),
      assistant('r2', [{ type: 'text', text: 'It is done.' }]),
      line({ type: 'system', subtype: 'stop_hook_summary' }),
      line({ type: 'summary', summary: 'a title' }),
    )
    assert.equal(lastAssistantText(path), 'It is done.')
  })

  it('never reaches across a line of the user, even for an id that repeats', () => {
    const path = write(
      assistant('same', [{ type: 'text', text: 'before the prompt' }]),
      line({ type: 'user', message: { role: 'user', content: 'the message of the owner' } }),
      assistant('same', [{ type: 'text', text: 'after the prompt' }]),
    )
    assert.equal(lastAssistantText(path), 'after the prompt')
  })

  it('takes the lines of one response together, and a line with no id alone, since lines that have none are not known to belong together', () => {
    const noId = (text: string): string => line({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text }] } })
    assert.equal(lastAssistantText(write(line({ type: 'user', message: { content: 'x' } }), noId('first block'), noId('second block'))), 'second block')
    assert.equal(lastAssistantText(write(line({ type: 'user', message: { content: 'x' } }), assistant('r1', [{ type: 'text', text: 'a' }]), assistant('r1', [{ type: 'text', text: 'b' }]))), 'a\n\nb')
    assert.equal(lastAssistantText(write(line({ type: 'user', message: { content: 'x' } }), assistant('r1', [{ type: 'text', text: 'a' }]), assistant('r2', [{ type: 'text', text: 'b' }]))), 'b')
  })

  it('gives nothing for a response written before `since`: at Stop the last line may not be written yet, and the last response with text is an earlier one', () => {
    const path = write(line({ type: 'user', message: { content: 'x' } }), assistant('r1', [{ type: 'text', text: 'I will look at it.' }]))
    assert.equal(lastAssistantText(path), 'I will look at it.')
    assert.equal(lastAssistantText(path, new Date('2026-11-29T11:59:59Z')), 'I will look at it.')
    assert.equal(lastAssistantText(path, new Date('2026-11-29T12:00:01Z')), null)
    assert.equal(lastAssistantText(write(line({ type: 'user', message: { content: 'x' } }), line({ type: 'assistant', requestId: 'r', message: { content: [{ type: 'text', text: 'no time' }] } })), new Date('2026-11-29T11:00:00Z')), null)
  })

  it('is null when the last response has no text, or there is no response', () => {
    assert.equal(lastAssistantText(write(assistant('r1', [{ type: 'tool_use', id: 't', name: 'Bash', input: {} }]))), null)
    assert.equal(lastAssistantText(write(line({ type: 'user', message: { role: 'user', content: 'hi' } }))), null)
    assert.equal(lastAssistantText(write('')), null)
    assert.equal(lastAssistantText(write('not json\n', assistant('r1', [{ type: 'text', text: 'ok' }]), '{"type":"assistant"')), 'ok')
  })

  it('reads the end of a long transcript', () => {
    const filler = Array.from({ length: 3000 }, (_, n) => assistant(`f${n}`, [{ type: 'text', text: 'x'.repeat(2000) }]))
    assert.equal(lastAssistantText(write(...filler, assistant('last', [{ type: 'text', text: 'the end' }]))), 'the end')
  })

  describe('through the adapter', () => {
    const SESSION = '11111111-2222-3333-4444-555555555555'
    let projects: string
    beforeEach(() => {
      projects = join(dir, 'projects')
      mkdirSync(join(projects, 'app'), { recursive: true })
      writeFileSync(join(projects, 'app', `${SESSION}.jsonl`), assistant('r1', [{ type: 'text', text: 'from the session' }]))
    })

    it('reads the transcript the hook named when it is a session\'s under the projects folder, else finds the session\'s own', () => {
      const source = claudeCodeTranscripts([projects], [])
      assert.equal(source.lastReply?.({ sessionId: SESSION, path: join(projects, 'app', `${SESSION}.jsonl`) }), 'from the session')
      assert.equal(source.lastReply?.({ sessionId: SESSION, path: null }), 'from the session')
      assert.equal(source.lastReply?.({ sessionId: SESSION, path: join(dir, 'elsewhere.jsonl') }), 'from the session')
      assert.equal(source.lastReply?.({ sessionId: '99999999-2222-3333-4444-555555555555', path: null }), null)
    })

    it('does not read a path outside the projects folder, even one that is a transcript, and the composed source asks each product', () => {
      const outside = join(dir, `${SESSION}.jsonl`)
      writeFileSync(outside, assistant('r1', [{ type: 'text', text: 'outside' }]))
      const source = claudeCodeTranscripts([projects], [])
      assert.notEqual(source.lastReply?.({ sessionId: 'x', path: outside }), 'outside')
      const composed = composeTranscripts([{ ...source, lastReply: undefined }, source])
      assert.equal(composed.lastReply?.({ sessionId: SESSION, path: null }), 'from the session')
    })
  })
})

describe('taking the reply to a delivered message', () => {
  let p: Paths
  let w: World
  let config: Config
  const dir = (): string => p.talk
  const deliver = (session = 'sid-1', participant = 'SWE1'): string | null => deliverQueued(dir(), config, participant, NOW, session)
  const capture = (text: string | null, session = 'sid-1', participant = 'SWE1', at: Date = NOW) => captureReply(dir(), config, participant, session, at, () => text)
  beforeEach(() => {
    p = paths(mkdtempSync(join(tmpdir(), 'scrum-reply-')))
    w = world()
    config = talkConfig(baseConfig, w)
  })

  it('records the reply of the turn a message was delivered in, naming the messages it answers, and marks them answered', () => {
    queue(w, dir(), [{ id: idOf(1), at: '2026-11-29T11:30:00Z' }, { id: idOf(2), at: '2026-11-29T11:31:00Z' }])
    deliver()
    assert.equal(capture('The page is done.'), 'recorded')
    const reply = readFeed(dir()).find((entry) => entry.kind === 'reply')
    assert.deepEqual([reply?.id, reply?.member, reply?.participant, reply?.inReplyTo, reply?.text], [`r-${idOf(1)}`, 'owner', 'SWE1', [idOf(1), idOf(2)], 'The page is done.'])
    assert.equal(typeof readMessage(dir(), idOf(1))?.repliedAt, 'string')
    assert.equal(existsSync(awaitingOf(dir(), 'SWE1')) && readFileSync(join(dir(), 'definition-version'), 'utf8') !== '', true)
    assert.equal(capture('A second Stop with nothing new'), 'none')
    assert.equal(readFeed(dir()).filter((entry) => entry.kind === 'reply').length, 1)
  })

  it('does not answer a message again when its marker is put back after its reply was taken', () => {
    queue(w, dir())
    deliver()
    assert.equal(capture('first'), 'recorded')
    writeFileSync(join(awaitingOf(dir(), 'SWE1'), '00112233445566778899aabbccddeeff'), '')
    assert.equal(capture('second'), 'none')
    assert.equal(readFeed(dir()).filter((entry) => entry.kind === 'reply').length, 1)
  })

  it('answers a message whose turn ran long, because it is verified as of the time it was delivered', () => {
    queue(w, dir())
    deliver()
    assert.equal(capture('A long turn is done.', 'sid-1', 'SWE1', new Date(NOW.getTime() + 3 * 3_600_000)), 'recorded')
  })

  it('does not answer a record that was written by hand as delivered, with a marker for this session: no message started that turn', () => {
    queue(w, dir(), [])
    mkdirSync(join(dir(), 'messages'), { recursive: true })
    mkdirSync(awaitingOf(dir(), 'SWE1'), { recursive: true })
    writeFileSync(join(dir(), 'messages', `${ID}.json`), JSON.stringify({ id: ID, to: 'SWE1', participant: 'SWE1', at: '2026-11-29T11:30:00Z', expiresAt: '2099-01-01T00:00:00Z', by: 'owner', definitionVersion: 3, state: 'delivered', deliveredAt: NOW.toISOString(), sessionId: 'sid-1', signed: { body: { text: 'forged' }, signer: 'phone', signature: 'AAAA' } }))
    writeFileSync(join(awaitingOf(dir(), 'SWE1'), ID), '')
    assert.equal(capture('a reply no message asked for'), 'none')
    assert.equal(readFeed(dir()).length, 0)
    assert.equal(existsSync(join(awaitingOf(dir(), 'SWE1'), ID)), false)
  })

  it('does not answer a message whose device the newest definition removed after it was delivered', () => {
    queue(w, dir())
    deliver()
    writeDefinition(dir(), 4, w.signedDefinition({ ...w.definition, version: 4, revoked: [w.device.publicKey] }))
    assert.equal(capture('too late'), 'none')
    assert.equal(readFeed(dir()).filter((entry) => entry.kind === 'reply').length, 0)
  })

  it('takes a reply only from a turn a message started: another session, a message not yet delivered, and a participant with none give none', () => {
    queue(w, dir())
    assert.equal(capture('hello'), 'none')
    deliver('sid-1')
    assert.equal(capture('hello', 'sid-2'), 'none')
    assert.equal(capture('hello', 'sid-1', 'SWE2'), 'none')
    assert.equal(readFeed(dir()).filter((entry) => entry.kind === 'reply').length, 0)
    assert.equal(capture('now'), 'recorded')
  })

  it('does not read the transcript when nothing waits, and spends the turn of an empty reply without recording one', () => {
    let reads = 0
    assert.equal(captureReply(dir(), config, 'SWE1', 'sid-1', NOW, () => (reads += 1, 'x')), 'none')
    assert.equal(reads, 0)
    queue(w, dir())
    deliver()
    assert.equal(capture(null), 'none')
    assert.equal(capture('   \n\t '), 'none')
    assert.equal(readFeed(dir()).filter((entry) => entry.kind === 'reply').length, 0)
    assert.equal(capture('later'), 'none')
  })

  it('holds back a reply that looks like a secret: an entry of the kind held, which names the messages and has no text at all', () => {
    queue(w, dir())
    deliver()
    assert.equal(capture(`Here it is: ghp_${'q9Z8'.repeat(6)}`), 'held')
    const entries = readFeed(dir())
    assert.equal(entries.filter((entry) => entry.kind === 'reply').length, 0)
    const held = entries.find((entry) => entry.kind === 'held')
    assert.deepEqual([held?.id, held?.member, held?.participant, held?.inReplyTo, held !== undefined && 'text' in held], [`r-${ID}`, 'owner', 'SWE1', [ID], false])
    assert.equal(readFileSync(join(dir(), 'feed.jsonl'), 'utf8').includes('ghp_'), false)
    assert.equal(typeof readMessage(dir(), ID)?.repliedAt, 'string')
  })

  it('names the agent in the feed by its talkWith: its name when it fits, m- and a hash when it does not', () => {
    queue(w, dir())
    deliver()
    capture('ok')
    assert.equal(readFeed(dir()).find((entry) => entry.kind === 'reply')?.participant, 'SWE1')
    assert.match(talkWithOf('SWE 1'), /^m-[0-9a-f]{12}$/)
    appendFeed(dir(), { id: 'x-1', at: NOW.toISOString(), kind: 'expired', member: 'owner', participant: 'SWE 1', message: ID })
    assert.equal(readFeed(dir()).at(-1)?.participant, talkWithOf('SWE 1'))
  })

  it('answers at most the 20 most recent messages and leaves the rest waiting for the next turn', () => {
    queue(w, dir(), Array.from({ length: MAX_ANSWERED + 3 }, (_, n) => ({ id: idOf(n + 1), at: `2026-11-29T11:${String(10 + n).padStart(2, '0')}:00Z`, text: `m${n}` })))
    // One delivery prints about 8,000 characters, so the 23 messages arrive in several hooks of the same turn.
    while (deliver() !== null) continue
    assert.equal(capture('ok'), 'recorded')
    const reply = readFeed(dir()).find((entry) => entry.kind === 'reply')
    assert.equal(reply?.inReplyTo?.length, MAX_ANSWERED)
    assert.equal(reply?.inReplyTo?.[0], idOf(4))
    assert.equal(readMessage(dir(), idOf(1))?.repliedAt, undefined)
    assert.equal(capture('and the rest'), 'recorded')
    assert.equal(readFeed(dir()).filter((entry) => entry.kind === 'reply').length, 2)
  })

  it('asks for the transcript only from the delivery of the first message it answers, so an earlier response of the same turn is never the reply', () => {
    queue(w, dir())
    deliver()
    const asked: Date[] = []
    assert.equal(captureReply(dir(), config, 'SWE1', 'sid-1', NOW, (since) => (asked.push(since), null)), 'none')
    assert.deepEqual(asked.map((one) => one.toISOString()), [NOW.toISOString()])
    assert.equal(readFeed(dir()).filter((entry) => entry.kind === 'reply').length, 0)
  })

  it('makes the reply fit the character rule and cuts a long one', () => {
    queue(w, dir())
    deliver()
    capture(`ok‮ ${'y'.repeat(5000)}`)
    const text = readFeed(dir()).find((entry) => entry.kind === 'reply')?.text ?? ''
    assert.match(text, /^ok\? y+/)
    assert.equal([...text].length <= 4000, true)
    assert.match(text, /\[Cut:/)
  })
})

describe('the Stop hook that takes the reply', () => {
  let p: Paths
  let w: World
  let config: Config
  let reads: number
  const deps = (name: string, lastReply: ((session: { readonly since?: Date }) => string | null) | undefined): HookDeps => ({
    p, config, now: NOW, identity: { sessionId: `sid-${name}`, name, pid: null },
    ports: { actions: fakePorts().actions, code: fakePorts().code, sessions: fakePorts().sessions, ...(lastReply === undefined ? {} : { transcripts: { ...fakePorts().transcripts, lastReply: (session: { readonly since?: Date }) => (reads += 1, lastReply(session)) } }) },
    spawnRefresh: () => undefined, spawnMoveRefused: () => undefined, spawnCheckpoint: () => undefined,
  })
  const feedReplies = () => readFeed(p.talk).filter((entry) => entry.kind === 'reply')
  beforeEach(() => {
    p = paths(mkdtempSync(join(tmpdir(), 'scrum-reply-hook-')))
    w = world()
    config = talkConfig(baseConfig, w)
    reads = 0
    queue(w, p.talk)
  })

  it('takes the reply from the transcript at the Stop of the session the message was delivered to', () => {
    handleHook('UserPromptSubmit', { session_id: 'sid-SWE1' }, deps('SWE1', undefined))
    handleHook('Stop', { session_id: 'sid-SWE1', transcript_path: '/x/y.jsonl' }, deps('SWE1', () => 'The page is done.'))
    assert.deepEqual(feedReplies().map((entry) => entry.text), ['The page is done.'])
  })

  it('asks the transcript only for what was written since the message was delivered, so a response from before it is not taken as the reply', () => {
    handleHook('UserPromptSubmit', {}, deps('SWE1', undefined))
    const written = Date.parse('2026-11-29T11:00:00Z')
    handleHook('Stop', {}, deps('SWE1', ({ since }) => (since !== undefined && written >= since.getTime() ? 'I will look at it.' : null)))
    assert.equal(feedReplies().length, 0)
    assert.equal(readMessage(p.talk, '00112233445566778899aabbccddeeff')?.state, 'delivered')
  })

  it('prefers the last message the hook is given, and reads the transcript only for the one measurement of a member\'s first Stop (stop-measure.ts)', () => {
    handleHook('UserPromptSubmit', {}, deps('SWE1', undefined))
    handleHook('Stop', { last_assistant_message: 'From the payload.' }, deps('SWE1', () => 'from the transcript'))
    assert.deepEqual(feedReplies().map((entry) => entry.text), ['From the payload.'])
    assert.equal(reads, 1)
  })

  it('takes nothing at a Stop that no message started, while messages are off, and for a member that takes none', () => {
    handleHook('Stop', {}, deps('SWE1', () => 'unprompted'))
    assert.equal(feedReplies().length, 0)
    handleHook('UserPromptSubmit', {}, deps('SWE1', undefined))
    handleHook('Stop', {}, { ...deps('SWE1', () => 'off'), config: baseConfig })
    assert.equal(feedReplies().length, 0)
    handleHook('Stop', {}, deps('SWE1', () => 'on'))
    assert.equal(feedReplies().length, 1)
  })

  it('does not take the reply at a Stop that the TechLead\'s own hook blocks: the turn goes on', () => {
    saveSnapshot(p, snapshot([issue(1, { status: 'In Progress' })]))
    queue(w, p.talk, [{ id: idOf(5), to: 'TechLead' }])
    handleHook('UserPromptSubmit', {}, deps('TechLead', undefined))
    const blocked = handleHook('Stop', { stop_hook_active: false }, deps('TechLead', () => 'half a turn'))
    assert.equal((blocked.stdout as { decision?: string } | undefined)?.decision, 'block')
    assert.equal(feedReplies().length, 0)
    handleHook('Stop', { stop_hook_active: true }, deps('TechLead', () => 'the whole turn'))
    assert.deepEqual(feedReplies().map((entry) => entry.text), ['the whole turn'])
  })
})
