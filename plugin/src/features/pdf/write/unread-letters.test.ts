import { expect, test } from 'bun:test'
import { couldStand } from './unread-letters'

/** What a page draws, a letter for each, `?` for one its font doesn't say; spaces and signs come as nothing. */
const drawn = (text: string) => [...text].map((letter) => (letter === '?' ? null : /[ .]/.test(letter) ? '' : letter))

test('a phrase could stand where letters nobody can tell fill what is missing of it', () => {
	for (const text of ['????????', 'by jane?oe today', 'j?ne.d?e', 'jane?', '?edoe', 'xx jan jane do?', '??????', 'jane d.?.oe', 'jajane?oe', 'j?e doe']) expect([text, couldStand(drawn(text), 'janedoe')]).toEqual([text, true])
	for (const text of ['', 'jane doe', '?', '??', '? the first, ? the second', 'by jane smith?', 'j?n doe', 'jan ? do', '?anedo']) expect([text, couldStand(drawn(text), 'janedoe')]).toEqual([text, false])
	// (One glyph for several letters, on either side of it.)
	expect(couldStand([null, 'th'], 'griffith')).toBe(false)
	expect(couldStand(['gri', null, 'th'], 'griffith')).toBe(true)
	expect(couldStand([null, 'o', 'l', 'fi'], 'wolf')).toBe(true)
	expect(couldStand([null], '')).toBe(false)
})

test('a long page, a long phrase', () => {
	const from = performance.now()
	const page = drawn('the quick brown fox? '.repeat(5_000))
	for (let i = 0; i < 20; i++) expect(couldStand(page, `phrase${i}`.repeat(500))).toBe(false)
	expect(couldStand(drawn('?'.repeat(60)), 'x'.repeat(5_000))).toBe(false)
	expect(couldStand(drawn('?'.repeat(5_000)), 'x'.repeat(5_000))).toBe(true)
	expect(performance.now() - from).toBeLessThan(3_000)
})
