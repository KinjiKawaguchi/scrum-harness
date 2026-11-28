import { closeSync, fstatSync, openSync, readSync } from 'node:fs'
import type { SentMessage, Tokens, TranscriptScan, UsageRow } from '../../ports/index.ts'

/**
 * Reads the lines of a Claude Code transcript (~/.claude/projects/<dir>/<session>.jsonl). The format is an internal record and is not
 * public, so a line that cannot be read is dropped. One response (requestId) appears on several lines, one per content block, and
 * every one of them carries the same usage. A response is counted once, taking the largest value of each field.
 */
const ASSISTANT = '"type":"assistant"'
const TITLE_KEYS = ['"customTitle"', '"agentName"']
const SEND_MESSAGE = '"name":"SendMessage"'
const MAX_SUMMARY = 120

type ParsedLine = { readonly row?: UsageRow; readonly title?: string; readonly messages?: readonly SentMessage[] }

/**
 * The messages sent by the SendMessage calls in one assistant line. Only the recipient (`to`, or `recipient`), the sender's own `summary`, the
 * call's id, and the line's time are taken; the message itself (`message`, `content`) is never read.
 */
function messagesOf(record: Record<string, unknown>): readonly SentMessage[] {
  const at = Date.parse(String(record.timestamp))
  const blocks = ((record.message ?? {}) as Record<string, unknown>).content
  if (!Array.isArray(blocks) || Number.isNaN(at)) return []
  return blocks.flatMap((block): readonly SentMessage[] => {
    if (typeof block !== 'object' || block === null || (block as Record<string, unknown>).type !== 'tool_use' || (block as Record<string, unknown>).name !== 'SendMessage') return []
    const { id, input } = block as { id?: unknown; input?: Record<string, unknown> }
    const to = typeof input?.to === 'string' ? input.to : typeof input?.recipient === 'string' ? input.recipient : ''
    if (typeof id !== 'string' || id === '' || to === '') return []
    const summary = typeof input?.summary === 'string' ? input.summary.replace(/\s+/g, ' ').trim().slice(0, MAX_SUMMARY) : ''
    return [{ toolUseId: id, at, to, summary }]
  })
}

/** A token count is a whole, non-negative number; anything else counts as 0. */
const num = (value: unknown): number => (typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.floor(value) : 0)

function tokensOf(usage: Record<string, unknown>): Tokens {
  const creation = (usage.cache_creation ?? {}) as Record<string, unknown>
  const total = num(usage.cache_creation_input_tokens)
  const oneHour = num(creation.ephemeral_1h_input_tokens)
  const fiveMinutes = creation.ephemeral_5m_input_tokens === undefined ? total - oneHour : num(creation.ephemeral_5m_input_tokens)
  return { input: num(usage.input_tokens), cacheWrite5m: Math.max(0, fiveMinutes), cacheWrite1h: oneHour, cacheRead: num(usage.cache_read_input_tokens), output: num(usage.output_tokens) }
}

function parseAssistant(record: Record<string, unknown>): ParsedLine {
  const messages = messagesOf(record)
  const row = usageRowOf(record)
  return { ...(row === undefined ? {} : { row }), ...(messages.length === 0 ? {} : { messages }) }
}

function usageRowOf(record: Record<string, unknown>): UsageRow | undefined {
  const message = (record.message ?? {}) as Record<string, unknown>
  const at = Date.parse(String(record.timestamp))
  const model = typeof message.model === 'string' ? message.model : ''
  const requestId = typeof record.requestId === 'string' ? record.requestId : typeof message.id === 'string' ? message.id : ''
  const usage = message.usage as Record<string, unknown> | undefined
  const isBilled = usage !== undefined && model !== '' && model !== '<synthetic>' && requestId !== '' && !Number.isNaN(at)
  return isBilled ? { requestId, at, model, isFast: usage.speed === 'fast', tokens: tokensOf(usage) } : undefined
}

export function parseLine(line: string): ParsedLine {
  const isAssistant = line.includes(ASSISTANT)
  const hasTitle = !isAssistant && TITLE_KEYS.some((key) => line.includes(key))
  if (!isAssistant && !hasTitle) return {}
  let record: Record<string, unknown>
  try {
    record = JSON.parse(line) as Record<string, unknown>
  } catch {
    return {}
  }
  if (isAssistant && record.type === 'assistant') return parseAssistant(record)
  const title = record.customTitle ?? record.agentName
  return typeof title === 'string' && title !== '' ? { title } : {}
}

/** Merges two lines of the same response. Each field takes the larger value, so an earlier line with a partial usage does not win. */
export function mergeRow(prev: UsageRow | undefined, next: UsageRow): UsageRow {
  if (prev === undefined) return next
  const max = (key: keyof Tokens) => Math.max(prev.tokens[key], next.tokens[key])
  return { ...prev, tokens: { input: max('input'), cacheWrite5m: max('cacheWrite5m'), cacheWrite1h: max('cacheWrite1h'), cacheRead: max('cacheRead'), output: max('output') } }
}

const CHUNK = 8 * 1024 * 1024
const MARKERS = [ASSISTANT, ...TITLE_KEYS].map((one) => Buffer.from(one))

/** Where one file's scan collects what it finds. It is mutated only inside scanFile, to read a large file quickly. */
type Sink = { readonly rows: Map<string, UsageRow>; readonly titles: Set<string>; readonly messages: Map<string, SentMessage> }

function consume(line: Buffer, sink: Sink, skipRequestIds: ReadonlySet<string>): void {
  if (!MARKERS.some((marker) => line.includes(marker))) return
  const parsed = parseLine(line.toString('utf8'))
  if (parsed.row !== undefined && !skipRequestIds.has(parsed.row.requestId)) sink.rows.set(parsed.row.requestId, mergeRow(sink.rows.get(parsed.row.requestId), parsed.row))
  if (parsed.title !== undefined) sink.titles.add(parsed.title)
  for (const message of parsed.messages ?? []) sink.messages.set(message.toolUseId, message)
}

/**
 * Reads a file from `from` and counts up to the last newline. A last line that does not end in a newline is still being written, so
 * the next scan reads it. A large line (a tool result) is turned into a string only if it contains one of the marker strings.
 */
export function scanFile(path: string, from: number, skipRequestIds: ReadonlySet<string> = new Set()): TranscriptScan {
  const sink: Sink = { rows: new Map(), titles: new Set(), messages: new Map() }
  const fd = openSync(path, 'r')
  let position = from
  let carry: Buffer = Buffer.alloc(0)
  try {
    const buffer = Buffer.alloc(CHUNK)
    for (let read = readSync(fd, buffer, 0, CHUNK, position); read > 0; read = readSync(fd, buffer, 0, CHUNK, position)) {
      position += read
      const data = carry.length === 0 ? buffer.subarray(0, read) : Buffer.concat([carry, buffer.subarray(0, read)])
      let start = 0
      for (let end = data.indexOf(10, start); end !== -1; end = data.indexOf(10, start)) {
        consume(data.subarray(start, end), sink, skipRequestIds)
        start = end + 1
      }
      carry = Buffer.from(data.subarray(start))
    }
  } finally {
    closeSync(fd)
  }
  return { rows: [...sink.rows.values()], messages: [...sink.messages.values()], titles: [...sink.titles], endOffset: position - carry.length }
}

/** How much of the end of a transcript is read for the last response. A response, with its tool calls, is far smaller. */
const TAIL_BYTES = 4 * 1024 * 1024

/** What one transcript line is, for finding the last response: who wrote it, the id of its response (a request id, else a message id, else none), the text of its `text` blocks, and when. */
type Turn = { readonly role: 'assistant' | 'user'; readonly id: string; readonly texts: readonly string[]; readonly at: number | null; readonly isToolCall: boolean }

function turnOf(line: string): Turn | null {
  const isAssistant = line.includes(ASSISTANT)
  if (!isAssistant && !line.includes('"type":"user"')) return null
  try {
    const record = JSON.parse(line) as Record<string, unknown>
    if (record.type === 'user') return { role: 'user', id: '', texts: [], at: null, isToolCall: false }
    if (record.type !== 'assistant') return null
    const message = (record.message ?? {}) as Record<string, unknown>
    const id = typeof record.requestId === 'string' ? record.requestId : typeof message.id === 'string' ? message.id : ''
    const blocks = Array.isArray(message.content) ? message.content : []
    const texts = blocks.flatMap((block): string[] => {
      const one = block as Record<string, unknown>
      return one.type === 'text' && typeof one.text === 'string' ? [one.text] : []
    })
    const at = Date.parse(String(record.timestamp))
    // A response that calls a tool says so in its blocks and, when the product writes it, in its stop reason (`tool_use`).
    const isToolCall = message.stop_reason === 'tool_use' || blocks.some((block) => (block as Record<string, unknown>).type === 'tool_use')
    return { role: 'assistant', id, texts, at: Number.isNaN(at) ? null : at, isToolCall }
  } catch {
    return null
  }
}

/**
 * The text of the last assistant response of a transcript, and nothing from before it. A response is written as several lines, one for each content block
 * (see the note above), and the lines of one response are together at the end, after the last line of the user (a prompt, or the result of a tool). So the
 * response is read backwards from the end of the transcript: the assistant lines up to the first line of the user, and of those only the ones that share the
 * last line's id (a line with no id stands alone, so lines that have none are never taken for one response). Its reply is the `text` blocks of that
 * response in order, never a `thinking` or `tool_use` block. Lines of other kinds (a summary, a system line) are passed over, a tool result is a line of the
 * user and is never read, and what the agent said in an earlier turn, or before a tool call of this one, is not part of the reply. Null when there is no
 * assistant line, no text in it, the last line is a line of the user (the turn goes on: the final response is not written yet), the response calls a tool
 * (it is not the turn's last), or (when `since` is given) the response is older than `since`: at the end of a turn the last line may not be written yet, and
 * then the last response with text is an earlier one, which is not what the agent said after the message arrived.
 */
export function lastAssistantText(path: string, since?: Date): string | null {
  const fd = openSync(path, 'r')
  let lines: string[]
  try {
    const size = fstatSync(fd).size
    const start = Math.max(0, size - TAIL_BYTES)
    const buffer = Buffer.alloc(size - start)
    readSync(fd, buffer, 0, buffer.length, start)
    const text = buffer.toString('utf8')
    lines = (start === 0 ? text : text.slice(text.indexOf('\n') + 1)).split('\n')
  } finally {
    closeSync(fd)
  }
  const response: Turn[] = []
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const turn = turnOf(lines[index] as string)
    if (turn === null) continue
    if (turn.role === 'user') {
      // A line of the user (a prompt, or the result of a tool) after the last response means the turn is not over: the final response is not written yet.
      if (response.length === 0) return null
      break
    }
    const last = response[0]
    if (last !== undefined && (turn.id === '' || turn.id !== last.id)) break
    response.unshift(turn)
  }
  const newest = response.at(-1)
  // A response that calls a tool is not the turn's last: the turn goes on after the tool, and what it said before the call is not its answer.
  if (response.some((one) => one.isToolCall)) return null
  if (newest === undefined || (since !== undefined && (newest.at === null || newest.at < since.getTime()))) return null
  const text = response.flatMap((one) => one.texts).join('\n\n').trim()
  return text === '' ? null : text
}
