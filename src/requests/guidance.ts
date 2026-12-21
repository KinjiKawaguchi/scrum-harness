/**
 * What an agent is told about writing the request it files, so that no briefing has to carry it: the seven points of a decision explanation, word for word as
 * Agency's `ask_owner` tool says them (a test compares this text with the copy of Agency's, test/fixtures/agency/explanation-points.txt, which
 * scripts/agency-contract.sh cuts out of Agency's source), and the line printed when a request is filed without an explanation.
 */

export const EXPLANATION_POINTS =
  "To let the person decide from the request alone, even if they know nothing of your team, add an explanation and follow these seven points. 1. Say what is to be decided in its first sentence (summary). 2. Write the background for a stranger: what it is about, why now, what happens if nobody decides, and the words you use (background). 3. Say what each option does, with numbers, in its detail. 4. Mark at most one option as recommended, and give the reason in its detail. 5. Give figures as figures, with a source: a delta for a change, a table for options side by side, bars for a series, a source part; never bury a figure in a paragraph. 6. Keep the plain text whole: leave context empty and the node writes it from your summary, background, cautions, the fallbacks of your mocks and terms, or begin it with the summary, otherwise the request is refused; the delta, table, bars, checklist and source parts never reach a screen that shows context alone, so put the figures that decide in the summary or in each option's detail. 7. When the person comments or asks, answer in the same request with reply, say what it changes in the decision, and put any correction to your explanation in that reply, in the thread. If you lack the information to decide, ask a question, not a proposal. To show a design, add a mock part: a static HTML page that the app draws inside the request, with a title and a fallback that says in words what it shows; give each option its own mock when the options are designs. To make the request's main body a page of your own (a whole HTML page with its CSS and scripts, drawn in a frame under your name, with a fallback in words that stands for it), put it in explanation.page, and read page_guide before you write it. Everything else in an explanation is plain text that the app draws as yours: no Markdown, no HTML, no link. A member or a word that does not exist is refused, naming it."

/** The guide's name in Agency's repository, which the note below points to. */
export const EXPLANATION_GUIDE = 'docs/decision-explanations.md'

/** The guide to writing a request's page in Agency's repository; `agency mcp` gives the same text as the tool `page_guide`. */
export const PAGE_GUIDE = 'docs/request-page-guide.md'

/** Printed after a request that was filed without an explanation: the request is kept as it is, and the agent learns at the moment it files. */
export const NO_EXPLANATION_NOTE =
  `note: no explanation was given. The owner reads a request on a phone and knows nothing of your team: see ${EXPLANATION_GUIDE} in Agency's repository, or run \`scrum request\` for the seven points. ` +
  'To add one, put "explanation":{"summary":"<what is to be decided, in one sentence>","background":{"about":"...","whyNow":"...","ifNobodyDecides":"..."},"parts":[]} in the JSON on stdin.'
