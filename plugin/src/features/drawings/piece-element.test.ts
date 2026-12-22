import { describe, expect, test } from 'bun:test'
import { hits } from './geometry'
import type { DrawingElement, PieceElement } from './model'
import { copiedPieces, pastedPieces, type HostPieces } from './piece-element'
import { holdsText } from './text-color'

const piece: PieceElement = { id: 'p', type: 'piece', x: 10, y: 20, w: 200, h: 30, angle: 90, from: { page: 1, map: 0, rect: [70, 600, 270, 630] }, paper: '#ffffff' }
const shape = { id: 'r', type: 'rectangle', x: 0, y: 0, w: 10, h: 10 } as DrawingElement

/** A PDF's host, whose own links name `Form.pdf`. */
const host = { link: () => '[[Form.pdf#page=1&rect=70,600,270,630]]', isOwn: (link: string) => link.startsWith('[[Form.pdf#') } as unknown as HostPieces

describe('moved parts copied and pasted', () => {
	test('back into the PDF they came from they stay parts, the link they carried gone', () => {
		const copied = copiedPieces([piece, shape], host)
		expect(copied[1]).toBe(shape)
		expect(pastedPieces(copied, host)).toEqual([piece, shape])
	})

	test('into a drawing or another PDF, one is that region of the PDF, where and as large as it was', () => {
		const region = { id: 'p', type: 'pdf', x: 10, y: 20, w: 200, h: 30, angle: 90, link: '[[Form.pdf#page=1&rect=70,600,270,630]]' }
		const other = { ...host, isOwn: () => false }
		for (const into of [undefined, other]) expect(pastedPieces(copiedPieces([piece, shape], host), into)).toEqual([region, shape] as DrawingElement[])
	})

	test('one that doesn’t say where it’s from is left out; what holds none is passed on as it is', () => {
		expect(pastedPieces([piece, shape], undefined)).toEqual([shape])
		const plain = [shape]
		expect(pastedPieces(plain, host)).toBe(plain)
		expect(pastedPieces(null, host)).toBeNull()
	})
})

test('a moved part is picked anywhere on it, and is no text to edit or format', () => {
	const upright = { ...piece, angle: undefined }
	expect(hits(upright, { x: 100, y: 35 })).toBe(true)
	expect(hits(upright, { x: 100, y: 80 })).toBe(false)
	expect(holdsText(piece)).toBe(false)
})
