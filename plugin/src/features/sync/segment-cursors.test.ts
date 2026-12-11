import { describe, expect, test } from 'bun:test'
import * as Y from 'yjs'
import { Awareness, applyAwarenessUpdate, encodeAwarenessUpdate } from 'y-protocols/awareness'
import { applyChange, joinTexts, textOf } from '@oxidian/notes'
import { indexOf, positionAt, remoteDecorations, SEGMENT_CURSOR } from './segment-cursors'

const PIECES = ['first segment\n', 'second segment\n', 'third\n']
const KEYS = ['f~1', 'f~2', 'f~3']

/** The same segments on two devices, kept in step. */
function twoDevices() {
	const a = PIECES.map(() => new Y.Doc())
	const b = PIECES.map(() => new Y.Doc())
	PIECES.forEach((p, i) => {
		textOf(a[i]).insert(0, p)
		Y.applyUpdate(b[i], Y.encodeStateAsUpdate(a[i]), 'remote')
	})
	a.forEach((d, i) => d.on('update', (u: Uint8Array, o: unknown) => o !== 'remote' && Y.applyUpdate(b[i], u, 'remote')))
	b.forEach((d, i) => d.on('update', (u: Uint8Array, o: unknown) => o !== 'remote' && Y.applyUpdate(a[i], u, 'remote')))
	return { a: a.map((d) => textOf(d)), b: b.map((d) => textOf(d)) }
}

describe('cursors in a note in segments', () => {
	test('a place round-trips to the same index on the other device, in every segment and at the ends', () => {
		const { a, b } = twoDevices()
		const total = joinTexts(a).length
		for (let i = 0; i <= total; i++) expect(indexOf(b, KEYS, positionAt(a, KEYS, i))).toBe(i)
	})

	test('a cursor at a boundary belongs to the earlier segment', () => {
		const { a } = twoDevices()
		expect(positionAt(a, KEYS, PIECES[0].length)!.key).toBe('f~1')
		expect(positionAt(a, KEYS, PIECES[0].length + 1)!.key).toBe('f~2')
	})

	test("a cursor moves with others' typing before it, in its own segment and in an earlier one", () => {
		const { a, b } = twoDevices()
		const at = PIECES[0].length + 7
		const pos = positionAt(a, KEYS, at)
		applyChange(b, 3, 3, 'XYZ', 'editor')
		expect(indexOf(a, KEYS, pos)).toBe(at + 3)
		applyChange(b, PIECES[0].length + 5, PIECES[0].length + 5, '!!', 'editor')
		expect(indexOf(a, KEYS, pos)).toBe(at + 5)
	})

	test('a place in a segment no longer in the layout, or malformed, is not drawn', () => {
		const { a } = twoDevices()
		const pos = positionAt(a, KEYS, 3)!
		expect(indexOf(a, ['g~1', 'g~2', 'g~3'], pos)).toBeNull()
		expect(indexOf(a, KEYS, { key: 'f~1', rel: 'nonsense' })).toBeNull()
		expect(indexOf(a, KEYS, null)).toBeNull()
	})

	test("the other person's selection and named caret are drawn where they are; mine isn't", () => {
		const { a, b } = twoDevices()
		const mine = new Awareness(new Y.Doc())
		const theirs = new Awareness(new Y.Doc())
		theirs.setLocalStateField('user', { name: 'Basia', color: '#ff0000' })
		theirs.setLocalStateField(SEGMENT_CURSOR, { anchor: positionAt(b, KEYS, 2), head: positionAt(b, KEYS, PIECES[0].length + 4) })
		mine.setLocalStateField('user', { name: 'Arthur', color: '#00ff00' })
		mine.setLocalStateField(SEGMENT_CURSOR, { anchor: positionAt(a, KEYS, 1), head: positionAt(a, KEYS, 1) })
		applyAwarenessUpdate(mine, encodeAwarenessUpdate(theirs, [theirs.clientID]), 'remote')
		const decos = remoteDecorations(mine, a, KEYS, joinTexts(a).length)
		expect(decos).toHaveLength(2)
		const [mark, caret] = decos
		expect([mark.from, mark.to]).toEqual([2, PIECES[0].length + 4])
		expect(caret.from).toBe(PIECES[0].length + 4)
		expect((caret.value.spec.widget as { name: string }).name).toBe('Basia')
		// A colour that isn't a plain hex colour (it goes into a style attribute) falls back.
		theirs.setLocalStateField('user', { name: 'x', color: 'red; background: url(evil)' })
		applyAwarenessUpdate(mine, encodeAwarenessUpdate(theirs, [theirs.clientID]), 'remote')
		expect((remoteDecorations(mine, a, KEYS, joinTexts(a).length)[1].value.spec.widget as { color: string }).color).toBe('#30bced')
	})

	test('a cursor past what the editor shows (it lags behind) is skipped rather than throwing', () => {
		const { a, b } = twoDevices()
		const mine = new Awareness(new Y.Doc())
		const theirs = new Awareness(new Y.Doc())
		applyChange(b, joinTexts(b).length, joinTexts(b).length, 'more text', 'editor')
		theirs.setLocalStateField(SEGMENT_CURSOR, { anchor: positionAt(b, KEYS, joinTexts(b).length), head: positionAt(b, KEYS, joinTexts(b).length) })
		applyAwarenessUpdate(mine, encodeAwarenessUpdate(theirs, [theirs.clientID]), 'remote')
		expect(remoteDecorations(mine, a, KEYS, 5)).toEqual([])
	})
})
