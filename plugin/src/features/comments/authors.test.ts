import { expect, test } from 'bun:test'
import type { Person } from '@oxidian/protocol'
import { colorFromId, luminance } from '../../shared/person-color'
import { authorLook, commentAuthor, LOCAL_AUTHOR } from './authors'

const person = (personId: string, name: string, extra: Partial<Person> = {}): Person => ({ personId, name, admin: false, removed: false, ...extra })
const people = [person('p-arthur', 'Arthur', { color: '#FF0000' }), person('p-basia', 'Basia'), person('p-gone', 'Carl', { removed: true, color: '#00aa00' })]
const me = { displayName: 'Arthur', color: '#7c3aed' }

/** WCAG contrast between a `#rrggbb` colour and a background's luminance. */
const contrast = (hex: string, background: number) => {
	const own = luminance([1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255))
	return (Math.max(own, background) + 0.05) / (Math.min(own, background) + 0.05)
}
const WHITE = 1
// Obsidian's dark theme background, #1e1e1e.
const DARK = luminance([30 / 255, 30 / 255, 30 / 255])

test("a known person: the people list's name and colour, whatever the comment stored", () => {
	expect(authorLook({ by: 'p-arthur', name: 'Old name' }, people, me)).toEqual({ name: 'Arthur', color: '#ff0000', removed: false })
})

test('a known person without a colour on the server yet: the colour worked out from their id', () => {
	expect(authorLook({ by: 'p-basia', name: 'Basia' }, people, me)).toEqual({ name: 'Basia', color: colorFromId('p-basia'), removed: false })
})

test('a removed person keeps their name and colour, marked removed', () => {
	expect(authorLook({ by: 'p-gone', name: 'Carl' }, people, me)).toEqual({ name: 'Carl', color: '#00aa00', removed: true })
})

test('an id the list does not know: the stored name, and a colour worked out from the id', () => {
	const look = authorLook({ by: 'p-elsewhere', name: 'Dana' }, people, me)
	expect(look).toEqual({ name: 'Dana', color: colorFromId('p-elsewhere'), removed: false })
	// The id decides, not the name: two people called Dana still differ.
	expect(look.color).not.toBe(authorLook({ by: 'p-other', name: 'Dana' }, people, me).color)
	// Without sync there is no list at all; the same answer.
	expect(authorLook({ by: 'p-elsewhere', name: 'Dana' }, [], me)).toEqual(look)
})

test("a local comment in the user's own name: their display name and colour setting", () => {
	expect(authorLook({ by: LOCAL_AUTHOR, name: 'Arthur' }, [], me)).toEqual({ name: 'Arthur', color: '#7c3aed', removed: false })
	expect(authorLook({ by: LOCAL_AUTHOR, name: '' }, people, me)).toEqual({ name: 'Arthur', color: '#7c3aed', removed: false })
	// The display name is the current one, so a comment written before a rename can't follow it: it's then someone else's.
	expect(authorLook({ by: LOCAL_AUTHOR, name: 'Arthur' }, [], { displayName: 'Art', color: '#7c3aed' }).name).toBe('Arthur')
})

test("someone else's local comment keeps their name, with a colour from that name", () => {
	expect(authorLook({ by: LOCAL_AUTHOR, name: 'Basia' }, people, me)).toEqual({ name: 'Basia', color: colorFromId('Basia'), removed: false })
})

test('a colour that is not #rrggbb is never shown as it is', () => {
	expect(authorLook({ by: 'p-x', name: 'X' }, [person('p-x', 'X', { color: 'red; background: url(x)' })], me).color).toBe(colorFromId('p-x'))
	expect(authorLook({ by: LOCAL_AUTHOR, name: 'Arthur' }, [], { displayName: 'Arthur', color: '' }).color).toBe(colorFromId('Arthur'))
})

test('worked-out colours: stable, #rrggbb, spread over hues', () => {
	expect(colorFromId('p-basia')).toBe(colorFromId('p-basia'))
	const colors = Array.from({ length: 200 }, (_, i) => colorFromId(`person-${i}`))
	for (const color of colors) expect(color).toMatch(/^#[0-9a-f]{6}$/)
	expect(new Set(colors).size).toBeGreaterThan(150)
	// A fixed value, so a change to the hash (which would recolour every author on every device) fails here.
	expect(colorFromId('p-basia')).toBe('#1e758f')
})

test('every worked-out colour reads on a white page and on the dark theme', () => {
	for (let i = 0; i < 2000; i++) {
		const color = colorFromId(`id-${i}`)
		expect(contrast(color, WHITE)).toBeGreaterThanOrEqual(4.5)
		expect(contrast(color, DARK)).toBeGreaterThanOrEqual(3)
	}
})

test("new comments are written as the sync person, named as the people list names them, or as local", () => {
	expect(commentAuthor(null, people, me)).toEqual({ by: LOCAL_AUTHOR, name: 'Arthur' })
	expect(commentAuthor({ personId: 'p-basia', name: 'Basia laptop' }, people, me)).toEqual({ by: 'p-basia', name: 'Basia' })
	expect(commentAuthor({ personId: 'p-new', name: 'Laptop' }, people, me)).toEqual({ by: 'p-new', name: 'Laptop' })
})
