/** The most characters of a title that are shown: a title is one line of at most this many, whoever wrote it. */
export const TITLE_CHARS = 100

/** A title on one line: line breaks and control characters (the C0 and C1 ones, and DEL) become a space, spaces are folded, and at most `TITLE_CHARS` characters stay. */
export const titleLine = (title: string): string => title.replace(/[\u0000-\u001f\u007f-\u009f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, TITLE_CHARS)
