/** Calls the entry point of the service account, for a team whose records that account alone writes. */

export type ServiceAnswer =
  | { readonly kind: 'answered'; readonly status: number; readonly stdout: string; readonly stderr: string }
  /** The call did not end with an answer: the command may or may not have been carried out */
  | { readonly kind: 'cut' }

export type ServiceEntry = {
  /** `words` are the command and its arguments; `input` goes to its standard input. */
  readonly call: (words: readonly string[], input: string) => ServiceAnswer
}
