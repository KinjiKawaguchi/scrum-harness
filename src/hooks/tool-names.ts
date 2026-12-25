import { nameOf } from './disk-names.ts'

/**
 * The names a tool is installed by beside its usual one, under the usual name, so that what the guard asks of a tool follows the tool and not the name it is called by.
 * It is read where a name makes the guard ask more of a line. The lists that let a line through keep comparing the name as it is written, since a name that is not the
 * tool's is another program there.
 */
export const OTHER_NAMES: Readonly<Record<string, readonly string[]>> = {
  // Editors. `editor` is the link a system makes to the one it is set to.
  vim: ['vi', 'ex', 'view', 'nvim', 'rvim', 'rview', 'vimdiff', 'gvim', 'vim.basic', 'vim.tiny', 'editor'],
  ed: ['red'],
  nano: ['pico', 'rnano'],
  emacs: ['emacsclient'],
  // Tools that write a file they are given.
  sed: ['gsed', 'ssed'],
  awk: ['gawk', 'mawk', 'nawk', 'goawk', 'original-awk'],
  tar: ['gtar', 'gnutar', 'bsdtar', 'ptar', 'star', 'gpgtar'],
  cp: ['gcp'],
  mv: ['gmv'],
  ln: ['gln', 'link'],
  install: ['ginstall'],
  tee: ['gtee'],
  dd: ['gdd'],
  touch: ['gtouch'],
  chmod: ['gchmod'],
  chown: ['gchown', 'chgrp', 'gchgrp'],
  truncate: ['gtruncate'],
  rm: ['grm', 'srm'],
  rmdir: ['grmdir'],
  unlink: ['gunlink'],
  shred: ['gshred'],
  mkfifo: ['gmkfifo'],
  split: ['gsplit'],
  csplit: ['gcsplit'],
  patch: ['gpatch'],
  rsync: ['rrsync', 'openrsync'],
  scp: ['rcp'],
  gzip: ['compress', 'pigz'],
  gunzip: ['uncompress', 'unpigz'],
  bzip2: ['pbzip2', 'lbzip2'],
  xz: ['lzma', 'pixz'],
  unxz: ['unlzma'],
  zstd: ['unzstd', 'zstdmt', 'pzstd'],
  unzip: ['bsdunzip'],
  sort: ['gsort'],
  gpg: ['gpg2'],
  wget: ['wget2'],
  // Interpreters and other programs that run what they are given.
  python: ['pypy', 'pypy3'],
  node: ['js'],
  ruby: ['jruby'],
  php: ['php-cli', 'php.default'],
  lua: ['luajit'],
  // Programs that find files, search them, or run another command.
  find: ['gfind'],
  fd: ['fdfind'],
  grep: ['ggrep', 'gegrep', 'gfgrep'],
  cat: ['gcat'],
  make: ['gmake'],
  xargs: ['gxargs'],
  // Programs put in front of a command. A system that has both sets of the core tools names one of them `g…`, `gnu…` or `u…`.
  env: ['genv', 'gnuenv', 'uenv'],
  timeout: ['gtimeout', 'gnutimeout', 'utimeout'],
  nice: ['gnice', 'gnunice', 'unice'],
  nohup: ['gnohup', 'gnunohup', 'unohup'],
  stdbuf: ['gstdbuf', 'gnustdbuf', 'ustdbuf'],
  chroot: ['gchroot', 'gnuchroot', 'uchroot'],
  runcon: ['gruncon', 'gnuruncon'],
  time: ['gtime'],
  sudo: ['sudo-rs', 'sudo.ws'],
  su: ['su-rs'],
  setarch: ['linux32', 'linux64', 'uname26', 'i386', 'x86_64'],
  unbuffer: ['expect_unbuffer'],
  bwrap: ['flatpak-bwrap'],
  busybox: ['busybox.static'],
  coreutils: ['gcoreutils', 'gnucoreutils', 'ucoreutils', 'uutils', 'uutils-coreutils'],
}

/** The other names that are also ordinary words among the arguments of a program: behind a program the guard does not know, they are not taken for the tool. */
export const ORDINARY_WORDS: ReadonlySet<string> = new Set(['editor', 'view', 'star', 'link', 'compress', 'js'])

/** The editors, by their usual names: a file that one is given is a file it writes. */
export const EDITORS: ReadonlySet<string> = new Set(['vim', 'ed', 'nano', 'emacs', 'sudoedit'])

const USUAL: ReadonlyMap<string, string> = new Map(Object.entries(OTHER_NAMES).flatMap(([usual, others]) => others.map((other): [string, string] => [other, usual])))

/** A version behind the name of a program, perhaps with the machine it was built for: `perl5.34-arm64`, `gawk-5.3.0`, `node22`. */
const VERSIONED = /^(gawk|sed|awk|perl|bash|zsh|node|lua|ruby|php|tclsh|vim|ptar)-?\d+(?:\.\d+)*(?:-(?:arm64|aarch64|x86_64))?$/

/** The usual name of the tool that a name, as the disk compares names, is one of; the name itself for any other. */
export function usualName(name: string): string {
  const base = VERSIONED.exec(name)?.[1] ?? name
  return USUAL.get(base) ?? base
}

/** The usual name of the tool that the word of a program names. */
export const toolOf = (word: string): string => usualName(nameOf(word))

/** The tool that a word standing among the arguments of a program may run: an ordinary word stays what it is. */
export function toolAmongArguments(word: string): string {
  // The name is taken from the word once: this is asked of every word of a line.
  const name = nameOf(word)
  return ORDINARY_WORDS.has(name) ? name : usualName(name)
}
