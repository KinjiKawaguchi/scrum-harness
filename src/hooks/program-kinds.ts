/** Commands that only show their arguments or read what they are given, so that a protected program named among them is text and not run. */
export const TEXT_TOOLS = new Set(['echo', 'printf', 'grep', 'egrep', 'fgrep', 'rg', 'cat', 'head', 'tail', 'wc', 'ls', 'which', 'man', 'diff', 'sort'])
