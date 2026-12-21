/** A ticket as the person writes it: `app#42`, or `acme/app#42` when the owner matters. */
export type TicketRef = { readonly owner?: string; readonly repo: string; readonly number: number }

const REF = /^(?:([A-Za-z0-9][A-Za-z0-9_.-]*)\/)?([A-Za-z0-9][A-Za-z0-9_.-]*)#([1-9][0-9]{0,8})$/

/** The ticket a text names, or null. The repository name starts with a letter or digit, so it is safe as a part of a name and of a path. */
export function parseTicketRef(text: string): TicketRef | null {
  const match = REF.exec(text.trim())
  if (match === null) return null
  const [, owner, repo = '', number = ''] = match
  return { ...(owner === undefined ? {} : { owner }), repo, number: Number(number) }
}

/** `app#42`, or `acme/app#42` when the ticket was named with its owner. */
export const labelOf = (ref: TicketRef): string => `${ref.owner === undefined ? '' : `${ref.owner}/`}${ref.repo}#${ref.number}`

/**
 * The repository and the number, `app-42`: the name a ticket's session has when no other repository of the team makes the same word (see `sessionNameFor`, which
 * is the name of the session: its window, its `SCRUM_NAME`, and the key of its record). A dot or an underscore of the repository's name is a hyphen, so the name is
 * one word that other names do not use.
 */
export const sessionNameOf = (ref: TicketRef): string => `${ref.repo.replace(/[._]/g, '-')}-${ref.number}`
