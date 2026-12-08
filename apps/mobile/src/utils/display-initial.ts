/** The first full character of `value`, uppercased: emoji stay whole, unlike `charAt(0)`. */
export function displayInitial(value: string): string {
  return (Array.from(value)[0] ?? "").toUpperCase();
}

const CJK_CHARACTER = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
const LETTER_OR_DIGIT = /[\p{L}\p{N}]/u;
const WORD_SEPARATOR = /[\s\-_.]+/u;

/**
 * The two-character mark on a project tile that has no icon of its own.
 *
 * A name made of several words takes the first character of the first two ("billing-api" is
 * "BA"); a single word takes its first two letters ("storefront" is "ST"). A CJK character is
 * already a word, so a name starting with one shows just that character. A name that starts with
 * something else that is not a letter or digit (an emoji) shows that character whole.
 */
export function projectMonogram(value: string): string {
  const name = value.trim();
  const first = Array.from(name)[0] ?? "";
  if (!first || CJK_CHARACTER.test(first) || !LETTER_OR_DIGIT.test(first)) return first;
  const words = name.split(WORD_SEPARATOR).filter((word) => word.length > 0);
  const characters =
    words.length >= 2
      ? words.slice(0, 2).map((word) => Array.from(word)[0] ?? "")
      : Array.from(name)
          .filter((character) => LETTER_OR_DIGIT.test(character))
          .slice(0, 2);
  return characters.join("").toUpperCase();
}
