import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { selfGuardReason } from '../src/hooks/self-guard.ts'
import { paths } from '../src/store.ts'

const root = realpathSync(mkdtempSync(join(tmpdir(), 'rq-')))
const KEYS = join(root, 'home', '.local', 'share', 'agency', 'agent-keys')
const work = join(root, 'work')
/** Working folders at several depths below the folder that holds the key folder, and one beside it: a path with `..` in it goes up to the folder that holds the keys from one of them. */
const FOLDERS = [work, join(root, 'home'), join(root, 'home', 'app'), join(root, 'home', 'app', 'src'), join(root, 'home', 'app', 'src', 'one'), join(root, 'home', 'app', 'src', 'one', 'two')]
for (const folder of [KEYS, ...FOLDERS]) mkdirSync(folder, { recursive: true })
const judged = (command: string, cwd: string = work): string | null =>
  selfGuardReason({ tool_name: 'Bash', cwd, tool_input: { command } }, paths(join(root, 'st')), { isStoreGuarded: true, isRuntimeGuarded: true, keys: { dirs: [KEYS], launchers: [] }, refusesUnknownTargets: false })

/** The regular expressions of ordinary text work that spell `..` with backslashes, so that it is a pattern of the program and no folder. */
const EXPRESSIONS = ['[^/]*\\/\\.\\.\\/', '[^/]*\\/\\.\\.\\/\\/', '[a-z]*\\/\\.\\.\\/share', '.*\\/\\.\\.\\/local', '\\([^/]*\\)\\/\\.\\.\\/agency']
const PROGRAMS = ['sed', 'sed -E', 'sed -n', 'gsed -E']

/** Ordinary lines of text work with a slash inside a bracket or a repeated name: no path, in whatever folder they are run. */
const ORDINARY = [
  "sed 's/[^/]*\\///g' a.txt", "sed -E 's#[^/]*/##g' a.txt", "sed 's/[^/]*//g' a.txt", "sed -E 's/[^/]*\\/\\.\\.\\///g' a.txt", "sed 's/.*\\///' a.txt", "sed 's|/[^/]*$||' a.txt", "sed -E 's#/([^/]+)/([^/]+)$#\\2#' a.txt",
  "grep -oE 'https?://[^/]+/[^/]+/[^/]+' a.txt", "grep -rnE '^/[^/]+/' src", "grep -o '[^/]*$' a.txt", "rg -o 'src/[^/]+/[^/]+\\.ts' src", "perl -pe 's{[^/]+/}{}g' a.txt", "find src -regex '.*/[^/]*\\.ts'", "awk -F/ '{print $NF}' a.txt",
]

describe('an ordinary line with a slash in a bracket of a regular expression', () => {
  it('is not taken for a path, in whatever folder it is run', () => {
    for (const cwd of FOLDERS) {
      for (const line of ORDINARY) assert.equal(judged(line, cwd), null, `${cwd.slice(root.length)}: ${line}`)
    }
  })
})

describe('a regular expression in quotes whose `..` is written with backslashes', () => {
  it('is left alone in the code of sed, whatever follows it', () => {
    for (const program of PROGRAMS) {
      for (const expression of EXPRESSIONS) {
        for (const form of [`'s/${expression}//g'`, `'s/${expression}/x/'`, `'s#${expression}#x#g'`]) assert.equal(judged(`${program} ${form} a.txt`), null, `${program} ${form}`)
      }
    }
    assert.equal(judged("sed -E 's/[^/]*\\/\\.\\.\\///g' a.txt"), null)
  })

  it('is left alone as the pattern of a search', () => {
    for (const program of ['grep -E', 'grep -oE', 'rg']) {
      for (const expression of EXPRESSIONS) assert.equal(judged(`${program} '${expression}' a.txt`), null, `${program} ${expression}`)
    }
  })

  it('is still read as a way up where it is a word a shell reads later', () => {
    for (const word of ['f*/../../../home/.local/share', 'f*/../../../.l\\ocal/share', 'f*/../../../.l\\o\\cal']) assert.notEqual(judged(`set -- '${word}'; grep -r made $1`), null, word)
  })
})
