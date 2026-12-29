import type { Language } from './opens-otherwise.ts'

/**
 * Calls that do not look like one: without parentheses, by a text that holds the name, or by a name that an import brings without saying it. `code-reads.ts` judges a name that has
 * parentheses behind it; a name that the code also uses for something else would pass there.
 */

/** A method of ruby with an argument behind it: a text right behind the name, or a sign that belongs to what follows it. */
const RUBY_ARGUMENT = /(?:\.|::)[ \t]*([A-Za-z_]\w*[?!]?)(?=[ \t]*"|[$@]|:["\w]|[ \t]+(?:[\w$@[%]|:["\w]|\?\w(?!\w)|[*&](?![\s*&=])|[-+!~](?![\s=~])))/g
/** What `reduce` of ruby is given: a first value, a sign, or both. It calls a method by the text it is given. */
const RUBY_REDUCE = /\breduce\b(?!\s*(?:\{|do\b|\(\s*(?:[\d.]+|\{\s*\}|\[\s*\]|"")?\s*\)|\(\s*(?:(?:[\d.]+|\{\s*\}|\[\s*\]|"")\s*,\s*)?:[^\w\s"()]+\s*\)))/
/** A path of ruby that is written out: one that starts with a bar is a program. */
const RUBY_PATH = String.raw`\(\s*(["'])[^|"'#\\\s][^"'\\]*\1\s*[,)]`
const RUBY_OPENS = [new RegExp(String.raw`(?<![\w$.:])open\b(?!\s*${RUBY_PATH})`), new RegExp(String.raw`(?<![\w$])IO\b(?!\s*(?:\.|::)\s*\w+\s*${RUBY_PATH})`)]

/** A word of perl without a sign, and what may stand behind one that is no call: it is a key there. */
const PERL_WORD = /(?<![\w$@%&])(?<!->\s?)([A-Za-z_]\w*)(?!\w)(?!\s*(?:=>|\}))/g
const IS_CONSTANT = /^[A-Z][A-Z0-9_]*$/

/** A function of R by a text, or taken out of a list. */
const R_CALLS = [/["']\s*\(/, /[$@]\s*[A-Za-z.][\w.]*\s*\(/]

const PYTHON_ALL = /\bimport\s*\*/

/** Whether code calls anything in a way that shows no call. `plain`: the code without its comments. `bare`: without its texts too. `words`: the names of what reads. */
export function callsUnseen(plain: string, bare: string, languages: ReadonlySet<Language | undefined>, words: ReadonlySet<string>): boolean {
  return (
    (languages.has('python') && PYTHON_ALL.test(bare)) ||
    (languages.has('ruby') &&
      (RUBY_REDUCE.test(bare) ||
        RUBY_OPENS.some((way) => way.test(plain)) ||
        [...bare.matchAll(RUBY_ARGUMENT)].some((one) => !words.has(one[1] as string)))) ||
    (languages.has('perl') && [...bare.matchAll(PERL_WORD)].some(([, name = '']) => !words.has(name) && !IS_CONSTANT.test(name))) ||
    (languages.has('R') && R_CALLS.some((way) => way.test(bare)))
  )
}
