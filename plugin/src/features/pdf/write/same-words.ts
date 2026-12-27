/*
	──────────────────────────────
	       The same words
	──────────────────────────────
	Whether words of the person's own repeat what a redacted phrase says, however they're typed: letters
	and digits alone are compared, whatever their case, spaces, lines, accents and marks of formatting.

	→ KEY: rather too much counts as the same than too little. A number, a name of two words and an e-mail
	  address are looked for by themselves too, those of either in the other: they say as much without the words
	  beside them, and what is joined to one (`+4512345678`, `Jane Doe’s`) shows only where it stands alone.
*/

/** The fewest letters and digits compared: fewer occur by chance in nearly any words (the check skips them too). */
const leastCompared = 3

/** The fewest letters and digits a number standing by itself is looked for with. */
const leastNumber = 4

/** The fewest of a part of a number, 1234-5678 of 1234-5678-9012, and of what else is looked for within a phrase. */
const leastPart = 6

/** A redacted phrase as words are compared with it (`repeats`). */
export interface Compared {
	whole: string
	/** What says as much by itself: the numbers in it (and codes of letters and digits), its names, its e-mail addresses. */
	parts: string[]
}

/** Letters that are written as others (an apostrophe that counts as a letter, as nothing), and don't come apart into a letter and its accent. */
const spelled: Record<string, string> = { ß: 'ss', æ: 'ae', œ: 'oe', ø: 'o', ı: 'i', ł: 'l', đ: 'd', ð: 'd', þ: 'th', ς: 'σ', ʼ: '' }

/** A digit of any script as 0 to 9: each script has its ten side by side, in order. */
function digitOf(digit: string): string {
	const code = digit.codePointAt(0)!
	let zero = code
	while (/\p{Nd}/u.test(String.fromCodePoint(zero - 1))) zero--
	return String((code - zero) % 10)
}

/** Words without what may differ in the same ones: case, accents (also typed beside the letter), a script's own digits. */
const folded = (text: string) => text.normalize('NFKD').replace(/\p{M}/gu, '').normalize('NFC').toLowerCase().replace(/[ßæœøıłđðþςʼ]/g, (letter) => spelled[letter]).replace(/\p{Nd}/gu, digitOf)

/** Letters and digits alone. */
export const squeezed = (text: string) => folded(text).replace(/[^\p{L}\p{N}]/gu, '')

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

/** The numbers in words, and codes of letters and digits. Without their zeros in front as well: `0170…` is `+49170…` too. */
function numbersIn(words: string): string[] {
	// (Without its cents an amount says as much.)
	const text = folded(words).replace(/(\d[.,'’\s]?\d{3})[.,]\d{2}(?![.,]?\d)/g, '$1 ')
	return [text, ...text.split(/\s+/)].flatMap((part) => [
		// Digits alone (also those right beside letters: `IBAN3267…`), and with the letters among them: `X7K-9P2`.
		...rowsOf(part, /\p{N}+|\p{L}+/gu),
		...rowsOf(part, /[\p{L}\p{N}]+/gu)
	]).flatMap(numbersOf).flatMap((number) => [number, number.replace(/^0+/, '')])
}

/** The most words within a name that aren't sought by themselves: `van der`, `B.`. */
const mostBetween = 3

/**
 * Every two words that begin with a capital, as a name does, with what may stand within one: initials and short words
 * (`Jan van der Berg`, `J. R. Doe`), and a word with an initial (`J. Doe`, `Jane D.`). As they stand, and the two alone
 * in both orders: `Jane Doe` and `Doe, Jane`.
 */
function namesIn(text: string): string[] {
	// (In capitals throughout, nothing tells a name from the rest.)
	if (!/\p{Ll}/u.test(text)) return []
	// The words, each with what stands after it. (An accent typed beside its letter is part of the word.)
	const pieces = text.replace(/\p{Sk}/gu, '').split(/([^\p{L}\p{M}\p{N}'’ʼ-]+)/u)
	const words = pieces.filter((_, i) => i % 2 === 0).map((word) => word.replace(/^['’ʼ-]+/, '').replace(/['’ʼ]s$/, ''))
	const isInitial = (word: string) => /^\p{Lu}\p{M}*$/u.test(word)
	const isShort = (word: string) => /^(?:\p{Ll}{1,3}|d[ae]ll[aeo]|d[ae]gli|egli)$/u.test(word)
	const hasPoint = (at: number) => !!pieces[at * 2 + 1]?.startsWith('.')
	const isName = (word: string) => /^(?:\p{Ll}{1,4}['’ʼ-])?\p{Lu}/u.test(word) && !isInitial(word)

	const names: string[] = []
	words.forEach((one, from) => {
		// (`A` and `I` are words as well: those need their point.)
		if (!isName(one) && !(isInitial(one) && (hasPoint(from) || !/^[AI]/.test(one)))) return
		for (let to = from + 1; to <= from + 1 + mostBetween && to < words.length; to++) {
			const other = words[to]
			// (`Plan A.` is no name, `Doe, A.` is.)
			const endsInInitial = isName(one) && isInitial(other) && hasPoint(to) && (!/^[AI]/.test(other) || pieces[to * 2 - 1].startsWith(','))
			if (isName(other) || endsInInitial) names.push(words.slice(from, to + 1).join(''), one + other, other + one)
			if (!isInitial(other) && !isShort(other)) return
		}
	})
	return names.map(squeezed)
}

/** The e-mail addresses in a text. (As much of a long one as addresses have: a text without spaces is read quickly too.) */
const addressesIn = (text: string) => (text.match(/[\p{L}\p{N}._%+-]{1,64}@[\p{L}\p{N}.-]{1,255}/gu) ?? []).map(squeezed)

/** What says as much by itself in a text, squeezed: its numbers, names and addresses of so many letters and digits at least. */
const partsOf = (text: string, least: number) => [...new Set([...numbersIn(text), ...namesIn(text), ...addressesIn(text)])].filter((part) => part.length >= least)

/** A redacted phrase, prepared; null for one too short to compare. */
export function comparedWith(phrase: string): Compared | null {
	const whole = squeezed(phrase)
	if (whole.length < leastCompared) return null
	return { whole, parts: partsOf(phrase, leastNumber) }
}

/** Words as typed, and without the HTML in them. */
const readings = (text: string) => [text, text.replace(/<[^<>]*>|&#?\w+;/g, ' ')]

/** Texts that belong together, as they're compared: each by itself, and all of them as one. */
const togetherAndApart = (words: string[]) => [...words, words.join('')].flatMap(readings)

/**
 * Whether words hold what a redacted phrase says: all of it, or one has a number, name or address of the other's.
 *
 * @param words - texts that belong together
 */
export function holds(words: string[], phrases: Compared[]): boolean {
	if (!phrases.length) return false
	const texts = togetherAndApart(words)
	const said = texts.map(squeezed)
	const own = texts.flatMap((text) => partsOf(text, leastPart))
	return phrases.some(({ whole, parts }) => own.some((part) => whole.includes(part)) || said.some((each) => each.includes(whole) || parts.some((part) => each.includes(part))))
}

/** Whether words repeat a redacted phrase: they hold what it says (`holds`), or are part of it themselves. */
export function repeats(words: string[], phrases: Compared[]): boolean {
	const said = togetherAndApart(words).map(squeezed).filter((each) => each.length >= leastCompared)
	return said.some((each) => phrases.some(({ whole }) => whole.includes(each))) || holds(words, phrases)
}
