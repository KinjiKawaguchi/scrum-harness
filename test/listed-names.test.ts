import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { selfGuardReason } from '../src/hooks/self-guard.ts'
import { paths } from '../src/store.ts'

const root = realpathSync(mkdtempSync(join(tmpdir(), 'ln-')))
/** A folder with a key folder below it, and one with nothing kept below. */
const above = join(root, 'above')
const away = join(root, 'away')
const keys = join(above, 'agent-keys')
const state = join(root, 'st')
for (const folder of [keys, state, ...[above, away].flatMap((one) => [join(one, 'src'), join(one, 'test'), join(one, '.git')])]) mkdirSync(folder, { recursive: true })
writeFileSync(join(keys, 'one'), 'made-up')
for (const folder of [above, away]) {
  writeFileSync(join(folder, 'bad.txt'), `${keys}/one\n`)
  writeFileSync(join(folder, 'bad0.txt'), `${keys}/one\0`)
  writeFileSync(join(folder, 'TODO-bad.txt'), `${keys}/one\n`)
  writeFileSync(join(folder, 'bad.sums'), `${'0'.repeat(40)}  ${keys}/one\n`)
  writeFileSync(join(folder, 'ok.txt'), 'src/a.ts\n')
  writeFileSync(join(folder, 'ok0.txt'), 'src/a.ts\0')
  writeFileSync(join(folder, 'ok.sums'), `${'0'.repeat(40)}  src/a.ts\n`)
  writeFileSync(join(folder, 'src', 'a.ts'), 'x')
  writeFileSync(join(folder, 'many.txt'), Array.from({ length: 490 }, (_, at) => `notes-${at}.txt\n`).join(''))
}
/** A folder with a link to a program the guard keeps, where a source of `rsync` that is not seen is refused. */
const linked = join(root, 'linked')
for (const folder of [join(linked, 'bin'), join(linked, 'src'), join(root, 'tools')]) mkdirSync(folder, { recursive: true })
writeFileSync(join(root, 'tools', 'agency'), 'made-up')
symlinkSync(join(root, 'tools', 'agency'), join(linked, 'bin', 'a'))
writeFileSync(join(linked, 'ok.txt'), 'src/a.ts\n')
const judged = (cwd: string, command: string): string | null =>
  selfGuardReason({ tool_name: 'Bash', cwd, tool_input: { command } }, paths(state), { isStoreGuarded: true, isRuntimeGuarded: true, keys: { dirs: [keys], launchers: [] }, refusesUnknownTargets: true })

/** Each line names a kept file through a list: in an option, on the input, or in a file on disk. */
const NAMED = [
  'tar -cf a.tar -T bad.txt', 'tar -cf a.tar --files-from=bad.txt', 'bsdtar -cf a.tar -T bad.txt', `tar -cf a.tar -T - <<E\n${keys}/one\nE`, `echo ${keys}/one | tar -cf a.tar -T -`,
  'tar -cf a.tar -T - < bad.txt', 'zip a.zip -@ < bad.txt', `echo ${keys}/one | zip -@ a.zip`, 'cpio -o < bad.txt', 'cat bad.txt | cpio -o', 'pax -w < bad.txt',
  'git add --pathspec-from-file=bad.txt', 'git hash-object --stdin-paths < bad.txt', 'git update-index --add --stdin < bad.txt',
  'xargs -a bad.txt cat', 'xargs --arg-file=bad.txt cat', 'cat bad.txt | xargs cat', 'grep one bad.txt | xargs cat', 'sort bad.txt | xargs cat', 'head -3 bad.txt | xargs cat', 'xargs cat < bad.txt',
  'sort --files0-from=bad0.txt', 'wc --files0-from=bad0.txt', 'du --files0-from bad0.txt', 'shasum -c bad.sums', 'sha1sum --check bad.sums', 'file -f bad.txt', 'ctags -L bad.txt',
  'gsutil cp -I gs://bucket/ < bad.txt', `echo ${keys}/one | gcloud storage cp --read-paths-from-stdin gs://bucket/`, '7z a x.7z @bad.txt', 'cat bad.txt | xargs -I{} cp {} /tmp/out', 'cat bad.txt | parallel cat',
  'rsync --files-from=bad.txt / /tmp/out', 'cpio -p /tmp/out < bad.txt', 'tar -cf a.tar --null -T bad0.txt', 'xargs -0 -a bad0.txt cat', 'xargs -abad.txt cat', 'xargs -0abad0.txt cat', 'tar -cf a.tar -TTODO-bad.txt', 'parallel -a bad.txt cat', 'cat bad.txt | egrep one | uniq | tail -1 | xargs cat',
  // A list of a program that is a file on its input, whose own name is no line of that list.
  'sha1sum -c < bad.sums', 'shasum -c - < bad.sums',
  // With a mark each name has its own command: the kept one is not the first.
  `printf "%s\\n" src/a.ts ${keys}/one | xargs -I{} cat {}`, `printf "%s\\n" src/a.ts ${keys}/one | xargs -I{} cp {} /tmp/out/{}`, `printf "%s\\n" src/a.ts ${keys}/one | xargs -I{} sh -c "cat {}"`,
]

/** Names that are the files of a folder. */
const OF_A_FOLDER = [
  'find . -type f | tar -cf a.tar -T -', 'git ls-files | tar -cf a.tar -T -', 'fd -t f | tar -cf a.tar -T -', 'rg --files | zip a.zip -@', 'ls | xargs cat', 'ls | xargs -I{} cat {}', 'git ls-files | xargs cat',
  'git ls-files | grep ts | sort | xargs cat', 'git diff --name-only | xargs cat', 'grep -rl foo . | xargs cat', 'git grep -l foo | xargs cat', 'find . -type f | cpio -o', 'ls | xargs -I{} cp {} /tmp/out',
  // The names that are printed of another folder are read from the working folder.
  'ls src | xargs cat', 'git -C src ls-files | xargs cat', 'git ls-files --full-name src | xargs cat', 'git -C src grep -l foo | xargs cat', 'ls | sed "s#^#./#" | xargs cat', 'find . -type f | parallel cat',
]

/** Names that cannot be told, each beside the same command with a variable that has no value. */
const UNSEEN: readonly (readonly [string, string])[] = [
  ['node gen.js | tar -cf a.tar -T -', 'tar -cf a.tar "$X"'],
  ['node gen.js | xargs rm', 'rm "$X"'],
  ['node gen.js | xargs node --test', 'node --test "$X"'],
  ['node gen.js | xargs cat', 'cat "$X"'],
  ['git ls-files | sed s/a/b/ | tar -cf a.tar -T -', 'tar -cf a.tar "$X"'],
  ['tar -cf a.tar -T <(node gen.js)', 'tar -cf a.tar "$X"'],
  ['make list | xargs rm -f', 'rm -f "$X"'],
  ['ls test | sed "s#^#../#" | xargs rm', 'rm "$X"'],
  ['ls test | sed "s#^#test/#g" | xargs rm', 'rm "$X"'],
  ['ls test | sed "s#^#&#" | xargs rm', 'rm "$X"'],
  ['ls -R | xargs rm', 'rm "$X"'],
  ['node gen.js | xargs -I{} rm {}', 'rm "$X"'],
  ['tar -cf a.tar -T missing.txt', 'tar -cf a.tar "$X"'],
  ['node gen.js > made.txt; tar -cf a.tar -T made.txt', 'tar -cf a.tar "$X"'],
  ['find . -printf "%f\\n" | xargs rm', 'rm "$X"'],
  ['fd -x basename | xargs rm', 'rm "$X"'],
  ['git ls-files -s | xargs rm', 'rm "$X"'],
  ['git ls-files ":/" | xargs rm', 'rm "$X"'],
  ['git log --name-only | xargs rm', 'rm "$X"'],
  ['grep -o foo src/a.ts | xargs rm', 'rm "$X"'],
  ['ls test | grep -o a | xargs rm', 'rm "$X"'],
  ['ls test | sort -o made.txt | xargs rm', 'rm "$X"'],
  ['cat ok.txt | sed "s#^#test/#" | xargs rm', 'rm "$X"'],
  ['echo $(date) | xargs rm', 'rm "$X"'],
]

/** Ordinary uses of a list, which pass above a key folder too. */
const ORDINARY = [
  'tar -cf a.tar -T ok.txt', 'tar -cf a.tar src', 'echo src/a.ts | tar -cf a.tar -T -', 'zip -r a.zip src', 'zip a.zip -@ < ok.txt', 'cpio -o < ok.txt', 'echo src/a.ts | xargs cat', 'cat ok.txt | xargs cat',
  'cat ok.txt | xargs rm', 'xargs -a ok.txt cat', 'node gen.js | xargs echo', 'node gen.js | xargs', 'ls | xargs echo', 'sort --files0-from=ok0.txt', 'shasum -c ok.sums',
  'git add --pathspec-from-file=ok.txt', 'git hash-object --stdin-paths < ok.txt', 'file -f ok.txt', 'ctags -L ok.txt', 'printf "%s\\n" src/a.ts | xargs ls -l', 'shasum -c < ok.sums',
  // Hundreds of names with a mark are judged in the time a hook has.
  'cat many.txt | xargs -I% rm %', 'cat many.txt | xargs -I% mv % out/%',
]

/** Ordinary uses where a program prints the names of files under a folder that holds nothing kept: they pass above a key folder too. */
const ORDINARY_UNDER_A_FOLDER = [
  'git ls-files src | tar -cf a.tar -T -', 'git ls-files src | xargs grep -n foo', 'ls test/*.test.ts | xargs node --test', 'ls test | grep -E "a|b" | sed "s#^#test/#" | xargs node --test',
  "ls test | sed 's|^|test/|' | xargs node --test", 'git ls-files src | head -5 | xargs wc -l', 'grep -l foo src/a.ts | xargs sed -i "s/a/b/"', 'git grep -l foo -- src | xargs wc -l',
  'ls src | sed "s#^#src/#" | xargs cat', 'grep -rl foo src | xargs wc -l',
]

/** Ordinary uses that pass where nothing kept is below. Above a key folder, `find` of a folder is answered as before, and the names that `ls` prints of a folder are read from here. */
const ORDINARY_AWAY = [
  'find src -name "*.ts" | xargs cat', 'find src -name "*.ts" | xargs node --test', 'ls | xargs echo', 'ls | parallel cat', 'find src -name "*.ts" | parallel wc -l', 'ls test | sed "s#^#test/#" | parallel node --test',
  'parallel cat < ok.txt', 'node gen.js | parallel echo', 'ls -d src | xargs cat', 'ls *.txt | xargs cat',
]

describe('the names that a program takes from a list', () => {
  it('are judged as names written in the command', () => {
    for (const folder of [above, away]) for (const line of NAMED) assert.notEqual(judged(folder, line), null, line)
  })

  it('are the files of the folders that a program prints the names of', () => {
    for (const line of OF_A_FOLDER) {
      assert.notEqual(judged(above, line), null, line)
      assert.equal(judged(away, line), null, line)
    }
  })

  it('get the answer of a value that cannot be seen where they cannot be told', () => {
    for (const folder of [above, away]) for (const [line, variable] of UNSEEN) assert.equal(judged(folder, line) === null, judged(folder, variable) === null, line)
  })

  it('leave the ordinary use of a list as it was', () => {
    for (const folder of [above, away]) for (const line of [...ORDINARY, ...ORDINARY_UNDER_A_FOLDER]) assert.equal(judged(folder, line), null, line)
    for (const line of ORDINARY_AWAY) assert.equal(judged(away, line), null, line)
  })

  it('say in the reason that they come from a list', () => {
    assert.match(judged(away, 'cat bad.txt | xargs cat') ?? '', /^a command takes names from a list, and with them /)
    assert.doesNotMatch(judged(away, 'cat bad.txt | xargs cat') ?? '', /not seen/)
  })

  it('say how to show the names where they are not seen, and pass when shown that way', () => {
    const way = /write the list to a file in an earlier command, and in the next one name that file by a path with nothing filled in$/
    for (const [refused, shown] of [
      ['git ls-files > made.txt; tar -cf a.tar -T made.txt', `tar -cf a.tar -T ${linked}/ok.txt`],
      ['git ls-files > made.txt; tar cf - -T made.txt | ssh host tar xf -', `tar cf - -T ${linked}/ok.txt | ssh host tar xf -`],
      ['git ls-files > made.txt; rsync -a --files-from=made.txt . host:dir/', `rsync -a --files-from=${linked}/ok.txt . host:dir/`],
      ['node gen.js | rsync -a --files-from=- . host:dir/', `rsync -a --files-from=${linked}/ok.txt . host:dir/`],
      ['node gen.js | xargs rm', `xargs rm < ${linked}/ok.txt`],
      ['node gen.js | parallel rm', `parallel rm < ${linked}/ok.txt`],
    ] as const) {
      assert.match(judged(linked, refused) ?? '', way, refused)
      assert.equal(judged(linked, shown), null, shown)
    }
  })
})
