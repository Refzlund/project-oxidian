/*
	──────────────────────────────
	          Wildcards
	──────────────────────────────
	`*` (any text), `?` (any one character) and `~` (the `*`, `?` or `~` after it stands for itself), in the
	text that a criterion, a lookup or SEARCH looks for. Case is ignored.

	→ KEY: a pattern is cut at its `*`s, and its pieces are looked for from left to right, each at the first
	  place after the piece before it. The first place always serves: a later one only leaves less text for the
	  pieces that follow. So a place is never gone back to. (One regular expression for the whole pattern does go
	  back, and more often with every `*`.)
	→ NOTE: each piece is a small regular expression, which finds it faster than a loop here can, and ignores
	  case as the engine does.
	→ NOTE: a character is a UTF-16 unit here, so an emoji is two (`??`).
*/

/** A stretch of a pattern without `*`. */
interface Piece {
	/** As a regular expression's source. */
	source: string
	/** How many units of a text it takes: always the same. */
	length: number
}

/** Whether a pattern uses wildcards (`*` or `?`, or `~` escaping one of them). */
export const hasWildcards = (pattern: string) => /[*?~]/.test(pattern)

/** A wildcard pattern as a test of whole texts, made once and asked about as many as needed. */
export function wildcardTest(pattern: string): (text: string) => boolean {
	const pieces = piecesOf(pattern)
	const first = pieces[0]
	if (pieces.length === 1) {
		const whole = new RegExp(`^${first.source}$`, 'i')
		return (text) => whole.test(text)
	}
	const last = pieces[pieces.length - 1]
	const start = new RegExp(`^${first.source}`, 'i')
	const end = new RegExp(last.source, 'iy')
	const between = finders(pieces.slice(1, -1))

	return (text) => {
		const to = text.length - last.length
		if (first.length > to || !start.test(text)) return false
		end.lastIndex = to
		return end.test(text) && inOrder(text, between, first.length, to)
	}
}

/** Where the first stretch of a text that fits a wildcard pattern begins, looking from `from` on; -1 when none does. */
export function wildcardSearch(pattern: string, text: string, from: number): number {
	const [first, ...rest] = piecesOf(pattern)
	const start = new RegExp(first.source, 'gi')
	start.lastIndex = from
	const found = start.exec(text)
	return found && inOrder(text, finders(rest), found.index + first.length, text.length) ? found.index : -1
}

/** A pattern cut at its `*`s: always one piece more than there are, some of them empty. */
function piecesOf(pattern: string): Piece[] {
	const pieces: Piece[] = [{ source: '', length: 0 }]
	for (let i = 0; i < pattern.length; i++) {
		if (pattern[i] === '*') {
			pieces.push({ source: '', length: 0 })
			continue
		}
		const any = pattern[i] === '?'
		if (pattern[i] === '~' && i + 1 < pattern.length && '*?~'.includes(pattern[i + 1])) i++
		const piece = pieces[pieces.length - 1]
		piece.source += any ? '[\\s\\S]' : pattern[i].replace(/[.*+?^${}()|[\]\\]/, '\\$&')
		piece.length++
	}
	return pieces
}

/** Looks for each piece from its `lastIndex` on; the empty ones are everywhere, so they're left out. */
const finders = (pieces: Piece[]) => pieces.filter((piece) => piece.length > 0).map((piece) => new RegExp(piece.source, 'gi'))

/** Whether pieces are found one after the other between `from` and `to`. */
function inOrder(text: string, pieces: RegExp[], from: number, to: number): boolean {
	let at = from
	for (const piece of pieces) {
		piece.lastIndex = at
		if (!piece.test(text)) return false
		// (A found piece's `lastIndex` is where it ends.)
		at = piece.lastIndex
		if (at > to) return false
	}
	return true
}
