/*
	──────────────────────────────
	       The same words
	──────────────────────────────
	Whether words of the person's own repeat what a redacted phrase says, however they're typed: letters
	and digits alone are compared, whatever their case, spaces, lines, accents and marks of formatting.

	→ KEY: rather too much counts as the same than too little. A number, a name of two words and an e-mail
	  address are looked for by themselves too: they say as much without the words marked with them.
*/

/** The fewest letters and digits compared: fewer occur by chance in nearly any words (the check skips them too). */
const leastCompared = 3

/** The fewest letters and digits a number standing by itself is looked for with. */
const leastNumber = 4

/** The fewest of a part of a number: 1234-5678 of 1234-5678-9012. */
const leastPart = 6

/** A redacted phrase as words are compared with it (`repeats`). */
export interface Compared {
	whole: string
	/** What says as much by itself: the numbers in it (and codes of letters and digits), its names, its e-mail addresses. */
	parts: string[]
}

/** Letters that are written as others, and don't come apart into a letter and its accent. */
const spelled: Record<string, string> = { ß: 'ss', æ: 'ae', œ: 'oe', ø: 'o', ı: 'i' }

/** A digit of any script as 0 to 9. (A script's ten digits begin at a code ending in 0 or 6.) */
function digitOf(digit: string): string {
	const code = digit.codePointAt(0)!
	const row = code - (code % 16)
	return String(code - row - (/\p{Nd}/u.test(String.fromCodePoint(row + 15)) ? 6 : 0))
}

/** Words without what may differ in the same ones: case, accents (also typed beside the letter), a script's own digits. */
const folded = (text: string) => text.normalize('NFKD').replace(/\p{M}/gu, '').normalize('NFC').toLowerCase().replace(/[ßæœøı]/g, (letter) => spelled[letter]).replace(/\p{Nd}/gu, digitOf)

/** Letters and digits alone. */
const squeezed = (text: string) => folded(text).replace(/[^\p{L}\p{N}]/gu, '')

/**
 * The numbers a row of pieces makes: all of it as one, and from each piece on as many as make a part.
 * (What holds a longer part holds the shortest one from the same piece.)
 */
function numbersOf(row: string[]): string[] {
	const parts = row.map((_, from) => {
		let part = ''
		for (let i = from; i < row.length && part.length < leastPart; i++) part += row[i]
		return part
	})
	return [...parts.filter((part) => part.length >= leastPart), ...[row.join('')].filter((all) => all.length >= leastNumber)]
}

/** The pieces that match, in the rows they stand in: a piece that has no digit ends a row. */
function rowsOf(text: string, piece: RegExp): string[][] {
	const rows: string[][] = [[]]
	for (const [each] of text.matchAll(piece)) {
		if (/\p{N}/u.test(each)) rows.at(-1)!.push(each)
		else rows.push([])
	}
	return rows
}

/** Every two words side by side that begin with a capital, as a name does, in both orders: `Jane Doe` and `Doe, Jane`. */
function namesIn(text: string): string[] {
	const pairs = [...text.matchAll(/(?<![\p{L}\p{N}])(\p{Lu}[\p{L}\p{M}'’-]*\p{Ll}\p{M}*)(?=,?\s+(\p{Lu}[\p{L}\p{M}'’-]*\p{Ll}\p{M}*))/gu)]
	return pairs.flatMap(([, one, other]) => [one + other, other + one]).map(squeezed)
}

/** A redacted phrase, prepared; null for one too short to compare. */
export function comparedWith(phrase: string): Compared | null {
	const whole = squeezed(phrase)
	if (whole.length < leastCompared) return null
	const text = folded(phrase)
	const numbers = [text, ...text.split(/\s+/)].flatMap((part) => [
		// Digits alone (also those right beside letters: `IBAN3267…`), and with the letters among them: `X7K-9P2`.
		...rowsOf(part, /\p{N}+|\p{L}+/gu),
		...rowsOf(part, /[\p{L}\p{N}]+/gu)
	]).flatMap(numbersOf)
	const addresses = (phrase.match(/[^\s<>]+@[^\s<>]+/g) ?? []).map(squeezed)
	return { whole, parts: [...new Set([...numbers, ...namesIn(phrase), ...addresses])].filter((part) => part.length >= leastNumber) }
}

/** Words as typed, and without the HTML in them. */
const readings = (text: string) => [text, text.replace(/<[^>]*>|&#?\w+;/g, ' ')]

/**
 * Whether words repeat what a redacted phrase says: they hold it, are part of it themselves, or hold a number, name or address it has.
 *
 * @param words - texts that belong together: each is compared, and all of them as one
 */
export function repeats(words: string[], phrases: Compared[]): boolean {
	const said = [...words, words.join('')].flatMap(readings).map(squeezed).filter((each) => each.length >= leastCompared)
	return said.some((each) => phrases.some(({ whole, parts }) => each.includes(whole) || whole.includes(each) || parts.some((part) => each.includes(part))))
}
