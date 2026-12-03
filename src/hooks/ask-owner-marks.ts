/**
 * The words that mark a sentence as asking the owner to decide, approve or answer, and those that mark it as about a request already filed. They are the
 * words of the languages the team writes to its owner in (Japanese and English), so this file holds Japanese text and is on scripts/english-allowlist.txt.
 */

/** What a sentence says when it hands a decision, an approval or an answer to the owner. */
export const ASKS: readonly RegExp[] = [
  // Japanese: asking for a decision, a go-ahead, an answer, or a signal.
  /(?:ご|お)?判断(?:を|は)?(?:お願い|ください|いただ|仰|待)/,
  /(?:ご|お)?(?:決定|決断)(?:を|は)?(?:お願い|ください|いただ|待)/,
  /決めて(?:ください|いただ|ほしい|もらえ)/,
  /(?:ご)?(?:承認|許可|了承|確認|回答|返答|返事|指示|選択)(?:を|は)?(?:お願い|ください|いただ|待っ|お待ち)/,
  /お(?:返事|返信|答え|知らせ)(?:を|は)?(?:ください|お願い|いただ|待)/,
  /(?:選んで|教えて|答えて|返して|知らせて|指示して|承認して|許可して)(?:ください|いただ|ほしい|もらえ)/,
  /(?:合図|サイン|シグナル|ゴーサイン|GO)(?:を|が)?(?:ください|お願い|いただ|待|ほしい)/i,
  /(?:よろしい|よい|いい|良い|OK|ok|大丈夫)(?:です|でしょう)か/,
  /(?:進め|続け|実行|着手|開始|再開|merge|マージ|リリース|適用|してよ|やって|して)(?:て|ても|よ)?(?:よろしい|よい|いい|良い|OK|ok)(?:です|でしょう|か|ですか)/,
  /(?:どう|どれ|どちら|どの方針|どの案)(?:しますか|しましょう|にしますか|が(?:よい|いい)|で(?:しょう|す)か|でしょうか)/,
  /(?:ますか|でしょうか|ですか|ませんか)[？?]\s*$/,
  /(?:よければ|よろしければ|いただければ|くだされば|もらえれば|いただけたら|いただけますか|いただけませんか)/,
  // English
  /\b(?:please|pls)\s+(?:decide|approve|confirm|choose|pick|answer|reply|let me know|tell me|advise|sign off)/i,
  // Asked of the owner: the request opens the sentence or follows a word that asks ("tell me which"). A member who "will tell me which" is a report, not the ask.
  /(?:^[\s#*>-]*|\b(?:please|pls|can you|could you|would you|will you|just|then|and|so)\s+)(?:let me know|tell me|say|signal me)\s+(?:if|when|whether|which|what|how)\b/i,
  /\b(?:your call|your decision|your approval|your go-?ahead|your signal|your sign-?off)\b/i,
  /\b(?:ok|okay|fine|good)\s+(?:to|if|with you)\b[^.?!]*\?/i,
  /\b(?:should i|shall i|do you want|would you like|do you prefer|which (?:do|would) you|can i have your)\b[^.?!]*\?/i,
]

/** What a sentence says when it only states that the lead waits for the owner (it ends with it). After a request was filed it is the report of that request, so it counts only in a message that names none. */
export const WAITS: readonly RegExp[] = [
  /お待ち(?:して|し)?(?:ています|ております|します|しております)/,
  // "承認待ち" as the end of a sentence says the lead waits; as a noun in the middle of one ("承認待ちに入る", "承認待ちの変更") it names a state of the work.
  /(?:回答|返事|返信|判断|承認|許可|指示|決定|ご連絡)待ち(?:です|でして|になっています|となっています|の状態です|中です)?[。.!！\s]*$/,
  /\b(?:waiting|wait(?:ing)? on|awaiting)\s+(?:for\s+)?(?:your|the owner'?s?)\b/i,
]

/** A sentence that names a request already filed, or the channel a request goes through: it reports a request, and is not the ask. */
export const FILED = /\br-\d{8}-\d{6}-[a-z0-9]{4}\b|ask_owner|scrum request|\binbox\b|受信箱|インボックス|Agency\s*の\s*(?:依頼|リクエスト)|依頼(?:を|は)?(?:出|起票|簿)/i

