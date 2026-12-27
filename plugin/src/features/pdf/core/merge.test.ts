import { describe, expect, test } from 'bun:test'
import { emptyCompanion, parseCompanion, serializeCompanion } from './companion'
import { inNoteOrder, mergeAnnotations } from './merge'
import { makeRemap, pdfVersionState, recordRemap, remapWinner, shiftTable } from './remap'
import type { Annotation, Companion } from './types'

/** A small seeded random source, so property loops are repeatable. */
function seeded(seed: number) {
	return () => {
		seed = (seed + 0x6d2b79f5) | 0
		let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296
	}
}

const highlight = (id: string, page: number, map: number, color = 'yellow'): Annotation => ({
	id,
	type: 'highlight',
	page,
	map,
	color,
	quads: [[72, 600, 300, 612]],
	quote: { exact: id, prefix: '', suffix: '' }
})

/** A companion as stored: written and read back, as sync sees it. */
const stored = (c: Companion) => parseCompanion(serializeCompanion(c))

/** A copy with its annotations sorted by id, for comparing contents regardless of order. */
const byId = (c: Companion) => ({
	header: c.header,
	annotations: [...c.annotations].sort((a, b) => a.id.localeCompare(b.id)),
	unplaced: [...(c.unplaced ?? [])].sort((a, b) => a.id.localeCompare(b.id)),
	broken: [...c.broken].sort()
})

/** A five-page paper with two highlights, as both devices had it. */
const base: Companion = stored({ ...emptyCompanion(), header: { version: 1, pageMap: 0, remaps: [], sha256: 'v1', pages: 5 }, annotations: [highlight('h1', 5, 0), highlight('h2', 3, 0)] })

/** The desktop deletes page 2 with Organise pages. */
const desktop = stored(recordRemap(base, { id: 'r1', pages: makeRemap(5, [{ op: 'delete', at: 2 }]).pages, sha256: 'v2', count: 4 }))

test('a mark with finer numbers than are written, as another program leaves them, stays deleted when only the rest was saved since', () => {
	const fine = { id: 's1', type: 'stroke', page: 1, map: 0, x: 10.1234, y: 20.4567, w: 30.7071, h: 5.0001, angle: 0.001, points: [[0, 0, 0.537], [30.7071, 5.0001, 0.612]], size: 4 } as unknown as Annotation
	const inFile = `${serializeCompanion({ ...base, annotations: [base.annotations[0]] })}\n${JSON.stringify(fine)}`
	const read = parseCompanion(inFile)
	expect(read.annotations.map((a) => a.id)).toEqual(['h1', 's1'])
	const without = { ...read, annotations: [highlight('h1', 5, 0, 'red')] }
	expect(mergeAnnotations(stored(read), read, without).companion.annotations.map((a) => a.id)).toEqual(['h1'])
	// (Turned by less than is written, it isn't turned.)
	expect(read.annotations[1]).not.toHaveProperty('angle')
})

describe('the phone and the desktop', () => {
	test("the phone's highlights, made in the old numbering, land on the right pages", () => {
		// Meanwhile the phone, still on the old numbering, recolours h1 and highlights page 4 and page 2.
		const phone = stored({ ...base, annotations: [highlight('h1', 5, 0, 'red'), base.annotations[1], highlight('h3', 4, 0), highlight('h4', 2, 0)] })
		for (const [ours, theirs] of [
			[desktop, phone],
			[phone, desktop]
		]) {
			const { companion, conflicts, unplaced, stale } = mergeAnnotations(base, ours, theirs)
			expect(conflicts).toEqual([])
			expect(stale).toEqual([])
			expect(companion.header.pageMap).toBe(1)
			expect(companion.header.remaps.map((r) => r.id)).toEqual(['r1'])
			expect(companion.header.sha256).toBe('v2')
			const placed = Object.fromEntries(companion.annotations.map((a) => [a.id, a]))
			// Old page 5 is page 4 now, with the phone's colour; old page 4 is page 3.
			expect(placed.h1).toMatchObject({ page: 4, map: 1, color: 'red' })
			expect(placed.h2).toMatchObject({ page: 2, map: 1 })
			expect(placed.h3).toMatchObject({ page: 3, map: 1 })
			// The phone's highlight on the deleted page is kept, never moved to another page.
			expect(placed.h4).toBeUndefined()
			expect(companion.unplaced).toEqual([{ ...highlight('h4', 2, 0), unplaced: 'page-deleted' }])
			expect(unplaced.map((a) => a.id)).toEqual(['h4'])
		}
	})

	test('a moved part of a page: where it was dragged on one device and where its pages went on the other are both kept', () => {
		const piece = (extra: object = {}) => ({ id: 'p', type: 'piece', page: 5, map: 0, x: 72, y: 500, w: 200, h: 40, from: { page: 3, map: 0, rect: [72, 600, 272, 640] }, paper: '#ffffff', ...extra }) as unknown as Annotation
		const before = stored({ ...base, annotations: [piece()] })
		const organised = stored(recordRemap(before, { id: 'r1', pages: makeRemap(5, [{ op: 'delete', at: 2 }]).pages, sha256: 'v2', count: 4 }))
		const dragged = stored({ ...before, annotations: [piece({ y: 100, original: true })] })
		for (const [ours, theirs] of [
			[organised, dragged],
			[dragged, organised]
		]) {
			const { companion, conflicts } = mergeAnnotations(before, ours, theirs)
			expect(conflicts).toEqual([])
			expect(companion.annotations).toEqual([piece({ y: 100, original: true, page: 4, map: 1, from: { page: 2, map: 1, rect: [72, 600, 272, 640] } })])
		}
	})

	test('page and map merge as one field: a move in the old numbering is not a conflict', () => {
		// The phone moves h2 from page 3 to page 4 (old numbering) while the desktop renumbers.
		const phone = stored({ ...base, annotations: [base.annotations[0], highlight('h2', 4, 0)] })
		const { companion, conflicts } = mergeAnnotations(base, desktop, phone)
		expect(conflicts).toEqual([])
		expect(companion.annotations.find((a) => a.id === 'h2')).toMatchObject({ page: 3, map: 1 })
	})

	test("never one side's page with the other side's map", () => {
		// The desktop deleted page 2 and then moved h2 to page 1 in the new numbering; the phone, in the old
		// numbering, moved h2 onto page 2, the page the desktop deleted.
		const moved = stored({ ...desktop, annotations: desktop.annotations.map((a) => (a.id === 'h2' ? { ...a, page: 1 } : a)) })
		const phone = stored({ ...base, annotations: [base.annotations[0], highlight('h2', 2, 0)] })
		const { companion, conflicts } = mergeAnnotations(base, moved, phone)
		expect(conflicts).toEqual(['h2'])
		// Ours whole: page 1 in map 1, placed. (Merged separately, page 1 would pair with the phone's map 0.)
		expect(companion.annotations.find((a) => a.id === 'h2')).toMatchObject({ page: 1, map: 1 })
		expect(companion.unplaced).toEqual([])
	})

	test('a move both sides made differently is one conflict, and ours wins both page and map', () => {
		const mine = stored({ ...base, annotations: [base.annotations[0], highlight('h2', 1, 0)] })
		const yours = stored({ ...base, annotations: [base.annotations[0], highlight('h2', 4, 0)] })
		const { companion, conflicts } = mergeAnnotations(base, mine, yours)
		expect(conflicts).toEqual(['h2'])
		expect(companion.annotations.find((a) => a.id === 'h2')).toMatchObject({ page: 1, map: 0 })
	})

	test("the note arriving before its PDF: the phone waits instead of re-placing", () => {
		// The phone takes the merged note (pageMap 1, from the desktop) but still holds the old PDF.
		const merged = mergeAnnotations(base, base, desktop).companion
		expect(pdfVersionState(merged.header, 'v1')).toBe('behind')
		expect(pdfVersionState(merged.header, null)).toBe('waiting')
		expect(pdfVersionState(merged.header, 'v2')).toBe('current')
	})
})

describe('the PDF itself changed', () => {
	test('a recorded re-placement makes the old PDF "behind" on every device, not "changed" again', () => {
		// The desktop gets a new edition (v9), re-places by quote (one page inserted at the front) and records it.
		const replaced = stored(recordRemap(base, { id: 'q1', pages: shiftTable(5, 6, 1), sha256: 'v9', count: 6, replaced: true }))
		expect(replaced.header.remaps[0]).toMatchObject({ fromSha256: 'v1', sha256: 'v9', replaced: true, pages: [2, 3, 4, 5, 6] })
		// The phone takes the note but still has the old PDF: it waits, it doesn't re-place against v1.
		const merged = mergeAnnotations(base, base, replaced).companion
		expect(pdfVersionState(merged.header, 'v1')).toBe('behind')
		expect(pdfVersionState(merged.header, 'v9')).toBe('current')
	})

	test("the new PDF before its note: the phone's re-placement and the desktop's page tool conflict, and the page tool wins", () => {
		// The phone sees v2 (made by the desktop's page tool) before the note, finds it unknown, and re-places.
		expect(pdfVersionState(base.header, 'v2')).toBe('changed')
		const phone = stored(recordRemap(base, { id: 'q-phone', pages: shiftTable(5, 4, 0), sha256: 'v2', count: 4, replaced: true }))
		// Then the desktop's note arrives: never merged twice through both tables, but a conflict.
		const result = mergeAnnotations(base, phone, desktop)
		expect(result.remapConflict).toBeDefined()
		expect(remapWinner(result.remapConflict!, 'v2')).toBe('theirs')
		expect(remapWinner(mergeAnnotations(base, desktop, phone).remapConflict!, 'v2')).toBe('ours')
	})
})

describe('two page tools at once', () => {
	test('nothing is merged; the side whose PDF sync kept wins', () => {
		const phone = stored(recordRemap(base, { id: 'p1', pages: makeRemap(5, [{ op: 'move', from: 5, to: 1 }]).pages, sha256: 'v2-phone' }))
		const result = mergeAnnotations(base, phone, desktop)
		expect(result.remapConflict?.ours.id).toBe('p1')
		expect(result.remapConflict?.theirs.id).toBe('r1')
		expect(result.companion).toBe(phone)
		expect(remapWinner(result.remapConflict!, 'v2')).toBe('theirs')
	})
})

describe('field by field', () => {
	test('each side keeps the fields it changed', () => {
		const mine = stored({ ...base, annotations: [{ ...base.annotations[0], color: 'red' }, base.annotations[1]] })
		const yours = stored({ ...base, annotations: [{ ...base.annotations[0], style: 'underline' }, base.annotations[1]] })
		const { companion, conflicts } = mergeAnnotations(base, mine, yours)
		expect(conflicts).toEqual([])
		expect(companion.annotations[0]).toMatchObject({ color: 'red', style: 'underline' })
	})

	test('a drawing element’s lock and link (`locked`, `linkTo`) are fields like any other: written, read back and merged', () => {
		// Two elements on page 1, as the drawing editor stores them in a PDF's note.
		const box = { id: 'r1', type: 'rectangle', page: 1, map: 0, x: 100, y: 100, w: 50, h: 40, locked: true } as Annotation
		const target = { id: 'r2', type: 'ellipse', page: 1, map: 0, x: 300, y: 100, w: 50, h: 40 } as Annotation
		const both = stored({ ...base, annotations: [...base.annotations, box, target] })
		// (Read back whole: a field this version gives no meaning to would be kept the same way.)
		expect(both.annotations.find((a) => a.id === 'r1')).toEqual(box)
		// One side unlocks it, the other links it to the ellipse: both changes kept.
		const unlocked = stored({ ...both, annotations: both.annotations.map((a) => (a.id === 'r1' ? (({ locked: _, ...rest }) => rest)(a as Annotation & { locked?: boolean }) as Annotation : a)) })
		const linked = stored({ ...both, annotations: both.annotations.map((a) => (a.id === 'r1' ? ({ ...a, linkTo: 'r2' } as Annotation) : a)) })
		for (const [ours, theirs] of [
			[unlocked, linked],
			[linked, unlocked]
		]) {
			const { companion, conflicts } = mergeAnnotations(both, ours, theirs)
			expect(conflicts).toEqual([])
			expect(companion.annotations.find((a) => a.id === 'r1')).toEqual({ ...box, locked: undefined, linkTo: 'r2' } as unknown as Annotation)
			expect(companion.annotations.find((a) => a.id === 'r1')).not.toHaveProperty('locked')
		}
	})

	test('one changed on one side is that side’s, and one neither changed stays the same object', () => {
		const recoloured = highlight('h1', 5, 0, 'red')
		const mine = { ...base, annotations: [recoloured, base.annotations[1]] }
		const yours = { ...base, annotations: [base.annotations[0], base.annotations[1], highlight('t', 1, 0)] }
		for (const { companion, conflicts } of [mergeAnnotations(base, mine, yours), mergeAnnotations(base, yours, mine)]) {
			expect(companion.annotations[0]).toBe(recoloured)
			expect(companion.annotations[1]).toBe(base.annotations[1])
			expect(conflicts).toEqual([])
		}
	})

	test('a field both changed differently: ours, reported', () => {
		const mine = stored({ ...base, annotations: [{ ...base.annotations[0], color: 'red' }, base.annotations[1]] })
		const yours = stored({ ...base, annotations: [{ ...base.annotations[0], color: 'blue' }, base.annotations[1]] })
		const { companion, conflicts } = mergeAnnotations(base, mine, yours)
		expect(conflicts).toEqual(['h1'])
		expect(companion.annotations[0].color).toBe('red')
	})

	test('deleted on one side and changed on the other: kept, reported', () => {
		const deleted = stored({ ...base, annotations: [base.annotations[1]] })
		const changed = stored({ ...base, annotations: [{ ...base.annotations[0], color: 'red' }, base.annotations[1]] })
		for (const [ours, theirs] of [
			[deleted, changed],
			[changed, deleted]
		]) {
			const { companion, conflicts } = mergeAnnotations(base, ours, theirs)
			expect(conflicts).toEqual(['h1'])
			expect(companion.annotations.find((a) => a.id === 'h1')?.color).toBe('red')
		}
	})

	test('deleted on one side, untouched on the other: gone', () => {
		const deleted = stored({ ...base, annotations: [base.annotations[1]] })
		expect(mergeAnnotations(base, deleted, base).companion.annotations.map((a) => a.id)).toEqual(['h2'])
		expect(mergeAnnotations(base, base, deleted).companion.annotations.map((a) => a.id)).toEqual(['h2'])
	})

	test("their additions go after what they followed", () => {
		const mine = stored({ ...base, annotations: [...base.annotations, highlight('m', 1, 0)] })
		const yours = stored({ ...base, annotations: [base.annotations[0], highlight('t', 1, 0), base.annotations[1]] })
		expect(mergeAnnotations(base, mine, yours).companion.annotations.map((a) => a.id)).toEqual(['h1', 't', 'h2', 'm'])
	})

	test("the order is the note's (theirs), ours new ones where they stood", () => {
		const mine = stored({ ...base, annotations: [...base.annotations, highlight('m', 1, 0)] })
		const yours = stored({ ...base, annotations: [base.annotations[1], base.annotations[0]] })
		expect(mergeAnnotations(base, mine, yours).companion.annotations.map((a) => a.id)).toEqual(['h2', 'h1', 'm'])
	})

	test('an order we changed (brought to the front) stays, their additions where they stood', () => {
		const mine = stored({ ...base, annotations: [base.annotations[1], base.annotations[0]] })
		const yours = stored({ ...base, annotations: [...base.annotations, highlight('t', 1, 0)] })
		expect(mergeAnnotations(base, mine, yours).companion.annotations.map((a) => a.id)).toEqual(['h2', 'h1', 't'])
	})

	test('header fields merge field by field; broken lines from both are kept', () => {
		const mine = stored({ ...base, header: { ...base.header, roomToWrite: 0.5 }, broken: ['mine'] })
		const yours = stored({ ...base, header: { ...base.header, extra: 'x' }, broken: ['yours'] })
		const { companion } = mergeAnnotations(base, mine, yours)
		expect(companion.header).toMatchObject({ roomToWrite: 0.5, extra: 'x', pageMap: 0 })
		expect(companion.broken).toEqual(['mine', 'yours'])
	})

	test('kept crops follow the renumbering', () => {
		const cropped = stored({ ...base, header: { ...base.header, crops: { '4': [0, 0, 10, 10] } } })
		const { companion } = mergeAnnotations(base, desktop, cropped)
		expect(companion.header.crops).toEqual({ '3': [0, 0, 10, 10] })
	})
})

describe('one order for two lists (inNoteOrder)', () => {
	test('what the note has is in its order, whatever else is held stays where it stood', () => {
		expect(inNoteOrder(['a', 'b', 'c'], ['c', 'a', 'b'])).toEqual(['a', 'b', 'c'])
		expect(inNoteOrder(['b', 'a'], ['m1', 'a', 'm2', 'b', 'm3'])).toEqual(['m1', 'b', 'm2', 'a', 'm3'])
		expect(inNoteOrder(['first', 'a', 'after a', 'b', 'last'], ['a', 'mine', 'b'])).toEqual(['first', 'a', 'after a', 'mine', 'b', 'last'])
		expect(inNoteOrder(['a'], [])).toEqual(['a'])
		expect(inNoteOrder([], ['a'])).toEqual(['a'])
		// (An id held twice is one annotation.)
		expect(inNoteOrder(['a', 'b'], ['b', 'a', 'b', 'mine', 'mine'])).toEqual(['a', 'b', 'mine'])
	})

	test('any two lists: each id once, the note’s in its order, the others in theirs', () => {
		const random = seeded(11)
		const shuffled = (ids: string[]) => ids.map((id) => ({ id, at: random() })).sort((a, b) => a.at - b.at).map(({ id }) => id)
		const every = Array.from({ length: 12 }, (_, i) => `i${i}`)
		for (let round = 0; round < 500; round++) {
			const note = shuffled(every.filter(() => random() < 0.6))
			const held = shuffled(every.filter(() => random() < 0.6))
			const order = inNoteOrder(note, held)
			expect([...order].sort()).toEqual(every.filter((id) => note.includes(id) || held.includes(id)).sort())
			expect(order.filter((id) => note.includes(id))).toEqual(note)
			expect(order.filter((id) => !note.includes(id))).toEqual(held.filter((id) => !note.includes(id)))
		}
	})
})

describe('properties', () => {
	/** A random edit of a companion: recolour, move, delete or add highlights (in its own numbering). */
	function edit(random: () => number, c: Companion, tag: string): Companion {
		const annotations = c.annotations.flatMap((a): Annotation[] => {
			const roll = random()
			if (roll < 0.15) return []
			if (roll < 0.3) return [{ ...a, color: `${tag}-colour` }]
			if (roll < 0.4) return [{ ...a, page: 1 + Math.floor(random() * 5) }]
			return [a]
		})
		const added = Math.floor(random() * 3)
		for (let i = 0; i < added; i++) annotations.push(highlight(`${tag}${i}`, 1 + Math.floor(random() * 5), c.header.pageMap))
		return stored({ ...c, annotations })
	}

	test('merging with an unchanged side gives the changed side; merging a side with itself gives it', () => {
		const random = seeded(2)
		for (let round = 0; round < 300; round++) {
			const start = stored({ ...base, annotations: Array.from({ length: 6 }, (_, i) => highlight(`b${i}`, 1 + (i % 5), 0)) })
			const changed = random() < 0.3 ? stored(recordRemap(edit(random, start, 'x'), { id: 'r', pages: makeRemap(5, [{ op: 'delete', at: 1 + Math.floor(random() * 5) }]).pages, sha256: 'v2' })) : edit(random, start, 'x')
			expect(byId(mergeAnnotations(start, changed, start).companion)).toEqual(byId(changed))
			expect(byId(mergeAnnotations(start, start, changed).companion)).toEqual(byId(changed))
			expect(byId(mergeAnnotations(start, changed, changed).companion)).toEqual(byId(changed))
		}
	})

	test('with no conflicts, both orders give the same contents, and nothing is ever lost', () => {
		const random = seeded(6)
		for (let round = 0; round < 300; round++) {
			const start = stored({ ...base, annotations: Array.from({ length: 6 }, (_, i) => highlight(`b${i}`, 1 + (i % 5), 0)) })
			const a = edit(random, start, 'a')
			const b = random() < 0.5 ? stored(recordRemap(edit(random, start, 'b'), { id: 'r', pages: makeRemap(5, [{ op: 'delete', at: 1 + Math.floor(random() * 5) }]).pages, sha256: 'v2' })) : edit(random, start, 'b')
			const ab = mergeAnnotations(start, a, b)
			const ba = mergeAnnotations(start, b, a)
			if (!ab.conflicts.length) expect(byId(ab.companion)).toEqual(byId(ba.companion))
			expect([...ab.conflicts].sort()).toEqual([...ba.conflicts].sort())
			// Every annotation either side added is in the result, placed or not.
			const ids = new Set([...ab.companion.annotations, ...(ab.companion.unplaced ?? [])].map((x) => x.id))
			for (const side of [a, b]) for (const x of side.annotations) if (!start.annotations.some((s) => s.id === x.id)) expect(ids.has(x.id)).toBe(true)
			// Everything placed is in the merged numbering.
			for (const x of ab.companion.annotations) expect(x.map).toBe(ab.companion.header.pageMap)
		}
	})
})
