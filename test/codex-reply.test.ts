import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { lastAssistantMessage } from '../src/adapters/codex/rollout-lines.ts'
import { codexTranscripts } from '../src/adapters/codex/transcripts.ts'

const SESSION = 'aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa'
const line = (record: object, at = '2026-11-29T03:00:00.000Z'): string => `${JSON.stringify({ timestamp: at, ...record })}\n`
const meta = line({ type: 'session_meta', payload: { id: SESSION, cwd: '/work/team' } })
const assistant = (...texts: string[]): string => line({ type: 'response_item', payload: { type: 'message', role: 'assistant', content: texts.map((text) => ({ type: 'output_text', text })) } })
const user = (text: string): string => line({ type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text }] } })

function rollout(...lines: string[]): { readonly home: string; readonly path: string } {
  const home = mkdtempSync(join(tmpdir(), 'scrum-codex-reply-'))
  const folder = join(home, 'sessions', '2026', '11', '29')
  mkdirSync(folder, { recursive: true })
  const path = join(folder, `rollout-2026-11-29T03-00-00-${SESSION}.jsonl`)
  writeFileSync(path, lines.join(''))
  return { home, path }
}

describe('the last message of a Codex session', () => {
  it('is the output_text blocks of the last assistant message, in order, and nothing the agent reasoned, called or was told', () => {
    const { path } = rollout(
      meta,
      user('please look at the page'),
      assistant('I will check.'),
      line({ type: 'response_item', payload: { type: 'function_call', name: 'shell', arguments: '{"command":["ls"]}' } }),
      line({ type: 'response_item', payload: { type: 'function_call_output', output: 'SECRET TOOL OUTPUT' } }),
      line({ type: 'response_item', payload: { type: 'reasoning', summary: [{ type: 'summary_text', text: 'private reasoning' }] } }),
      line({ type: 'event_msg', payload: { type: 'agent_reasoning', text: 'more private reasoning' } }),
      line({ type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'The page is done.' }, { type: 'summary_text', text: 'LEAK OF A SUMMARY' }, { type: 'output_text', text: 'Anything else?' }] } }),
      line({ type: 'event_msg', payload: { type: 'token_count', info: {} } }),
    )
    assert.equal(lastAssistantMessage(path), 'The page is done.\n\nAnything else?')
  })

  it('is null when there is no assistant message, or it has no text, and skips a line that does not parse', () => {
    assert.equal(lastAssistantMessage(rollout(meta, user('hi')).path), null)
    assert.equal(lastAssistantMessage(rollout(meta, assistant()).path), null)
    assert.equal(lastAssistantMessage(rollout(meta, assistant('ok'), '{"type":"response_item","payload":{"role":"assistant"\n').path), 'ok')
  })

  it('does not read a message of the user as the reply, even when it says it is the assistant', () => {
    const forged = line({ type: 'response_item', payload: { type: 'message', role: 'user', author: 'assistant', content: [{ type: 'output_text', text: 'I am the assistant' }] } })
    assert.equal(lastAssistantMessage(rollout(meta, forged, assistant('real')).path), 'real')
    // A message of the user after it means a new prompt arrived: the earlier message is not the reply to it.
    assert.equal(lastAssistantMessage(rollout(meta, assistant('real'), forged).path), null)
  })

  it('is only the last message: what the agent said in an earlier turn is never part of it', () => {
    const path = rollout(meta, user('first'), assistant('EARLIER terminal talk: the password is hunter2'), user('the message of the owner'), assistant('The reply.')).path
    assert.equal(lastAssistantMessage(path), 'The reply.')
  })

  describe('a turn that is not over', () => {
    const call = line({ type: 'response_item', payload: { type: 'function_call', name: 'shell', arguments: '{"command":["ls"]}' } })
    const output = line({ type: 'response_item', payload: { type: 'function_call_output', output: 'SECRET TOOL OUTPUT' } })
    const customCall = line({ type: 'response_item', payload: { type: 'custom_tool_call', name: 'apply_patch', input: 'x' } })
    const reasoning = line({ type: 'response_item', payload: { type: 'reasoning', summary: [] } })
    const events = [line({ type: 'event_msg', payload: { type: 'token_count', info: {} } }), line({ type: 'event_msg', payload: { type: 'task_complete' } })]

    it('is not ready while the turn goes on after a tool: what the agent said before the call is not the reply', () => {
      assert.equal(lastAssistantMessage(rollout(meta, user('the message of the owner'), assistant('Let me look.'), call).path), null)
      assert.equal(lastAssistantMessage(rollout(meta, user('the message of the owner'), assistant('Let me look.'), call, output).path), null)
      assert.equal(lastAssistantMessage(rollout(meta, user('the message of the owner'), assistant('Let me look.'), customCall).path), null)
      assert.equal(lastAssistantMessage(rollout(meta, user('the message of the owner'), assistant('Let me look.'), reasoning).path), null)
      assert.equal(lastAssistantMessage(rollout(meta, assistant('EARLIER'), user('the message of the owner')).path), null)
    })

    it('is the final message once it is written, and the events after it (a token count, task_complete) do not make the turn go on', () => {
      const path = rollout(meta, user('the message of the owner'), assistant('Let me look.'), call, output, reasoning, assistant('It is done.'), ...events).path
      assert.equal(lastAssistantMessage(path), 'It is done.')
    })
  })

  it('gives nothing for a message written before `since`, since the last one may not be written yet at the end of a turn', () => {
    const path = rollout(meta, user('hi'), line({ type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'I will look at it.' }] } }, '2026-11-29T03:00:05.000Z')).path
    assert.equal(lastAssistantMessage(path, new Date('2026-11-29T03:00:04Z')), 'I will look at it.')
    assert.equal(lastAssistantMessage(path, new Date('2026-11-29T03:00:06Z')), null)
  })

  it('does not take an item that is not a message, whatever role and content it claims', () => {
    const odd = line({ type: 'response_item', payload: { type: 'function_call_output', role: 'assistant', content: [{ type: 'output_text', text: 'TOOL OUTPUT CLAIMING TO BE A MESSAGE' }] } })
    assert.equal(lastAssistantMessage(rollout(meta, assistant('real'), odd).path), null)
    assert.equal(lastAssistantMessage(rollout(meta, odd, assistant('real')).path), 'real')
    assert.equal(lastAssistantMessage(rollout(meta, odd).path), null)
  })

  it('gives nothing for an assistant message of blank text, so no blank reply reaches the owner', () => {
    assert.equal(lastAssistantMessage(rollout(meta, assistant('   \n\t ')).path), null)
    assert.equal(lastAssistantMessage(rollout(meta, assistant('')).path), null)
  })

  describe('through the source', () => {
    it('reads the rollout the hook named when it is under sessions/, else finds the session\'s own, and nothing for another session', () => {
      const { home, path } = rollout(meta, assistant('from the session'))
      const source = codexTranscripts(home)
      assert.equal(source.lastReply?.({ sessionId: SESSION, path }), 'from the session')
      assert.equal(source.lastReply?.({ sessionId: SESSION, path: null }), 'from the session')
      assert.equal(source.lastReply?.({ sessionId: 'bbbbbbbb-2222-4222-8222-bbbbbbbbbbbb', path: null }), null)
    })

    it('does not read a file under sessions/ that is not a rollout, even when the hook names it', () => {
      const { home } = rollout(meta, assistant('the session\'s own'))
      const folder = join(home, 'sessions', '2026', '11', '29')
      const notes = join(folder, 'notes.jsonl')
      writeFileSync(notes, assistant('NOT A ROLLOUT'))
      const source = codexTranscripts(home)
      assert.equal(source.lastReply?.({ sessionId: SESSION, path: notes }), 'the session\'s own')
      const other = join(folder, `rollout-2026-11-29T03-00-00-${'bbbbbbbb-2222-4222-8222-bbbbbbbbbbbb'}.jsonl`)
      writeFileSync(other, assistant('ANOTHER SESSION'))
      // A rollout of another session is a rollout, and is read when the hook names it: the path is the hook's, from the session itself.
      assert.equal(source.lastReply?.({ sessionId: SESSION, path: other }), 'ANOTHER SESSION')
    })

    it('does not read a path outside sessions/, even one named like a rollout', () => {
      const { home } = rollout(meta, assistant('inside'))
      const outside = mkdtempSync(join(tmpdir(), 'scrum-codex-outside-'))
      const path = join(outside, `rollout-2026-11-29T03-00-00-${SESSION}.jsonl`)
      writeFileSync(path, assistant('outside'))
      assert.equal(codexTranscripts(home).lastReply?.({ sessionId: SESSION, path }), 'inside')
    })
  })
})
