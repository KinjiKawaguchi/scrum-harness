import type { TicketComment } from '../ports/index.ts'

/** The relations to a repository whose words a session may take as the ticket's: the people who run it. A public repository lets anyone write a comment, and the text reaches a session that can change code. */
const TRUSTED = new Set(['OWNER', 'MEMBER', 'COLLABORATOR'])

/** Whether the tracker says an author is the repository's owner, a member of its organization, or a collaborator. Anything else, or nothing said, is not. */
export const isTrustedAssociation = (association: string): boolean => TRUSTED.has(association)

/** Why a ticket is not taken, when its author does not run the repository; null when it is. Said before a ticket is asked of another machine as well as before it is started. */
export function untrustedReason(name: string, label: string, association: string): string | null {
  if (isTrustedAssociation(association)) return null
  return `${name}: not started: ${label} was written by someone who does not run the repository (the tracker says '${association === '' ? 'nothing' : association}', not OWNER, MEMBER or COLLABORATOR), and its text would steer a session that can change code: a person who runs the repository writes it again, or files the work as their own ticket`
}

/** The comments written by people who run the repository, in their order, and how many others there were. */
export function trustedComments(comments: readonly TicketComment[]): { readonly kept: readonly TicketComment[]; readonly others: number } {
  const kept = comments.filter((comment) => isTrustedAssociation(comment.authorAssociation))
  return { kept, others: comments.length - kept.length }
}
