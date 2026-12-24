type Arguments = { readonly args: readonly string[]; readonly end: number }

/** The arguments of the call whose first argument starts at `from`, parted at the commas that stand in no string and no bracket, and where the call ends. */
export function argumentsFrom(code: string, from: number): Arguments {
  const args: string[] = []
  let depth = 1
  let at = from
  let argument = from
  let quote = ''
  for (; at < code.length && depth > 0; at += 1) {
    const char = code[at] as string
    if (quote !== '') {
      if (char === '\\') at += 1
      else if (char === quote) quote = ''
    } else if (char === '"' || char === "'") quote = char
    else if (char === '(' || char === '[' || char === '{') depth += 1
    else if (char === ')' || char === ']' || char === '}') depth -= 1
    else if (char === ',' && depth === 1) {
      args.push(code.slice(argument, at).trim())
      argument = at + 1
    }
  }
  return { args: [...args, code.slice(argument, at - 1).trim()], end: at }
}

/** The most characters that are read for the calls of one name: calls in calls are read once for each that holds them, so that the time would grow with the square of their number. */
const MOST_READ = 2_000_000

/** The arguments of each call whose first argument starts at one of the places, and where it ends; or null where that is more to read than there is time for. */
export function argumentsOfEach(code: string, places: readonly number[]): readonly Arguments[] | null {
  const found: Arguments[] = []
  let read = 0
  for (const from of places) {
    const one = argumentsFrom(code, from)
    read += one.end - from
    if (read > MOST_READ) return null
    found.push(one)
  }
  return found
}
