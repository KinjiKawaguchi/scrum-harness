import { isBuiltin } from 'node:module'
import { argumentsOfEach } from './call-arguments.ts'

/**
 * Where code of node can take a function from that writes a file under any name: a module, the process, what a function is made by, the object of the whole program. Code that only reads takes
 * from them what is listed here, by its name.
 */

/** The modules of node that code which only reads may take: what it does with the one of files is judged by itself (`worked-out-names.ts`). */
const MODULES = new Set('fs fs/promises path path/posix os url util'.split(' '))
/** What code reads of the process. */
const PROCESS = String.raw`(?:env|argv0?|std(?:in|out|err)|exit(?:Code)?|cwd|platform|arch|versions?|p?pid|execPath|title|uptime|hrtime|memoryUsage)\b`
const OTHER_PROCESS = new RegExp(String.raw`(?<![\w$.])process\b(?!\s*\??\.\s*${PROCESS})`)
/** The parts of the process that are taken out of it by their own names. */
const PROCESS_TAKEN = new RegExp(String.raw`\{(?:\s*${PROCESS}\s*,?)+\}\s*=\s*process\b(?!\s*\??[.[(])`, 'g')

const OTHER_SOURCES = [
  // The object of the whole program, and one whose parts are names (`with`).
  /(?<![\w$.])this\b/, /(?<![\w$.])with\s*\(/,
  /(?<![\w$.])(?:global|globalThis|window|self|Deno|Bun)\b(?!(?<=[{,]\s*\w+)\s*:)/, /\.\s*(?:Deno|Bun)\b/,
  // The module that the code is, whose own parts load others.
  /(?<![\w$.])module\b(?!\s*(?:\.\s*(?!require\b|parent\b|children\b)\w|=(?!=)|\)\s*=>|:))/,
  // What makes a function of a text, and what an object is made after.
  /\bconstructor\b|\b__proto__\b/,
  // The function that loads a module, handed on, and the other one that does.
  /(?<![\w$.])require\b(?!\s*\()/, /\bimport\s*\(/,
  // A call of what a call or an expression gives, which has no name.
  /\?\.\s*\(/, /\}\s*\(/,
  // A part of a module by a text, in an import.
  /\bimport\b[^;(){}]*\{[^{}]*""\s*as\b/,
]
/** The same names as a text, by which a part of an object is taken. */
const NAMED_BY_TEXT = /(["'])(?:constructor|__proto__)\1/

/** Whether a module, by the text that names it, is one of node's own that can do more than read. A package or a file of the disk is a script by another name. */
const isOtherModule = (name: string): boolean => {
  const own = name.replace(/^node:/, '')
  return !MODULES.has(own) && (name.includes(':') || isBuiltin(own) || own === 'bun')
}

/** A file of data by its path, put together from what does not choose between two. */
const DATA_FILE = /^[^?|&=]*\.json["']\s*\)*$/
const ONE_TEXT = /^(["'])([^"'\\]*)\1$/

/** Whether a module is loaded by anything but its name, or the path of a file of data. */
function loadsOtherwise(plain: string): boolean {
  const places = [...plain.matchAll(/(?<![\w$.])require\s*\(/g)].map((one) => one.index + one[0].length)
  const imported = [...plain.matchAll(/(?<![\w$.])(?:from|import)\s*(["'])([^"']*)\1/g)].map((one) => one[2] as string)
  const loaded = argumentsOfEach(plain, places)
  return imported.some(isOtherModule) || loaded === null || loaded.some(({ args }) => {
    const [file = ''] = args
    const name = ONE_TEXT.exec(file)?.[2]
    return args.length !== 1 || (name === undefined ? !DATA_FILE.test(file) : isOtherModule(name))
  })
}

/** Whether code of node takes anything from where a function that writes can come from, but what is known to read. `plain`: the code without its comments. `bare`: without its texts too. */
export const takesFromOtherSources = (plain: string, bare: string): boolean =>
  OTHER_SOURCES.some((way) => way.test(bare)) || OTHER_PROCESS.test(bare.replace(PROCESS_TAKEN, '')) || NAMED_BY_TEXT.test(plain) || loadsOtherwise(plain)
