/**
 * Letters of other scripts that look like a Latin letter, and the dashes that look like a hyphen (Unicode's confusables, UTS #39), each read as what it looks like with its case
 * kept, so that a token's start written with one (a Cyrillic h in `ghp_`, a Greek capital alpha in `AKIA`, an en dash in `sk-ant-`) is read as that start. The table is the one of
 * Agency's node and is closed: what NFKC already makes Latin (full-width letters, the letterlike symbols) is not in it, since the text is read in NFKC.
 */
export const LOOKALIKES: ReadonlyMap<string, string> = new Map(
  (
    [
    ['A', '\u0410\u0391\u13AA\uA4EE'],
    ['B', '\u0412\u0392\u13F4'],
    ['C', '\u0421\u13DF'],
    ['E', '\u0415\u0395\u13AC'],
    ['G', '\u13C0'],
    ['H', '\u041D\u0397\u13BB'],
    ['I', '\u0406\u0399'],
    ['J', '\u0408\u13AB'],
    ['K', '\u041A\u039A\u13E6\uA4D7'],
    ['L', '\u13DE'],
    ['M', '\u041C\u039C\u13B7'],
    ['N', '\u039D'],
    ['O', '\u041E\u039F'],
    ['P', '\u0420\u03A1\u13E2'],
    ['Q', '\u051A'],
    ['S', '\u0405\u13DA'],
    ['T', '\u0422\u03A4\u13A2'],
    ['V', '\u13D9'],
    ['W', '\u051C\u13B3'],
    ['X', '\u0425\u03A7'],
    ['Y', '\u04AE\u03A5'],
    ['Z', '\u0396\u13C3'],
    ['a', '\u0430\u03B1\u0251\u1EA1'],
    ['c', '\u0441'],
    ['d', '\u0501'],
    ['e', '\u0435'],
    ['g', '\u0261\u0581\uA7A1'],
    ['h', '\u04BB\u0570'],
    ['i', '\u0456\u03B9\u0131\u0269'],
    ['j', '\u0458'],
    ['l', '\u04CF'],
    ['n', '\u0578'],
    ['o', '\u043E\u03BF\u0585\u2C9F'],
    ['p', '\u0440\u03C1\u2CA3'],
    ['q', '\u051B\u0566'],
    ['s', '\u0455\uA731'],
    ['u', '\u03C5\u057D'],
    ['v', '\u03BD'],
    ['w', '\u051D'],
    ['x', '\u0445'],
    ['y', '\u0443\u03B3'],
    ['-', '\u2010\u2012\u2013\u2014\u2043\u2212'],
    ] as const
  ).flatMap(([latin, looks]) => [...looks].map((one) => [one, latin] as const)),
)

/** The characters that show nothing: those Unicode ignores by default, every format character, and the Braille blank. */
const SHOWS_NOTHING = /[\p{Default_Ignorable_Code_Point}\p{Cf}\u2800]/gu

/** The text in NFKC with the characters that show nothing taken out and each letter that looks Latin read as the Latin letter. */
export const shown = (text: string): string =>
  [...text.normalize('NFKC').replace(SHOWS_NOTHING, '')].map((one) => LOOKALIKES.get(one) ?? one).join('')
