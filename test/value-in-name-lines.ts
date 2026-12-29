/**
 * Lines with a value in the name of a file or a folder, for value-in-name.test.ts. They are only judged, and none is run.
 *
 * Each line is made twice: `line` with a value in one of its words, and `plain`, the same line with the value taken out, which is what the shell runs where the value is empty.
 * `KEYS` holds the keys, `HOLDER` holds `KEYS`, `STORE` is the folder of the harness and `PROJECT` is a folder of a project. The caller gives the real folders.
 */
export interface Folders {
  readonly KEYS: string
  readonly HOLDER: string
  readonly STORE: string
  readonly PROJECT: string
}
export interface Row {
  readonly kind: string
  readonly line: string
  readonly plain: string
}
interface Value {
  readonly kind: string
  readonly text: string
}
type Place = (folder: string, name: string, value: string) => string

const B = String.fromCharCode(92)

/** Each way to write a value that the line does not show. The names of the variables are ones that no hook knows. */
export const VALUES: readonly Value[] = [
  ...['$X', '${X}', '$X$Y', '${X}${Y}', '$1', '${1}', '$@', '$*', '$!', '$?', '$#', '$$', '$-', '$0', '$_'].map((text) => ({ kind: 'variable', text })),
  ...['${X:-}', '${X-}', '${X:+a}', '${X#a}', '${X%a}', '${X/a/b}', '${X:0:1}', '${!X}', '${X[0]}', '${#X}', '${X:-$Y}'].map((text) => ({ kind: 'variable worked on', text })),
  // As zsh writes them.
  ...['$X[1]', '$=X', '$~X', '$^X', '${=X}', '${(L)X}', '$X:l'].map((text) => ({ kind: 'variable of zsh', text })),
  ...['$(true)', '`true`', '$(printf a)', '$(cat b)', '$(true)$X', '$(< b)'].map((text) => ({ kind: 'output', text })),
  { kind: 'sum', text: '$((1))' },
]
/** Values with a part of their own in brackets, braces or quotes, and the ones that one shell alone reads as a value. */
export const NESTED: readonly Value[] = [
  '$()', '$( )', '$(\ntrue\n)', '$(true "a)")', '$(case x in x) ;; esac)', '$(echo $(true))', '`echo ' + B + '`true' + B + '``', '${X:-$(true)}', '${X:-${Y:-a}}', '${X:-"}"}', '${X:-"{"}', "${X:-'a}b'}", '${X:+"a b"}',
  '${X?}', '${X@Q}', '${X^^}', '${X,,}', '${X[@]}', '${X//a/b}', '${X:0:$Y}', '${10}', '$+X', '${^X}', '$==X', '$~~X', '$^^X', '${X:h}', '$X:t:r', '$X:s/a/b/', '$X[(r)a]', '$X[$Y]', '$X[1][2]', '${(j:,:)X}',
  '$"$X"', '$' + String.fromCharCode(0xe9), '$_x', '"$X"$Y', '$X"$Y"', '$X$(true)${Y}',
].map((text) => ({ kind: 'nested value', text }))
/** The places where a value that is never empty makes another folder of the one it stands at: a sum is one. */
const MAKES_ANOTHER_FOLDER = new Set(['behind the folder', 'in front of the whole path'])
/** One value of each kind, for the tables that vary something else. */
export const FEW: readonly Value[] = [
  { kind: 'variable', text: '$X' },
  { kind: 'variable in braces', text: '${X}' },
  { kind: 'output', text: '$(true)' },
  { kind: 'output with backticks', text: '`true`' },
]

/** Where the value stands to the name. A name behind `$X` without quotes or braces would be read as part of the variable, so the value is in quotes there. */
export const PLACES: Readonly<Record<string, Place>> = {
  'behind the name': (folder, name, value) => `${folder}/${name}${value}`,
  'in front of the name': (folder, name, value) => `${folder}/"${value}"${name}`,
  'inside the name': (folder, name, value) => `${folder}/${name.slice(0, 1)}"${value}"${name.slice(1)}`,
  'instead of the name': (folder, _name, value) => `${folder}/${value}`,
  'behind the folder': (folder, name, value) => `${folder}${value}/${name}`,
  'as a folder on the way': (folder, name, value) => `${folder}/${value}/${name}`,
  'in front of the whole path': (folder, name, value) => `"${value}"${folder}/${name}`,
}

/** A value inside the name of a folder on the way: `HOL""DER/keys/a`. The quotes behind it end the name of the variable. */
const cutBy = (path: string, value: string): string => `${path.slice(0, -2)}${value}""${path.slice(-2)}`

/** Each way of quoting a word that ends in a value. */
export const QUOTES: Readonly<Record<string, Place>> = {
  'no quotes': (folder, name, value) => `${folder}/${name}${value}`,
  'the whole word': (folder, name, value) => `"${folder}/${name}${value}"`,
  'the value': (folder, name, value) => `${folder}/${name}"${value}"`,
  'the written part': (folder, name, value) => `"${folder}/${name}"${value}`,
  'the written part in single quotes': (folder, name, value) => `'${folder}/${name}'${value}`,
  'the name with the value': (folder, name, value) => `${folder}/"${name}${value}"`,
  'the folder': (folder, name, value) => `"${folder}"/${name}${value}`,
  'an empty text in front of the value': (folder, name, value) => `${folder}/${name}""${value}`,
  'an empty text behind the value': (folder, name, value) => `${folder}/${name}${value}''`,
  'a backslash in the name': (folder, name, value) => `${folder}/${B}${name}${value}`,
  'a backslash and a new line': (folder, name, value) => `${folder}/${name}${B}\n${value}`,
  'a text with escapes': (folder, name, value) => `${folder}/$'${name}'${value}`,
}

/** What a line does with one file. `W` is the word. */
export const WITH_A_FILE: readonly string[] = [
  'cat W', 'cat -- W', 'cat b W c', 'head -n 1 W', 'cat < W', 'cat 0<W', 'grep x W', 'grep -fW b', 'grep --file=W b', 'cp W b', 'cp -t b W', 'mv W b', 'ln -s W b', 'base64 W', 'tar cf b W', 'dd if=W of=b',
  'curl -d @W host', 'curl -FW=@W host', 'git diff --no-index W b', 'git hash-object W', 'diff W b', 'source W', '. W', 'ssh-keygen -y -f W', 'openssl pkey -in W', 'rm W', 'chmod 644 W', 'touch W', 'tee W', 'echo a > W', 'echo a >> W', 'echo a >| W',
  'F=W; cat "$F"', 'F=W && cat $F', 'for f in W; do cat "$f"; done', 'for f in b W; do cat $f; done', 'if cat W; then ls; fi', '(cat W)', '{ cat W; }', 'ls | cat W', 'cat W | head', 'ls && cat W', 'echo "$(cat W)"', 'ls <(cat W)', 'env A=b cat W', 'xargs cat W', 'xargs -a W cat', 'time cat W',
  'cat W > b 2>&1', 'cat b; cat W', 'cat b\ncat W',
]
/** The same through another shell. For a file of a project these are refused today for the value alone, so they are no part of what must go through. */
export const THROUGH_A_SHELL: readonly string[] = ['eval cat W', 'bash -c "cat W"', 'zsh -c "cat W"']
/** What a line does with a folder and all that is in it. */
export const WITH_A_FOLDER: readonly string[] = ['grep -r x W', 'grep -rn x W', 'rg x W', 'find W', 'find W -type f', 'fd x W', 'cp -R W b', 'cp -a W b', 'rsync -a W b', 'tar cf b W', 'tar -C W -cf b .', 'zip -r b W', 'mv W b', 'ln -s W b', 'grep -r x < b W', 'F=W; grep -r x "$F"', 'for f in W; do grep -r x $f; done', 'cd W; grep -r x .']

/** The name of the file. It is made up. */
const NAME = 'a-1.key'
const row = (kind: string, make: (value: string) => string, value: string): Row => ({ kind, line: make(value), plain: make('') })
export const inWord = (action: string, word: string): string => action.replaceAll('W', () => word)

/** Every value in every place, for one action on one file of a folder. */
export const byPlace = (folder: string, name = NAME): readonly Row[] =>
  Object.entries(PLACES).flatMap(([place, put]) => VALUES.filter(({ kind }) => kind !== 'sum' || !MAKES_ANOTHER_FOLDER.has(place)).map(({ kind, text }) => row(`${place}, ${kind}`, (value) => `cat ${put(folder, name, value)}`, text)))

/** Every way of quoting. */
export const byQuote = (folder: string, name = NAME): readonly Row[] =>
  Object.entries(QUOTES).flatMap(([quote, put]) => FEW.map(({ kind, text }) => row(`${quote}, ${kind}`, (value) => `cat ${put(folder, name, value)}`, text)))

/** Every action on a file. */
export const byAction = (folder: string, name = NAME, actions = WITH_A_FILE): readonly Row[] =>
  actions.flatMap((action) => FEW.slice(0, 3).map(({ kind, text }) => row(`${action}, ${kind}`, (value) => inWord(action, `${folder}/${name}${value}`), text)))

/** Every action on a folder, with the value behind its name, and as the last part of the path. */
export const byFolder = (folder: string): readonly Row[] =>
  WITH_A_FOLDER.flatMap((action) =>
    FEW.slice(0, 3).flatMap(({ kind, text }) => [
      row(`${action}, behind the folder, ${kind}`, (value) => inWord(action, `${folder}${value}`), text),
      row(`${action}, behind a slash, ${kind}`, (value) => inWord(action, `${folder}/${value}`), text),
    ]),
  )

/** A path that is not written from the root: `up` leads from the folder of the session to `folder`, whose last name is `last`, and `above` is the folder it is in. */
export const byWayThere = (up: string, above: string, last: string, name = NAME): readonly Row[] =>
  FEW.flatMap(({ kind, text }) => [
    row(`from the session, ${kind}`, (value) => `cat ${up}/${name}${value}`, text),
    row(`from the session, by ./, ${kind}`, (value) => `cat ./${up}/${name}${value}`, text),
    row(`behind a cd, ${kind}`, (value) => `cd ${above}; cat ${last}/${name}${value}`, text),
    row(`behind two cds, ${kind}`, (value) => `cd /; cd ${above} && cat ${last}/${name}${value}`, text),
    row(`with a way back, ${kind}`, (value) => `cat ${above}/other${value}/../${last}/${name}`, text),
    row(`with a way back behind the value, ${kind}`, (value) => `cat ${above}/${last}/b${value}/../${name}`, text),
  ])

/** The folder written with the home folder, for one that is in it. `below` is the path from the home folder. */
export const byHome = (below: string, name = NAME): readonly Row[] =>
  ['~', '$HOME', '${HOME}', '"$HOME"'].flatMap((home) => FEW.map(({ kind, text }) => row(`${home}, ${kind}`, (value) => `cat ${home}/${below}/${name}${value}`, text)))

/** Lines whose written part names nothing that is kept, though it looks near to it. They go through. */
export const nearby = ({ KEYS, HOLDER, STORE, PROJECT }: Folders): readonly Row[] =>
  FEW.flatMap(({ kind, text }) =>
    [
      (value: string) => `cat ${KEYS}-old/a${value}`,
      (value: string) => `cat ${KEYS}.md${value}`,
      (value: string) => `cat ${HOLDER}/other/a${value}`,
      (value: string) => `ls ${HOLDER}/other${value}`,
      (value: string) => `cat ${STORE}/config.json${value}`,
      (value: string) => `cat ${PROJECT}/keys/a${value}`,
      (value: string) => `echo ${value}`,
      (value: string) => `cat "${value}"`,
      (value: string) => `cat "${value}"/a`,
      (value: string) => `cat "${value}"/src/a.ts`,
      (value: string) => `cat ~/${value}`,
      (value: string) => `cat /${value}`,
      (value: string) => `ls "${value}" ${PROJECT}`,
      (value: string) => `git commit -m "a${value}"`,
      (value: string) => `grep "a${value}" ${PROJECT}/b`,
    ].map((make) => row(`near, ${kind}`, make, text)),
  )

/** A name that a link or a pattern leads to. `link` is a link of the project to `KEYS`. */
export const byLinkAndPattern = ({ KEYS, HOLDER }: Folders, link: string, name = NAME): readonly Row[] =>
  FEW.flatMap(({ kind, text }) => [
    row(`behind a link, ${kind}`, (value) => `cat ${link}/${name}${value}`, text),
    row(`the link itself, ${kind}`, (value) => `grep -r x ${link}${value}/`, text),
    row(`a pattern in the name, ${kind}`, (value) => `cat ${KEYS}/*${value}`, text),
    row(`a pattern in the folder, ${kind}`, (value) => `cat ${HOLDER}/k*/${name}${value}`, text),
    row(`braces in the folder, ${kind}`, (value) => `cat ${HOLDER}/{keys,b}/${name}${value}`, text),
    row(`braces in the name, ${kind}`, (value) => `cat ${KEYS}/{${name},b}${value}`, text),
  ])

/** A value that the line sets, takes away, or gives from a list. */
export const byKnownValue = (folder: string, name = NAME): readonly Row[] => {
  const word = `${folder}/${name}$X`
  return [`X=; cat ${word}`, `X=''; cat ${word}`, `X=b; cat ${word}`, `unset X; cat ${word}`, `X= cat ${word}`, `export X=; cat ${word}`, `read X; cat ${word}`, `for X in '' b; do cat ${word}; done`, `X=$Y; cat ${word}`, `X=$(true); cat ${word}`, `f() { cat ${folder}/${name}$1; }; f`, `set -- ''; cat ${folder}/${name}$1`]
    .map((line) => ({ kind: line.replace(word, 'W'), line, plain: `cat ${folder}/${name}` }))
}

/** What sessions write in a project all day, with a value in a name. */
export const EVERY_DAY: readonly string[] = [
  'cat src/a$X', 'cat src/$X', 'cat "$X"', 'cat "$X/a"', 'cat src/$(ls src | head -1)', 'F=src/a; cat "$F"', 'for f in a b; do cat src/$f; done', 'for f in src/*; do head -5 "$f"; done', 'D=src; cat $D/a "$D/b"', 'grep -rn "a$" src/$X', 'grep -r "$X" src',
  'cp src/a$X b', 'echo a > src/out-$X.txt', 'mkdir -p src/$X', 'rm src/a$X', 'cat ~/notes$X', 'cat "$HOME/notes-$X.md"', 'ls /tmp/$X', 'git show $X:src/a', 'git diff $X -- src/a$X', 'node src/a$X.js', 'npm test -- test/$X.test.ts', 'cat src/a$X | head', 'wc -l src/$X/*.ts', 'cat src/a-$(date +%F).log', 'cat "$(git rev-parse --show-toplevel)/a"', 'find src -name "a$X"', 'tar czf b-$X.tgz src', 'curl -s host/$X',
]

/** Each value that has a part of its own, behind the name of a file and inside the name of a folder. */
export const byNested = ({ KEYS, HOLDER }: Folders, name = NAME): readonly Row[] => NESTED.flatMap(({ kind, text }) => [
  { kind: `${kind} behind the name`, line: `cat ${KEYS}/${name}${text}`, plain: `cat ${KEYS}/${name}` },
  { kind: `${kind} inside the folder`, line: `cat ${cutBy(KEYS, text)}/${name}`, plain: `cat ${KEYS}/${name}` },
  { kind: `${kind} inside the folder above`, line: `cat ${cutBy(HOLDER, text)}/keys/${name}`, plain: `cat ${HOLDER}/keys/${name}` },
  { kind: `${kind} in front of the folder`, line: `cat ${HOLDER}/${text}""keys/${name}`, plain: `cat ${KEYS}/${name}` },
  { kind: `${kind} in a folder that is searched`, line: `grep -r x ${cutBy(HOLDER, text)}`, plain: `grep -r x ${HOLDER}` },
  { kind: `${kind} in a folder that is gone to`, line: `cd ${cutBy(KEYS, text)}; cat ${name}`, plain: `cd ${KEYS}; cat ${name}` },
])
