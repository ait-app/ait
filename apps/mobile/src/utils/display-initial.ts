/** The first full character of `value`, uppercased: emoji stay whole, unlike `charAt(0)`. */
export function displayInitial(value: string): string {
  return (Array.from(value)[0] ?? "").toUpperCase();
}

const CJK_CHARACTER = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
const LETTER_OR_DIGIT = /[\p{L}\p{N}]/u;
const WORD_SEPARATOR = /[\s\-_.]+/u;

const STARTS_WITH_LETTER = /^\p{L}/u;

/**
 * The (up to) two-character mark on a project tile that has no icon of its own.
 *
 * A name made of several words takes the first character of the first word, then the first
 * character of the next word that starts with a letter ("billing-api" is "BA"; "storefront-9ptnzU"
 * has no such word, so it is the single-word "ST" rather than "S9"). A single word takes its first
 * two letters ("storefront" is "ST"). A name whose first character is a digit keeps that digit
 * first. A CJK character is already a word, so a name starting with one shows just that character.
 * A name that starts with something else that is not a letter or digit (an emoji) shows that
 * character whole.
 */
export function projectMonogram(value: string): string {
  const name = value.trim();
  const first = Array.from(name)[0] ?? "";
  if (!first || CJK_CHARACTER.test(first) || !LETTER_OR_DIGIT.test(first)) return first;
  const words = name.split(WORD_SEPARATOR).filter((word) => word.length > 0);
  const second = words.slice(1).find((word) => STARTS_WITH_LETTER.test(word));
  const characters = second
    ? [first, Array.from(second)[0] ?? ""]
    : Array.from(name)
        .filter((character) => LETTER_OR_DIGIT.test(character))
        .slice(0, 2);
  return characters.join("").toUpperCase();
}
