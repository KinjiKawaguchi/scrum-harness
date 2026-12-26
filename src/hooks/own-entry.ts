/**
 * The entry of a table of the guard for a word of a call (the name of a program, a subcommand or an option): only an entry the table has itself. A plain read
 * also finds what every object has (`constructor`, `__proto__`), and the guard then ends with an error on a word that it knows nothing about.
 */
export const ownEntry = <Value>(table: Readonly<Record<string, Value>>, word: string): Value | undefined => (Object.hasOwn(table, word) ? table[word] : undefined)
