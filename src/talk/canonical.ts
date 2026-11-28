/**
 * The canonical JSON that Agency signs: object keys sorted by their UTF-8 bytes, no white space, strings escaped as standard JSON (non-ASCII written as
 * UTF-8), integers only, and an object field whose value is null left out. A value that has no canonical text (a fraction, a lone surrogate, a type JSON
 * does not have) throws, so nothing is ever checked against a text that is not the one the writer signed.
 */

const compareBytes = (a: string, b: string): number => Buffer.compare(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'))

const hasLoneSurrogate = (text: string): boolean => !text.isWellFormed()

function canonicalString(text: string): string {
  if (hasLoneSurrogate(text)) throw new Error('a string holds a lone surrogate')
  return JSON.stringify(text)
}

export function canonicalJson(value: unknown): string {
  if (value === null) return 'null'
  if (typeof value === 'string') return canonicalString(value)
  if (typeof value === 'boolean') return value ? 'true' : 'false'
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value)) throw new Error('a number is not an integer')
    return String(value)
  }
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`
  if (typeof value === 'object') {
    const fields = Object.entries(value as Record<string, unknown>)
      .filter(([, field]) => field !== null && field !== undefined)
      .toSorted(([a], [b]) => compareBytes(a, b))
    return `{${fields.map(([key, field]) => `${canonicalString(key)}:${canonicalJson(field)}`).join(',')}}`
  }
  throw new Error('a value has no canonical text')
}
