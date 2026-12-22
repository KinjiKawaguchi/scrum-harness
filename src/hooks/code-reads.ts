/**
 * Whether code that an interpreter is given does nothing but read. The guard judges code that names one of its files by this: the code passes only when every call it makes is
 * one of a short list of calls that read (and the way it opens a file is a plain read), and not when it merely makes none of the calls the guard knows to write.
 */

/**
 * Calls and words that change, move, link or remove a file, start another program, or evaluate a text, in the code outside its strings (a name in a string is a value; what
 * calls it by a computed name makes a call that the list of words below refuses).
 */
const CHANGES_OR_RUNS =
  /writeFile|writeSync|appendFile|copyFile|rename|symlink|unlink|rmSync|\.write\b|write_text|write_bytes|shutil|replace|truncate|createWriteStream|writelines|\bdump\(|copy|move|\blink\b|chmod|chown|utimes|mkdir|\brm\b|remove|system|exec|spawn|popen|subprocess|eval|Function\(|__import__|import\(|fork|getattr|compile\(|openSync|O_WRONLY|O_RDWR|O_CREAT|O_APPEND|O_TRUNC/

/** What starts another program, wherever it stands in the code, a string included. */
const RUNS_ANYWHERE = /child_process|`|\$\(/

/** What the code of every language says that is not a name: words that shape it, and the names of what it reads with. */
const WORDS = new Set(
  [
    // the shape of the code
    'import from as for in if else elif not and or is None True False with lambda def return try except finally pass yield while break continue do end then nil self this class',
    'const let var function new typeof of null undefined true false catch my our local use strict',
    // reading, and what it reads
    'json JSON os sys re pathlib Path environ env path join basename dirname exists isfile isdir expanduser abspath argv ARGV ENV',
    'read readline readlines read_text read_bytes readFileSync readFile readdirSync listdir foreach each_line lines gets load loads dumps parse stringify get keys values items length len size',
    'file_get_contents json_decode json_encode is_file file_exists',
    'File Dir glob exist file',
    'str int float bool list dict set tuple sorted reversed enumerate zip map filter reduce sum min max any all range repr type isinstance',
    'print puts p pp printf echo cat head tail jq sort wc console log error warn process require fs',
    'format split strip rstrip lstrip startswith endswith lower upper encode decode toString String Number Object Array entries includes indexOf slice concat forEach some every find flat flatMap trim test match',
    'open close chomp encoding utf8 utf-8 mode',
    // the interpreters of a line that gives its code on its input
    'python python3 node nodejs ruby perl php deno bun',
  ]
    .join(' ')
    .split(' '),
)

/** The code without its string literals (a string is a value, not a call), with an empty one in its place, and without comments. Quotes are matched within a line. */
function withoutStrings(code: string): string {
  return code
    .split('\n')
    .map((line) => line.replace(/'(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*"/g, '""').replace(/(?:^|\s)(?:#|\/\/).*$/, ''))
    .join('\n')
}

/** The names the code makes itself: assigned, bound by `as`, `for`, `let`, `const`, `var`, `function`, `def`, `catch`, a lambda, an arrow function or a block. */
function definedIn(bare: string): ReadonlySet<string> {
  const names = new Set<string>()
  const take = (list: string | undefined): void => {
    for (const name of (list ?? '').split(/[\s,()*]+/)) if (name !== '') names.add(name)
  }
  for (const match of bare.matchAll(/([A-Za-z_$][\w$]*(?:\s*,\s*[A-Za-z_$][\w$]*)*)\s*(?:=(?!=|>)|:=|\+=)/g)) take(match[1])
  for (const match of bare.matchAll(/\b(?:as|let|const|var|function|def|catch)\s+\(?([\w$,\s]*)/g)) take(match[1])
  for (const match of bare.matchAll(/\bfor\s+\(?([\w$,\s()]*?)\s+(?:in|of)\b/g)) take(match[1])
  for (const match of bare.matchAll(/\blambda\s+([\w,\s*]*):/g)) take(match[1])
  for (const match of bare.matchAll(/([A-Za-z_$][\w$]*|\([\w$,\s]*\))\s*=>/g)) take(match[1])
  for (const match of bare.matchAll(/\|([\w,\s]*)\|/g)) take(match[1])
  return names
}

/** Whether every call the code makes is a call that reads: each name in it is a word of the list, a name the code makes itself, or a constant (all capitals), and nothing is called by an alias or by the result of a call. */
function usesOnlyReadingWords(code: string): boolean {
  const bare = withoutStrings(code)
  // A call through an expression (`f()()`, `o[k]()`) or a name that is an alias of `open` is not a call by name.
  if (/[)\]]\s*\(/.test(bare) || /\bopen\b(?!\s*\()/.test(bare)) return false
  const defined = definedIn(bare)
  for (const match of bare.matchAll(/(?<![\w$])[@%$&]?([A-Za-z_][\w$]*)/g)) {
    const name = match[1] as string
    const before = bare[(match.index ?? 0) - 1]
    const after = bare.slice((match.index ?? 0) + match[0].length)
    // A name the code made itself is not called: it can stand for anything the code was given, an alias of a call that writes.
    if (before !== '.' && !WORDS.has(name) && /^\s*\(/.test(after) && !match[0].startsWith('$')) return false
    if (WORDS.has(name) || defined.has(name) || /^[A-Z][A-Z0-9_]*$/.test(name)) continue
    // A name after a dot that is not called is a key of what was read, which anything can be called.
    const isCalled = /^\s*\(/.test(after) || /^\s+(?:""|[\w$@%&-])/.test(after)
    if (before === '.' && !isCalled) continue
    if (match[0].startsWith('$') || match[0].startsWith('@')) continue
    return false
  }
  return true
}

/** Whether every `open(` of the code opens for reading: the mode is not there, or is a plain `r`, `rb` or `rt` written out. */
function opensOnlyToRead(code: string): boolean {
  for (const start of code.matchAll(/(?<![\w$])open\(/g)) {
    const from = (start.index ?? 0) + start[0].length
    let depth = 1
    let at = from
    const args: string[] = []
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
    args.push(code.slice(argument, at - 1).trim())
    // `open(path, mode)`, and for a method (`Path(p).open(mode)`) the mode is the first argument.
    const isMethod = code[(start.index ?? 0) - 1] === '.'
    const modeAt = isMethod ? 0 : 1
    const mode = args.find((one, index) => index === modeAt && one !== '' && !/^\w+\s*=/.test(one)) ?? args.find((one) => /^mode\s*=/.test(one))?.replace(/^mode\s*=\s*/, '')
    if (mode !== undefined && !/^(['"])[rbt<]*\1$/.test(mode)) return false
  }
  return true
}

/** Whether the code does nothing but read: it changes or runs nothing the guard knows of, opens a file only to read it, and makes no call but the calls that read. */
export function isMerelyRead(code: string, isCommandLine = false): boolean {
  // The code of a command line may stand in a quoted word of the shell (`echo "..." | node`), so what is changed or run is looked for in all of it, strings included.
  const outsideStrings = isCommandLine ? code : withoutStrings(code)
  return !RUNS_ANYWHERE.test(code) && !CHANGES_OR_RUNS.test(outsideStrings) && opensOnlyToRead(code) && usesOnlyReadingWords(code)
}
