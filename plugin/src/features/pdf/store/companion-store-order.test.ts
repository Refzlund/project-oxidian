import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from 'bun:test'
import { LiveText } from '@oxidian/sync-client'
import { compileRunes, type CompiledRunes } from '../../../testing/rune-modules'
import { emptyCompanion, readCompanionNote, writeCompanionNote } from '../core/companion'
import type { Annotation } from '../core/types'
import { fakeVault } from '../testing/fake-vault'
import { twoDevices, type DeviceNote } from '../testing/two-devices'
import type { CompanionSource, CompanionStore as Store } from './companion-store.svelte'

/*
	Two people working in one PDF at the same moment, each device's store bound live to the companion note: what one
	deletes or changes stays so on both, and what nobody deleted stays there, however long a change takes to arrive.
	The first needs one order of the annotations on every device (`core/merge.ts` `inNoteOrder`), so no save moves the
	other's lines; the second that a version of an annotation leaves the note only as another is put in, or as somebody
	deletes it (`core/companion.ts` `linesOver`).
	→ GOTCHA: over a fast network, with one annotation changed at a time, a version tidied away was never missed. It
	  takes neighbours changed together, more than once, before the other device's changes arrive.
	→ NOTE: which of two devices' lines Yjs puts first is chance (a random client id), so a case that depends on it is
	  run several times over.
*/

const source: CompanionSource = { say: () => {}, fingerprint: async () => ({ sha256: 'abc', size: 100 }), pageCount: () => 2, texts: () => null }
const notePath = 'Paper.pdf.annotations.md'
const place = { page: 1, map: 0, x: 100, y: 520, w: 10, h: 10 }
const stroke = (id: string): Annotation => ({ id, type: 'stroke', ...place, points: [[0, 0, 0.5]] }) as Annotation

setDefaultTimeout(30_000)

let runes: CompiledRunes
let CompanionStore: typeof Store

beforeAll(async () => {
	runes = await compileRunes(import.meta.dir, ['companion-store'])
	;({ CompanionStore } = await runes.load<{ CompanionStore: typeof Store }>('companion-store'))
})
afterAll(() => runes.remove())

/** One device with the PDF open, bound live; its disk takes `writeMs` for each save. */
async function device(text: string, side: DeviceNote, writeMs: number) {
	const vault = fakeVault()
	const pdf = vault.pdf('Paper.pdf')
	vault.put(notePath, text)
	const process = vault.app.vault.process
	vault.app.vault.process = async (file, edit) => {
		if (writeMs) await Bun.sleep(writeMs)
		return process(file, edit)
	}
	const store = CompanionStore.open(vault.app as never, pdf as never, source)
	await store.ready
	let live: LiveText | null = null
	store.attachLive({ changed: () => live?.changed(), awareness: side.awareness, readOnly: false })
	live = new LiveText(side.note, { text: () => store.liveText(), incoming: (t) => store.liveIncoming(t), sent: (t) => store.liveSent(t) })
	return { vault, store }
}
type Device = Awaited<ReturnType<typeof device>>

/** Two devices with a note holding `annotations` (its text changed by `edit`), over a network of `delayMs` each way. */
async function pair(annotations: Annotation[], { delayMs = 15, writeMs = 0, edit = (text: string) => text } = {}) {
	const text = edit(writeCompanionNote(null, { ...emptyCompanion(), header: { ...emptyCompanion().header, sha256: 'abc', size: 100, pages: 2 }, annotations }, 'Paper.pdf'))
	const net = twoDevices(text, delayMs)
	const a = await device(text, net.a, writeMs)
	const b = await device(text, net.b, writeMs)
	/** Everything saved, sent and taken in on both. */
	const settle = async () => {
		for (let round = 0; round < 3; round++) {
			await a.store.flush()
			await b.store.flush()
			await net.quiet()
			await Bun.sleep(10 + writeMs)
		}
	}
	return { a, b, net, settle }
}

const ids = ({ store }: Device) => store.companion.annotations.map((annotation) => annotation.id)
const onDisk = ({ vault }: Device) => readCompanionNote(vault.text(notePath)!).companion.annotations.map((annotation) => annotation.id)
const times = (n: number) => Array.from({ length: n }, (_, i) => i)

describe('two people annotating one PDF', () => {
	test('annotations made at the same moment are in one order on both devices, on screen and on disk', async () => {
		const { a, b, settle } = await pair([stroke('s0')])
		a.store.add(stroke('a1'))
		b.store.add(stroke('b1'))
		await settle()
		expect([...ids(a)].sort()).toEqual(['a1', 'b1', 's0'])
		expect(ids(b)).toEqual(ids(a))
		a.store.add(stroke('a2'))
		await settle()
		expect(ids(b)).toEqual(ids(a))
		expect([onDisk(a), onDisk(b)]).toEqual([ids(a), ids(a)])
	})

	for (const when of ['at the same moment', 'offline'] as const) {
		for (const what of ['deleted', 'moved'] as const) {
			test(`a stroke ${what} ${when} as the other person draws stays ${what} on both`, async () => {
				await Promise.all(
					times(8).map(async (i) => {
						const { a, b, net, settle } = await pair([stroke('s0')])
						const [one, other] = i % 2 ? [b, a] : [a, b]
						one.store.add(stroke('mine'))
						one.store.add(stroke('mine too'))
						other.store.add(stroke('theirs'))
						await settle()
						// (Well apart, nothing else going on: with an order of its own, this save moved the other's lines, and
						// the next one here moves `theirs` back.)
						other.store.add(stroke('later'))
						await settle()

						if (when === 'offline') net.cut()
						one.store.add(stroke('drawn'))
						if (what === 'deleted') other.store.remove('theirs')
						else other.store.update('theirs', { x: 777 } as Partial<Annotation>)
						if (when === 'offline') {
							await one.store.flush()
							await other.store.flush()
							net.reconnect()
						}
						await settle()

						for (const { store } of [one, other]) {
							const theirs = store.companion.annotations.filter((x) => x.id === 'theirs')
							if (what === 'deleted') expect(theirs).toEqual([])
							else expect(theirs).toMatchObject([{ x: 777 }])
							expect(store.companion.annotations.map((x) => x.id)).toEqual(expect.arrayContaining(['s0', 'mine', 'mine too', 'later', 'drawn']))
							// (No older copy of it hides in the note, to come back later.)
							expect(store.companion.broken).toEqual([])
						}
					})
				)
			})
		}
	}

	const words = { ...stroke('both'), type: 'text', text: 'one' } as Annotation
	const pin = { ...stroke('both'), type: 'comment', thread: 'k3a9x2m1' } as Annotation
	const highlight = { id: 'both', type: 'highlight', page: 1, map: 0, color: 'yellow', style: 'highlight', quads: [[1, 1, 9, 9]], quote: { exact: 'words', prefix: '', suffix: '' } } as Annotation
	for (const [what, annotation, mine, theirs] of [
		['both moved', stroke('both'), { x: 200 }, { x: 300 }],
		['one moved and the other recoloured', stroke('both'), { x: 200 }, { stroke: 'blue' }],
		['both typed in', words, { text: 'one two' }, { text: 'one three' }],
		['both recoloured (a highlight)', highlight, { color: 'red' }, { color: 'blue' }],
		['both moved (a comment’s pin)', pin, { x: 200 }, { x: 300 }]
	] as [string, Annotation, Partial<Annotation>, Partial<Annotation>][]) {
		test(`an annotation ${what} at the same moment is one annotation, and stays gone once deleted, whoever deletes it`, async () => {
			await Promise.all(
				times(4).map(async (i) => {
					const { a, b, settle } = await pair([annotation, stroke('s1')])
					a.store.update('both', mine)
					b.store.update('both', theirs)
					await settle()
					const shown = (d: Device) => d.store.companion.annotations.find((x) => x.id === 'both')
					expect(shown(a)).toBeDefined()
					expect(shown(b)).toEqual(shown(a)!)
					expect([a.store.companion.broken, b.store.companion.broken]).toEqual([[], []])
					if (i > 1) {
						// (Both save more in between: neither takes a version of it out.)
						a.store.add(stroke('a2'))
						b.store.add(stroke('b2'))
						await settle()
						expect([onDisk(a).includes('both'), onDisk(b).includes('both')]).toEqual([true, true])
					}
					;(i % 2 ? a : b).store.remove('both')
					await settle()
					for (const d of [a, b]) {
						expect(ids(d)).not.toContain('both')
						expect(onDisk(d)).not.toContain('both')
					}
				})
			)
		})
	}

	test('two neighbours moved by both, again before the other’s move arrives: nobody deleted them, so both stay', async () => {
		// The shortest order of events that lost one (T) while a second version was tidied away by whoever saved next.
		const delayMs = 200
		const { a, b, net, settle } = await pair([stroke('t'), stroke('u')], { delayMs })
		// (Whose line comes first is Yjs's to say, by the client's number.)
		net.a.doc.clientID = 20
		net.b.doc.clientID = 10
		const move = ({ store }: Device, x: number, ...moved: string[]) =>
			store.change((c) => ({ ...c, annotations: c.annotations.map((x1) => (moved.includes(x1.id) ? ({ ...x1, x } as Annotation) : x1)) }))
		move(b, 201, 't', 'u')
		move(a, 202, 't')
		await Bun.sleep(delayMs / 2)
		move(a, 203, 't', 'u')
		await Bun.sleep(delayMs * 0.75)
		// (Each has the other's first move, not A's second.)
		expect(b.store.companion.annotations.map((x) => (x as { x?: number }).x)).not.toContain(203)
		move(a, 204, 'u')
		move(b, 205, 'u')
		await settle()
		for (const d of [a, b]) expect([ids(d), onDisk(d)]).toEqual([['t', 'u'], ['t', 'u']])
	})

	test('shapes moved by both with their neighbours, more often than a change takes to arrive: none is lost, and one deleted stays gone', async () => {
		let seed = 7
		const random = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) >> 8) / 0x7fffff
		// Shapes joined by arrows: moving a shape changes its arrows' lines with it. Moved by both; the last is `b`'s to delete.
		const [chain, together] = [['s1', 'a12', 's2', 'a23', 's3'], [['s1', 'a12'], ['a12', 's2', 'a23'], ['a23', 's3']]]
		await Promise.all(
			times(60).map(async () => {
				const { a, b, settle } = await pair([...chain.map(stroke), stroke('gone')], { delayMs: 250 })
				await Promise.all(
					[a, b].map(async ({ store }, who) => {
						for (const i of times(10)) {
							await Bun.sleep(180 * (0.4 + 1.2 * random()))
							const moved = together[Math.floor(random() * together.length)]
							store.change((c) => ({ ...c, annotations: c.annotations.map((x) => (moved.includes(x.id) ? ({ ...x, x: 1000 * (who + 1) + i } as Annotation) : x)) }))
							if (who && i === 5) store.remove('gone')
						}
					})
				)
				await settle()
				await settle()
				expect([...ids(a)].sort()).toEqual([...chain].sort())
				expect(b.store.companion.annotations).toEqual(a.store.companion.annotations)
				expect([...onDisk(b)].sort()).toEqual([...chain].sort())
			})
		)
	})

	test('a line pasted into the note by hand under an id it has: left alone, until that annotation is changed here', async () => {
		const pasted = '{"id":"s0","type":"stroke","page":1,"map":0,"x":500,"y":520,"w":10,"h":10,"points":[[0,0,0.5]]}'
		const { a, b, settle } = await pair([stroke('s0'), stroke('s1')])
		a.vault.put(notePath, a.vault.text(notePath)!.replace(/(\{"id":"s1".*)/, `$1\n${pasted}`))
		await settle()
		for (const round of times(2)) {
			a.store.add(stroke(`a${round}`))
			b.store.add(stroke(`b${round}`))
			await settle()
		}
		for (const d of [a, b]) {
			expect(d.vault.text(notePath)!.split(pasted)).toHaveLength(2)
			expect(d.store.companion.annotations.filter((x) => x.id === 's0')).toMatchObject([{ x: 100 }])
		}
		b.store.update('s0', { x: 7 } as Partial<Annotation>)
		await settle()
		for (const d of [a, b]) expect(d.vault.text(notePath)).not.toContain(pasted)
	})

	test('a line from a newer version, which neither can read, is kept as it is, once, while both draw and save', async () => {
		const newer = '{"id":"t","type":"stamp","page":1,"map":0,"from":"a newer Oxidian"}'
		await Promise.all(
			times(8).map(async () => {
				// (Among the annotations, as the newer version writes it: each save here puts it after them.)
				const { a, b, settle } = await pair([stroke('s0'), stroke('s1')], { edit: (text) => text.replace(/\n(\{"id":"s1")/, `\n${newer}\n$1`) })
				expect(a.store.companion.broken).toEqual([newer])
				for (const round of times(3)) {
					a.store.add(stroke(`a${round}`))
					b.store.add(stroke(`b${round}`))
					b.store.update('s0', { x: round } as Partial<Annotation>)
					await settle()
				}
				for (const d of [a, b]) {
					expect(d.store.companion.broken).toEqual([newer])
					expect(d.vault.text(notePath)!.split(newer)).toHaveLength(2)
					expect(ids(d)).toHaveLength(8)
				}
			})
		)
	})

	test('any quick work by both at once, a slow disk: nothing deleted comes back, nothing vanishes, no edit is undone', async () => {
		// Each changes only what it made, and both change the two they share (`t`, `u`).
		let seed = 1
		const random = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) >> 8) / 0x7fffff
		await Promise.all(
			times(24).map(async () => {
				const { a, b, settle } = await pair([stroke('t'), stroke('u')], { delayMs: 20, writeMs: 30 })
				const want = new Map<string, number>()
				await Promise.all(
					[a, b].map(async ({ store }, who) => {
						const own: string[] = []
						for (let i = 0; i < 22; i++) {
							const pick = random()
							if (pick < 0.25) store.update(pick < 0.12 ? 't' : 'u', { x: Math.floor(random() * 900) } as Partial<Annotation>)
							else if (pick < 0.75 || !own.length) {
								const id = `n${who}-${i}`
								store.add(stroke(id))
								own.push(id)
								want.set(id, place.x)
							} else if (pick < 0.85) {
								store.update(own.at(-1)!, { x: 1000 + i } as Partial<Annotation>)
								want.set(own.at(-1)!, 1000 + i)
							} else {
								const id = own.pop()!
								store.remove(id)
								want.delete(id)
							}
							await Bun.sleep(random() * 90)
						}
					})
				)
				await settle()
				await settle()
				const shown = a.store.companion.annotations.map((x) => [x.id, (x as { x?: number }).x])
				expect(b.store.companion.annotations.map((x) => [x.id, (x as { x?: number }).x])).toEqual(shown)
				expect(shown.map(([id]) => id).sort()).toEqual(['t', 'u', ...want.keys()].sort())
				expect(shown.filter(([id, x]) => want.has(id as string) && want.get(id as string) !== x)).toEqual([])
			})
		)
	})
})
