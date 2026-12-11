import { describe, expect, test } from 'bun:test'
import { emojiEntries, iconEntries, iconStyle, isEmoji, recentFrom, recentLimit, searchIcons, withRecent } from './icon-search'

const entries = [
	...emojiEntries({ '😀': ['grinning_face', 'smile', 'happy'], '⭐': ['star', 'night', 'yellow'], '➡️': ['right_arrow', 'next'] }),
	...iconEntries(['lucide-star', 'lucide-arrow-up', 'lucide-arrow-up-right', 'lucide-smile'])
]
const values = (list: { value: string }[]) => list.map((e) => e.value)

describe('icons and emojis', () => {
	test('an emoji is told from an icon id, also ids other plugins register', () => {
		for (const emoji of ['😀', '1️⃣', '🇩🇰', '©️', '👍🏽']) expect(isEmoji(emoji)).toBe(true)
		for (const id of ['lucide-star', 'BratIcon', 'my_icon', 'Plugin Icon 2']) expect(isEmoji(id)).toBe(false)
	})

	test("other plugins' icons are found by their words, whatever their case", () => {
		const others = iconEntries(['BratIcon', 'my_icon'])
		expect(values(searchIcons(others, 'brat'))).toEqual(['BratIcon'])
		expect(values(searchIcons(others, 'BRAT icon'))).toEqual(['BratIcon'])
		expect(values(searchIcons(others, 'my icon'))).toEqual(['my_icon'])
	})

	test("an emoji's keywords of several words are found by each", () => {
		const eyes = emojiEntries({ '🫤': ['face_with_diagonal_mouth', 'side_eye', 'meh'] })
		expect(values(searchIcons(eyes, 'side eye'))).toEqual(['🫤'])
		expect(values(searchIcons(eyes, 'eye'))).toEqual(['🫤'])
	})

	test('found by the start of their words, in any order', () => {
		expect(values(searchIcons(entries, 'arr up'))).toEqual(['lucide-arrow-up', 'lucide-arrow-up-right'])
		expect(values(searchIcons(entries, 'up arrow'))).toEqual(['lucide-arrow-up', 'lucide-arrow-up-right'])
		expect(values(searchIcons(entries, 'happy'))).toEqual(['😀'])
		expect(searchIcons(entries, 'rrow')).toEqual([])
	})

	test('a whole-name match comes before a name it starts, and names before keywords', () => {
		expect(values(searchIcons(entries, 'arrow up'))).toEqual(['lucide-arrow-up', 'lucide-arrow-up-right'])
		// "smile" is the icon's name but only a keyword of the emoji.
		expect(values(searchIcons(entries, 'smile'))).toEqual(['lucide-smile', '😀'])
		expect(values(searchIcons(entries, 'star'))).toEqual(['⭐', 'lucide-star'])
	})

	test('ranked by how well the name fits, not by where it is in the list', () => {
		const list = iconEntries(['lucide-plus-house', 'lucide-house-plus', 'lucide-house'])
		// Keyword-only (2: "house" is a later word), starts the name (1), the whole name (0).
		expect(values(searchIcons(list, 'house'))).toEqual(['lucide-house', 'lucide-house-plus', 'lucide-plus-house'])
		const byKeyword = emojiEntries({ '🏡': ['house_with_garden', 'home'], '🏠': ['home', 'building'] })
		expect(values(searchIcons(byKeyword, 'home'))).toEqual(['🏠', '🏡'])
	})

	test('an icon takes its line colour and width; an emoji neither', () => {
		const change = { stroke: 'red', strokeWidth: 3, fill: 'blue', fontSize: 30, opacity: 0.5 }
		expect(iconStyle('lucide-star', change)).toEqual({ stroke: 'red', strokeWidth: 3, opacity: 0.5 })
		expect(iconStyle('BratIcon', change)).toEqual({ stroke: 'red', strokeWidth: 3, opacity: 0.5 })
		expect(iconStyle('⭐', change)).toEqual({ opacity: 0.5 })
	})

	test('a tab lists one kind; nothing typed finds nothing (recents are shown then)', () => {
		expect(values(searchIcons(entries, 'star', 'icon'))).toEqual(['lucide-star'])
		expect(values(searchIcons(entries, 'star', 'emoji'))).toEqual(['⭐'])
		expect(searchIcons(entries, '   ')).toEqual([])
	})

	test('the recent list: last used first, no repeats, kept short', () => {
		expect(withRecent(['a', 'b', 'c'], 'b')).toEqual(['b', 'a', 'c'])
		const full = Array.from({ length: recentLimit }, (_, i) => `i${i}`)
		expect(withRecent(full, 'new')).toHaveLength(recentLimit)
		expect(withRecent(full, 'new')[0]).toBe('new')
	})

	test('a stored recent list is only trusted as far as it holds icons', () => {
		expect(recentFrom(null)).toEqual([])
		expect(recentFrom('😀')).toEqual([])
		expect(recentFrom(['😀', 3, '', 'lucide-star'])).toEqual(['😀', 'lucide-star'])
	})
})
