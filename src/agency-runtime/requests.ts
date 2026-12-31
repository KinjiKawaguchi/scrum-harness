import type { BoardItem } from '../board/types.ts'
import type { Config } from '../config.ts'
import { authorOf, deciderOf, isOpen } from '../requests/model.ts'
import { isExplanation } from '../requests/explanation.ts'
import type { OwnerRequest, RequestMessage } from '../requests/types.ts'
import { blockedReasonOf } from './work.ts'
import type { Request, ThreadMessage } from './types.ts'

/**
 * Items blocked on a decision of the owner: the open issues whose blocked reason is the configured "needs a decision" reason. The view does not list them as requests
 * (a request is what the team filed, with its explanation); they are what a `judge` answer is looked up in.
 */
export function pendingDecisionItems(items: readonly BoardItem[], config: Config): readonly BoardItem[] {
  return items.filter(
    (item) =>
      item.kind === 'issue' &&
      item.state === 'OPEN' &&
      !config.excludeAuthors.includes(item.author ?? '') &&
      blockedReasonOf(item, config) === 'needsDecision' &&
      item.number !== null,
  )
}

/** A stored message as one of the thread. A verified decision carries its member's id, by which the node knows whose message it is; no other message carries one. */
function threadMessageOf(request: OwnerRequest, message: RequestMessage): ThreadMessage {
  const by = deciderOf(request, message)?.by
  return {
    from: authorOf(request, message),
    text: message.text,
    ...(message.choice === undefined ? {} : { choice: message.choice }),
    ...(by === undefined ? {} : { by }),
    at: new Date(message.at).toISOString(),
  }
}

/** A stored request as a TeamView request. Earlier messages become the thread, oldest first. */
export function storedRequestOf(request: OwnerRequest): Request {
  return {
    id: request.id,
    kind: request.kind,
    title: request.title,
    context: request.context,
    ...(request.document === undefined ? {} : { document: request.document }),
    // A kept explanation that no longer fits (a file edited by hand) is left out and the request stays, as the node reads a view.
    ...(request.explanation === undefined || !isExplanation(request.explanation) ? {} : { explanation: request.explanation }),
    from: request.from,
    ...(request.to === undefined ? {} : { to: request.to }),
    createdAt: new Date(request.createdAt).toISOString(),
    ...(request.issue === undefined ? {} : { issue: request.issue }),
    blocks: [...request.blocks],
    options: request.options.map((option) => ({ key: option.key, text: option.text, isRecommended: option.isRecommended === true, ...(option.detail === undefined ? {} : { detail: option.detail }) })),
    ...(request.messages.length === 0
      ? {}
      : { thread: request.messages.map((message) => threadMessageOf(request, message)) }),
    answerWith: { kind: 'answer', target: request.id },
    // Absent is the addressee's turn, as a view of a runtime that does not say so is read; only the team's turn is said.
    ...(request.waiting === 'team' ? { waiting: 'team' as const } : {}),
  }
}

/**
 * The open requests the team filed, newest first. Those that wait for the owner (or the addressee) are always listed; those the owner has answered, whose turn is
 * the team's, only with `teamTurn`, which the node asks for. A node that does not ask, or an older one, is never sent them: they would reach the owner's inbox
 * as if they waited. A closed request is never listed. A board item blocked on a decision is not a request: only a stored one is listed.
 */
export function waitingRequestsOf(stored: readonly OwnerRequest[], teamTurn = false): Request[] {
  return stored.filter((request) => isOpen(request) && (teamTurn || request.waiting === 'owner')).map(storedRequestOf)
}
