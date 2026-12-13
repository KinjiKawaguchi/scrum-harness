/**
 * An error's text cut to `max` characters for one line of output. A long text keeps its start and its end: a failing program's own words come last,
 * after the command line that was run, so cutting only the end would drop them.
 */
export function shortError(error: unknown, max = 300): string {
  const text = error instanceof Error ? error.message : String(error)
  if (text.length <= max) return text
  const head = Math.floor(max / 3)
  return `${text.slice(0, head)} ... ${text.slice(text.length - (max - head))}`
}
