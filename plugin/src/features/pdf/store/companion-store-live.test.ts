import { afterAll, afterEach, beforeAll, describe, expect, setDefaultTimeout, setSystemTime, spyOn, test } from 'bun:test'
import { LiveText } from '@oxidian/sync-client'
import { compileRunes, type CompiledRunes } from '../../../testing/rune-modules'
import { throwingPlaces, throwingView, until } from '../../../testing/throwing-view'
import { readCompanionNote, writeCompanionNote, emptyCompanion } from '../core/companion'
import { splitAbove } from '../core/companion-parts'
import { companionNoteMerge } from '../core/note-merge'
import type { Annotation, Companion } from '../core/types'
import { fakeVault } from '../testing/fake-vault'
import { twoDevices, type DeviceNote } from '../testing/two-devices'
import type { CompanionSource, CompanionStore as Store } from './companion-store.svelte'
import type { LiveLink } from '../../../shared/live-view'

/*
	A PDF's companion note bound live on two devices: each device's store behind `LiveText`, as `PdfView` binds it
	(`liveFile`/`liveText`/`liveIncoming`/`liveSent`), over a network that takes 40 ms each way. A finished annotation
	reaches the other device's store in about one trip, not after the 1.5 s save and a file sync.
*/

const source: CompanionSource = { say: () => {}, fingerprint: async () => ({ sha256: 'abc', size: 100 }), pageCount: () => 2, texts: () => null }

const stroke = (id: string, page: number, x = 100): Annotation => ({ id, type: 'stroke', page, map: 0, x, y: 520, w: 10, h: 10, points: [[0, 0, 0.5]] }) as Annotation

const notePath = 'Paper.pdf.annotations.md'
const delayMs = 40

// Two devices over a 700-stroke companion, settling several rounds: about 1–2 s each alone, past bun's 5 s default
// when the machine runs other suites at once. A hang still fails, later.
setDefaultTimeout(20_000)

let runes: CompiledRunes
let CompanionStore: typeof Store
let disagreeSettleMs: number

beforeAll(async () => {
	runes = await compileRunes(import.meta.dir, ['companion-store'])
	;({ CompanionStore, disagreeSettleMs } = await runes.load<{ CompanionStore: typeof Store; disagreeSettleMs: number }>('companion-store'))
})
afterAll(() => runes.remove())
// (A test that moves the clock past `disagreeSettleMs` puts it back.)
afterEach(() => setSystemTime())

/** The clock moves past `disagreeSettleMs`: no note changed elsewhere lately, as far as the store can tell. */
const settleTimePasses = () => setSystemTime(new Date(Date.now() + disagreeSettleMs + 1_000))

/** One device: its vault (with the note as both devices have it), its store, and the store bound through `LiveText`. */
async function device(text: string, side: DeviceNote) {
	const vault = fakeVault()
	const pdf = vault.pdf('Paper.pdf')
	vault.put(notePath, text)
	const store = CompanionStore.open(vault.app as never, pdf as never, source)
	await store.ready
	let live: LiveText | null = null
	const link: LiveLink = { changed: () => live?.changed(), awareness: side.awareness, readOnly: side.note.level === 'read' }
	store.attachLive(link)
	const bound = throwingView({ text: () => store.liveText(), incoming: (t) => store.liveIncoming(t), sent: (t) => store.liveSent(t), failing: (now) => store.liveFailing(now) })
	live = new LiveText(side.note, bound.view)
	return { vault, store, live, link, throws: bound.throws, doc: side.doc }
}

/** Two devices with the same companion note, bound live. */
async function pair(level: ['edit' | 'read', 'edit' | 'read'] = ['edit', 'edit']) {
	const text = writeCompanionNote(null, { ...emptyCompanion(), header: { ...emptyCompanion().header, sha256: 'abc', size: 100, pages: 2 }, annotations: [stroke('s0', 1)] }, 'Paper.pdf')
	const net = twoDevices(text, delayMs, level)
	const a = await device(text, net.a)
	const b = await device(text, net.b)
	return { net, a, b }
}

const ids = (store: Store) => store.companion.annotations.map((a) => a.id)

/** Waits (polling each ms) until `ready` holds; how long that took. */
async function timeUntil(ready: () => boolean, limit = 3000): Promise<number> {
	const start = performance.now()
	while (!ready()) {
		if (performance.now() - start > limit) throw new Error('never happened')
		await Bun.sleep(1)
	}
	return performance.now() - start
}

describe('a PDF companion note bound live', () => {
	test('only a companion in one note, whole here, is bound', async () => {
		const vault = fakeVault()
		const pdf = vault.pdf('Paper.pdf')
		const store = CompanionStore.open(vault.app as never, pdf as never, source)
		await store.ready
		const told: (string | null)[] = []
		store.onLiveFile(() => told.push(store.liveFile()))
		// No note yet: nothing to bind; the first annotation makes it, and the panes are told.
		expect(store.liveFile()).toBe(null)
		store.add(stroke('s1', 1))
		await store.flush()
		expect(store.liveFile()).toBe(notePath)
		expect(told).toEqual([notePath])
		await store.close(source)
	})

	test('a mark drawn here that is deleted there goes, though something else drawn here isn’t saved yet', async () => {
		const { net, a, b } = await pair()
		// (As a stroke comes from the page: its points worked out from its height, 7.36 − 4.43 and so on.)
		a.store.add({ ...stroke('mine', 1), h: 7.36, points: [[0, 7.36 - 4.43, 0.5], [3, 7.36 - 6.88, 0.5]] } as unknown as Annotation)
		await timeUntil(() => ids(b.store).includes('mine'))
		await net.quiet()
		// (Words written beside the marks: the note is read again, and the marks shown stay the ones held.)
		const words = '\nWords beside the marks.\n'
		a.store.liveIncoming(b.store.liveText() + words)
		b.store.remove('mine')
		await b.store.flush()
		// (The deletion is on its way as this is drawn, and meets it unsaved.)
		a.store.add(stroke('next', 1))
		a.store.liveIncoming(b.store.liveText() + words)
		expect(ids(a.store).sort()).toEqual(['next', 's0'])
		await net.quiet()
		await Promise.all([a.store.flush(), b.store.flush()])
		await net.quiet()
		expect([ids(a.store).sort(), ids(b.store).sort()]).toEqual([['next', 's0'], ['next', 's0']])
		await a.store.close(source)
		await b.store.close(source)
	})

	test('a mark drawn and deleted here stays deleted when another’s change arrives before that is saved', async () => {
		const { net, a, b } = await pair()
		a.store.add({ ...stroke('mine', 1), h: 7.36, points: [[0, 7.36 - 4.43, 0.5], [3, 7.36 - 6.88, 0.5]] } as unknown as Annotation)
		await timeUntil(() => ids(b.store).includes('mine'))
		await net.quiet()
		b.store.add(stroke('theirs', 1))
		await b.store.flush()
		a.store.remove('mine')
		a.store.liveIncoming(b.store.liveText())
		expect(ids(a.store).sort()).toEqual(['s0', 'theirs'])
		await net.quiet()
		await Promise.all([a.store.flush(), b.store.flush()])
		await net.quiet()
		expect([ids(a.store).sort(), ids(b.store).sort()]).toEqual([['s0', 'theirs'], ['s0', 'theirs']])
		await a.store.close(source)
		await b.store.close(source)
	})

	test('a finished annotation reaches the other device within about one network trip, and both files follow', async () => {
		const { net, a, b } = await pair()
		a.store.add(stroke('s1', 2))
		const took = await timeUntil(() => ids(b.store).includes('s1'))
		// One trip is 40 ms; the 1.5 s save and a file sync were what it took before.
		expect(took).toBeLessThan(200)
		await net.quiet()
		await a.store.flush()
		await b.store.flush()
		const onA = a.vault.text(notePath)!
		const onB = b.vault.text(notePath)!
		expect(onB).toBe(onA)
		expect(readCompanionNote(onB).companion.annotations.map((x) => x.id)).toEqual(['s0', 's1'])
		expect(net.a.doc.getText('content').toString()).toBe(onA)
		await a.store.close(source)
		await b.store.close(source)
	})

	test('a change arriving while a save waits on the file is kept, never written over or taken for a deletion', async () => {
		const { net, a, b } = await pair()
		// B's save of its own change waits on the file (a slow disk, a sync client's lock) while A's change arrives.
		b.vault.beforeNextWrite(async () => {
			a.store.add(stroke('fromA', 2))
			await timeUntil(() => ids(b.store).includes('fromA'))
		})
		b.store.add(stroke('fromB', 1))
		await timeUntil(() => ids(a.store).includes('fromB'))
		await net.quiet()
		await a.store.flush()
		await b.store.flush()
		await net.quiet()
		for (const side of [a, b]) {
			expect(ids(side.store).sort()).toEqual(['fromA', 'fromB', 's0'])
			expect(readCompanionNote(side.vault.text(notePath)!).companion.annotations.map((x) => x.id).sort()).toEqual(['fromA', 'fromB', 's0'])
		}
		expect(net.a.doc.getText('content').toString()).toBe(net.b.doc.getText('content').toString())
		await a.store.close(source)
		await b.store.close(source)
	})

	test('a comment written while another device’s change arrives, after it hit the disk, is kept on both (QA4)', async () => {
		const { net, a, b } = await pair()
		const comment = '\n> [!note] B: a comment\n'
		// B's comment is on disk; before B's write hears it's done, A's annotation arrives (live, and the file follows).
		b.vault.afterNextProcess(async () => {
			a.store.add(stroke('fromA', 2))
			await timeUntil(() => ids(b.store).includes('fromA'))
		})
		await b.store.writeComments((text) => [{ from: text.length, to: text.length, insert: comment }])
		await net.quiet()
		await a.store.flush()
		await b.store.flush()
		await net.quiet()
		for (const side of [a, b]) {
			const onDisk = side.vault.text(notePath)!
			expect(onDisk.includes('B: a comment')).toBe(true)
			expect(onDisk.split('B: a comment').length).toBe(2)
			expect(readCompanionNote(onDisk).companion.annotations.map((x) => x.id).sort()).toEqual(['fromA', 's0'])
			expect(side.store.noteText).toBe(onDisk)
		}
		expect(net.a.doc.getText('content').toString()).toBe(b.vault.text(notePath)!)
		await a.store.close(source)
		await b.store.close(source)
	})

	test('two people changing different annotations at the same moment both keep their change', async () => {
		const { net, a, b } = await pair()
		a.store.add(stroke('fromA', 1))
		b.store.update('s0', { x: 300 } as Partial<Annotation>)
		await net.quiet()
		await a.store.flush()
		await b.store.flush()
		await net.quiet()
		for (const side of [a, b]) {
			expect(ids(side.store).sort()).toEqual(['fromA', 's0'])
			expect(side.store.companion.annotations.find((x) => x.id === 's0')!.x).toBe(300)
		}
		expect(a.vault.text(notePath)).toBe(b.vault.text(notePath))
		await a.store.close(source)
		await b.store.close(source)
	})

	test('someone who may only read sees the others’ annotations live, and their own commit path does nothing', async () => {
		const { net, a, b } = await pair(['edit', 'read'])
		expect(b.store.reader).toBe(true)
		expect(b.store.readOnly).toBe(true)
		const docBefore = net.b.doc.getText('content').toString()
		// Refused here, and nothing reaches the live document or the file.
		expect(b.store.add(stroke('reader', 1))).toBe(false)
		expect(b.store.update('s0', { x: 999 } as Partial<Annotation>)).toBe(false)
		await expect(b.store.saveChange((c) => c)).rejects.toThrow('only read')
		await net.quiet()
		expect(net.a.doc.getText('content').toString()).toBe(docBefore)
		expect(b.vault.writes.filter((p) => p === notePath)).toEqual([])
		// What the writer commits still reaches the reader, and the reader's file follows the document.
		a.store.add(stroke('s1', 1))
		await timeUntil(() => ids(b.store).includes('s1'))
		await net.quiet()
		await b.store.flush()
		expect(b.vault.text(notePath)).toBe(net.b.doc.getText('content').toString())
		await a.store.close(source)
		await b.store.close(source)
	})

	test('someone a pane says may only read (the PDF’s own presence, the note not bound) can change nothing', async () => {
		const vault = fakeVault()
		const pdf = vault.pdf('Paper.pdf')
		vault.put(notePath, writeCompanionNote(null, { ...emptyCompanion(), annotations: [stroke('s0', 1)] }, 'Paper.pdf'))
		const store = CompanionStore.open(vault.app as never, pdf as never, source)
		await store.ready
		const pane = {}
		store.setReader(pane, true)
		expect(store.reader).toBe(true)
		// Every way in refuses: the editor's, the highlight pop-up's and the sidebar's (`change`, `add`), a comment's pin.
		expect(store.add(stroke('s1', 1))).toBe(false)
		expect(store.change((c) => ({ ...c, annotations: [] }))).toBe(false)
		await expect(store.saveChange((c) => c)).rejects.toThrow('only read')
		await expect(store.writeComments(() => [])).rejects.toThrow('only read')
		await store.flush()
		expect(vault.writes).toEqual([])
		store.setReader(pane, false)
		expect(store.add(stroke('s1', 1))).toBe(true)
		await store.close(source)
	})

	test('a late save of an older text coming back from disk is not taken for an edit', async () => {
		const { net, a, b } = await pair()
		const older = b.vault.text(notePath)!
		a.store.add(stroke('s1', 1))
		await timeUntil(() => ids(b.store).includes('s1'))
		await net.quiet()
		// (Another pane's save of the note, older than what arrived live since, lands on disk.)
		b.vault.put(notePath, older)
		await Bun.sleep(20)
		await b.store.flush()
		await net.quiet()
		expect(ids(b.store)).toEqual(['s0', 's1'])
		expect(ids(a.store)).toEqual(['s0', 's1'])
		await a.store.close(source)
		await b.store.close(source)
	})

	test('an edit made on disk by another app while bound is merged and sent to the others', async () => {
		const { net, a, b } = await pair()
		const current = b.vault.text(notePath)!
		const companion = readCompanionNote(current).companion
		b.vault.put(notePath, writeCompanionNote(current, { ...companion, annotations: [...companion.annotations, stroke('byHand', 2)] }, 'Paper.pdf'))
		await timeUntil(() => ids(a.store).includes('byHand'))
		await net.quiet()
		expect(ids(b.store)).toEqual(['s0', 'byHand'])
		await a.store.close(source)
		await b.store.close(source)
	})

	for (const when of ['nothing changed here', 'a save finds it there'])
		test(`the annotations of another PDF put over these by a program are shown, and none of them goes to the others where sync says so: ${when}`, async () => {
			const { net, a, b } = await pair()
			const asked: string[] = []
			b.store.attachLive(null, b.link)
			const link: LiveLink = {
				...b.link,
				mayTakeIn: async (now) => {
					asked.push(now)
					// (Let go of by the time it says no: `ViewBindings`.)
					b.live.release()
					b.store.attachLive(null, link)
					return false
				}
			}
			b.store.attachLive(link)
			const current = b.vault.text(notePath)!
			const other = writeCompanionNote(current, { ...readCompanionNote(current).companion, annotations: [stroke('hers', 1)] }, 'Paper.pdf')
			if (when === 'nothing changed here') b.vault.put(notePath, other)
			else {
				// (Written with no word of it yet: the save is the first to find it.)
				b.vault.quiet(notePath, other)
				b.store.add(stroke('new', 1))
			}
			await timeUntil(() => ids(b.store).includes('hers'))
			await b.store.flush()
			await net.quiet()
			expect(asked).toEqual([other])
			expect(readCompanionNote(b.vault.text(notePath)!).companion.annotations.map((x) => x.id)).toContain('hers')
			expect(b.doc.getText('content').toString()).not.toContain('hers')
			expect(ids(a.store)).not.toContain('hers')
			await a.store.close(source)
			await b.store.close(source)
		})

	/*
		An error in one device's view of the annotations. Up to 0.9.6 one as another person's text arrived took it as read:
		the next annotation here wrote the old note over theirs, for everybody. And nothing of the note was stored or sent any
		more (`LiveText`).
	*/
	describe('an error in one of the two views', () => {
		type Side = Awaited<ReturnType<typeof device>>
		const sent = (side: Side) => readCompanionNote(side.doc.getText('content').toString()).companion.annotations.map((x) => x.id).sort()
		/** The live notes of `sides` hold `expected` at least. */
		const reached = async (sides: Side[], expected: string[]) => {
			await until(() => sides.every((side) => expected.every((id) => sent(side).includes(id))))
			for (const side of sides) expect(sent(side)).toEqual(expect.arrayContaining(expected))
		}
		/** Every one of `sides` shows `expected`, and its live note and its file hold them, once each. */
		const allHave = async (sides: Side[], expected: string[]) => {
			const have = () => sides.map((side) => [ids(side.store).sort(), sent(side), readCompanionNote(side.vault.text(notePath)!).companion.annotations.map((x) => x.id).sort()])
			const wanted = sides.map(() => [expected, expected, expected])
			await until(() => JSON.stringify(have()) === JSON.stringify(wanted))
			expect(have()).toEqual(wanted)
		}
		/** The console's errors are read by the tests, not shown. */
		const quietly = async (act: () => Promise<void>) => {
			const said = spyOn(console, 'error').mockImplementation(() => {})
			try {
				await act()
				return said.mock.calls.map((call) => String(call[0]))
			} finally {
				said.mockRestore()
			}
		}

		test.each(throwingPlaces)('%s: nobody loses an annotation, and the note goes on being sent', async (place) => {
			await quietly(async () => {
				const { net, a, b } = await pair()
				net.cut()
				a.store.add(stroke('hers1', 1))
				b.store.add(stroke('his1', 1))
				await until(() => sent(a).includes('hers1') && sent(b).includes('his1'))
				a.throws.add(place)
				net.reconnect()
				// (Her note has his annotation whatever her view does, and she goes on annotating.)
				await reached([a, b], ['s0', 'his1'])
				a.store.add(stroke('hers2', 1))
				b.store.add(stroke('his2', 2))
				await reached([a, b], ['s0', 'his1', 'his2'])
				a.throws.clear()
				a.store.add(stroke('hers3', 2))
				await allHave([a, b], ['hers1', 'hers2', 'hers3', 'his1', 'his2', 's0'])
				await a.store.close(source)
				await b.store.close(source)
			})
		})

		test.each(['deleted', 'renamed to another name'])('a note %s while its change couldn’t be read, or was being read, isn’t waited for any more; also one never read', async (how) => {
			await quietly(async () => {
				for (const during of [false, true]) {
					for (const isFirst of [false, true]) {
						const vault = fakeVault()
						const pdf = vault.pdf('Paper.pdf')
						if (!isFirst) vault.put(notePath, writeCompanionNote(null, emptyCompanion(), 'Paper.pdf'))
						const store = CompanionStore.open(vault.app as never, pdf as never, source)
						await store.ready
						const files = vault.app.vault
						const read = files.read
						let fail = () => {}
						files.read = async () => new Promise((_, reject) => (fail = () => reject(new Error('put in by a test'))))
						vault.put(notePath, '---\ntag: one\n---\n')
						await Bun.sleep(5)
						if (!during) {
							fail()
							await Bun.sleep(5)
						}
						expect(store.liveUnread()).toBe(true)
						if (how === 'deleted') vault.remove(notePath)
						else vault.rename(notePath, 'Something else.md')
						if (during) fail()
						await Bun.sleep(5)
						expect(store.liveUnread()).toBe(false)
						// (Back under its name, it is waited for again until it was read.)
						if (how !== 'deleted') {
							vault.rename('Something else.md', notePath)
							expect(store.liveUnread()).toBe(true)
						}
						files.read = read
						await store.close(source)
					}
				}
			})
		})

		test('the store says that the note’s file changed until it has read it, also where reading it fails: then until a save has met it', async () => {
			await quietly(async () => {
				const { a, b } = await pair()
				const files = a.vault.app.vault
				const read = files.read
				const elsewhere = (tag: string) => a.vault.put(notePath, a.vault.text(notePath)!.replace(/^---\n(tag: .*\n)?/, `---\ntag: ${tag}\n`))
				expect(a.store.liveUnread()).toBe(false)
				let release = () => {}
				files.read = async (file) => (await new Promise<void>((done) => (release = done)), read(file))
				elsewhere('one')
				expect(a.store.liveUnread()).toBe(true)
				await Bun.sleep(5)
				expect(a.store.liveUnread()).toBe(true)
				files.read = read
				release()
				await until(() => !a.store.liveUnread())
				expect(a.store.liveText()).toStartWith('---\ntag: one\n')

				// (Read after all, with nothing saved here.)
				files.read = async () => Promise.reject(new Error('put in by a test'))
				elsewhere('three')
				await Bun.sleep(5)
				expect(a.store.liveUnread()).toBe(true)
				files.read = read
				elsewhere('four')
				await until(() => !a.store.liveUnread())
				expect(a.store.liveText()).toStartWith('---\ntag: four\n')

				files.read = async () => Promise.reject(new Error('put in by a test'))
				elsewhere('two')
				await Bun.sleep(5)
				expect(a.store.liveUnread()).toBe(true)
				a.store.add(stroke('hers1', 1))
				await until(() => !a.store.liveUnread())
				expect(a.store.liveText()).toStartWith('---\ntag: two\n')
				files.read = read
				await a.store.close(source)
				await b.store.close(source)
			})
		})

		test('a comment written while the view throws is kept, beside what the others changed meanwhile', async () => {
			await quietly(async () => {
				const { a, b } = await pair()
				a.throws.add('before a text is taken in')
				b.store.add(stroke('his1', 1))
				await reached([a], ['his1'])
				await a.store.writeComments((text) => [{ from: text.length, to: text.length, insert: '\n> [!note] hers: a comment\n' }])
				b.store.add(stroke('his2', 2))
				await reached([a], ['his2'])
				a.throws.clear()
				a.store.add(stroke('hers1', 1))
				await allHave([a, b], ['hers1', 'his1', 'his2', 's0'])
				for (const side of [a, b]) expect(side.doc.getText('content').toString().split('hers: a comment')).toHaveLength(2)
				await a.store.close(source)
				await b.store.close(source)
			})
		})

		test('what is saved here and not sent yet is said to be, as another\'s text is taken in after an error', async () => {
			const { net, a, b } = await pair()
			const start = a.store.liveText()
			net.cut()
			a.live.close()
			b.store.add(stroke('his1', 1))
			await until(() => sent(b).includes('his1'))
			a.store.liveSent(start)
			a.store.liveFailing(true)
			a.store.add(stroke('hers1', 1))
			await a.store.flush()
			expect(a.store.liveIncoming(b.store.liveText())).toBe(true)
			expect(ids(a.store).sort()).toEqual(['hers1', 'his1', 's0'])
			// (Nothing more to send once it has them both.)
			expect(a.store.liveIncoming(a.store.liveText())).toBe(false)
			await a.store.close(source)
			await b.store.close(source)
		})

		test('an error of what shows the annotations stops neither the others, nor the save and the sending', async () => {
			const said = await quietly(async () => {
				const { a, b } = await pair()
				let told = 0
				for (const stop of [a.store.subscribe, a.store.onNoteText]) {
					stop.call(a.store, () => {
						throw new TypeError('put in by a test')
					})
					stop.call(a.store, () => void told++)
				}
				b.store.add(stroke('his1', 1))
				await allHave([a, b], ['his1', 's0'])
				expect(told).toBeGreaterThanOrEqual(2)
				a.store.add(stroke('hers1', 1))
				await allHave([a, b], ['hers1', 'his1', 's0'])
				await a.store.close(source)
				await b.store.close(source)
			})
			expect(said.length).toBeGreaterThan(0)
			expect(said.join('\n')).not.toContain('put in by a test')
		})

		test('an annotation that can\'t be written is kept, and saved and sent once it can be', async () => {
			await quietly(async () => {
				const { a, b } = await pair()
				let throws = true
				const odd = { ...stroke('odd', 1), get y() { if (throws) throw new TypeError('put in by a test'); return 5 } } as Annotation
				a.store.add(odd)
				await a.store.flush()
				b.store.add(stroke('his1', 1))
				await reached([a, b], ['his1', 's0'])
				throws = false
				await a.store.flush()
				await allHave([a, b], ['his1', 'odd', 's0'])
				await a.store.close(source)
				await b.store.close(source)
			})
		})
	})
})

test('without sync, a change from elsewhere that can\'t be merged isn\'t written over by the next save', async () => {
	const said = spyOn(console, 'error').mockImplementation(() => {})
	try {
		const vault = fakeVault()
		const pdf = vault.pdf('Paper.pdf')
		const start = writeCompanionNote(null, { ...emptyCompanion(), annotations: [stroke('s0', 1)] }, 'Paper.pdf')
		vault.put(notePath, start)
		const store = CompanionStore.open(vault.app as never, pdf as never, source)
		await store.ready
		let throws = true
		// (It throws as it is merged, and never as it is written.)
		const merging = () => /[\\/]core[\\/]merge\.ts/.test(String(new Error('where').stack))
		const odd = { ...stroke('s0', 1, 300), get y() { if (throws && merging()) throw new TypeError('put in by a test'); return 5 } } as Annotation
		store.change((c) => ({ ...c, annotations: [odd] }))
		const theirs = writeCompanionNote(start, { ...emptyCompanion(), annotations: [{ ...stroke('s0', 1), color: '#00ff00' } as Annotation, stroke('his', 2)] }, 'Paper.pdf')
		vault.put(notePath, theirs)
		for (let i = 0; i < 3; i++) {
			await Bun.sleep(5)
			await store.flush()
		}
		expect(vault.text(notePath)).toBe(theirs)
		expect(store.error).toContain('put in by a test')
		throws = false
		await store.flush()
		expect(ids(store).sort()).toEqual(['his', 's0'])
		expect(readCompanionNote(vault.text(notePath)!).companion.annotations.map((x) => [x.id, x.x]).sort()).toEqual([['his', 100], ['s0', 300]])
		await store.close(source)
	} finally {
		said.mockRestore()
	}
})

describe('a companion in parts, and live binding', () => {
	/** A stroke of 120 points: 700 of them over 140 pages fill a note past 1 MB, so the next save splits it. */
	const inked = (id: string, page: number): Annotation => ({ ...stroke(id, page), points: Array.from({ length: 120 }, (_, i) => [i * 1.37, (i * 7) % 23, 0.5 + (i % 5) / 10]) }) as Annotation
	const textbook = () => writeCompanionNote(null, { ...emptyCompanion(), annotations: Array.from({ length: 700 }, (_, i) => inked(`s${i}`, 1 + (i % 140))) }, 'Paper.pdf')
	const partPaths = ['Paper.pdf.annotations 51-100.md', 'Paper.pdf.annotations 101-150.md']
	const big = { ...source, fingerprint: async () => null, pageCount: () => 140 }

	/** Puts `text` in the note's document as a save the server took in (sent on to the other device's document). */
	const serverTakes = (side: DeviceNote, text: string) => {
		const content = side.doc.getText('content')
		if (content.toString() === text) return
		side.doc.transact(() => {
			content.delete(0, content.length)
			content.insert(0, text)
		})
	}

	/**
	 * A save of the main note the server hasn't had (the disk off what it last agreed) goes into the document, merged
	 * with what the server has as sync merges a note no editor holds (`companionNoteMerge`), and the merge is written
	 * to the device's disk, as sync writes it.
	 */
	const sendSave = (side: DeviceNote, vault: ReturnType<typeof fakeVault>, state: { agreed: string | null }) => {
		const disk = vault.text(notePath)
		if (disk === null || disk === state.agreed) return
		const doc = side.doc.getText('content').toString()
		const merged = state.agreed === null ? disk : (companionNoteMerge(state.agreed, disk, doc) ?? disk)
		serverTakes(side, merged)
		if (merged !== disk) vault.put(notePath, merged)
		state.agreed = merged
	}

	/**
	 * One device with the PDF open, bound as sync binds it: while `liveFile` names the note, and let go when it stops
	 * (`ViewBindings.unbind`: the last send, then the live document written over the file, as `close` does). Opening
	 * merges a save of the main note the server hasn't had (the disk off what it last agreed, `agreed`) into the
	 * document, as sync's opening does. `docAtLetGo` is what the document held when it was let go.
	 */
	async function device(side: DeviceNote, files: Record<string, string>, reopening?: { vault: ReturnType<typeof fakeVault>; state: { agreed: string | null } }) {
		const vault = reopening?.vault ?? fakeVault()
		const pdf = reopening ? vault.app.vault.getFileByPath('Paper.pdf') : vault.pdf('Paper.pdf')
		if (!reopening) for (const [path, text] of Object.entries(files)) vault.put(path, text)
		const store = CompanionStore.open(vault.app as never, pdf as never, big)
		await store.ready
		let live: LiveText | null = null
		let link: LiveLink | null = null
		const state = { bound: false, binds: 0, letGo: 0, agreed: reopening ? reopening.state.agreed : (files[notePath] ?? null), docAtLetGo: null as string | null, fileAtLetGo: null as string | null }
		const bind = () => {
			sendSave(side, vault, state)
			const own: LiveLink = { changed: () => live?.changed(), awareness: side.awareness, readOnly: false }
			link = own
			store.attachLive(own)
			live = new LiveText(side.note, { text: () => store.liveText(), incoming: (t) => store.liveIncoming(t), sent: (t) => store.liveSent(t), valid: () => store.liveFile() === notePath })
			state.bound = true
			state.binds++
		}
		const letGo = () => {
			live!.sync()
			live!.close()
			store.attachLive(null, link)
			live = null
			state.bound = false
			state.letGo++
			state.docAtLetGo = side.doc.getText('content').toString()
			state.fileAtLetGo = vault.text(notePath)
			vault.put(notePath, state.docAtLetGo)
			state.agreed = state.docAtLetGo
		}
		if (store.liveFile()) bind()
		store.onLiveFile(() => {
			const file = store.liveFile()
			if (file && !live) bind()
			else if (!file && live) letGo()
		})
		return { side, vault, store, state }
	}
	type Device = Awaited<ReturnType<typeof device>>

	/**
	 * File sync from one device to the other. A part is copied (or, gone there, removed here): no merge, the last
	 * copy wins. The main note: a save the server hasn't had is merged into its document first (`sendSave`), and the
	 * server's text reaches the other device's disk unless that device holds the note bound (it arrives live then).
	 */
	const carry = (from: Device, to: Device, paths: readonly string[]) => {
		for (const path of paths) {
			if (path === notePath) {
				if (!from.state.bound) sendSave(from.side, from.vault, from.state)
				const server = from.side.doc.getText('content').toString()
				if (!to.state.bound && to.vault.text(notePath) !== server) {
					to.vault.put(notePath, server)
					to.state.agreed = server
				}
				continue
			}
			const text = from.vault.text(path)
			if (text === null) {
				if (to.vault.text(path) !== null) to.vault.remove(path)
			} else if (to.vault.text(path) !== text) to.vault.put(path, text)
		}
	}

	/** What a device's disk holds: the main note pages 1–50 alone, and every annotation in one note only. */
	function onDisk(vault: ReturnType<typeof fakeVault>) {
		const read = (path: string) => (vault.text(path) === null ? [] : readCompanionNote(vault.text(path)!).companion.annotations)
		const main = read(notePath)
		const ids = [...main, ...partPaths.flatMap(read)].map((a) => a.id)
		return { mainOnlyEarlyPages: main.every((a) => a.page <= 50), doubled: ids.length - new Set(ids).size, count: new Set(ids).size }
	}

	const settled = async (...devices: Device[]) => {
		for (let i = 0; i < 3; i++) {
			await Bun.sleep(20)
			for (const { store } of devices) await store.flush()
		}
	}

	const idsOf = (d: Device) => d.store.companion.annotations.map((x) => x.id).sort()

	test('S1: split on one device while bound: the trimmed main note goes live before letting go; nothing doubled or lost on either', async () => {
		const text = textbook()
		const net = twoDevices(text, delayMs)
		const a = await device(net.a, { [notePath]: text })
		const b = await device(net.b, { [notePath]: text })
		expect(a.state.bound && b.state.bound).toBe(true)
		a.store.add(inked('new', 70))
		await a.store.flush()
		await settled(a)
		// Split: let go, and the live document already held the trimmed main note (pushed first), so writing it over
		// the file changed nothing.
		expect(a.state.letGo).toBe(1)
		expect(a.state.docAtLetGo).toBe(a.state.fileAtLetGo)
		expect(onDisk(a.vault)).toEqual({ mainOnlyEarlyPages: true, doubled: 0, count: 701 })
		await net.quiet()
		await settled(a, b)
		// The parts reach the other device by file sync, after the trimmed main note came live.
		carry(a, b, partPaths)
		await settled(a, b)
		await net.quiet()
		await settled(a, b)
		expect(b.state.letGo).toBe(1)
		for (const side of [a, b]) {
			expect(side.store.liveFile()).toBe(null)
			expect(side.store.companion.annotations).toHaveLength(701)
			expect(onDisk(side.vault)).toEqual({ mainOnlyEarlyPages: true, doubled: 0, count: 701 })
		}
		expect(b.vault.text(notePath)).toBe(a.vault.text(notePath)!)
		await a.store.close(big)
		await b.store.close(big)
	})

	test('S2: the other device annotates while this one splits: its annotation, the split and every other annotation survive on both', async () => {
		const text = textbook()
		const net = twoDevices(text, delayMs)
		const a = await device(net.a, { [notePath]: text })
		const b = await device(net.b, { [notePath]: text })
		// At once: A's crosses the line (it splits); B's goes on page 10, into the main note.
		a.store.add(inked('new', 70))
		b.store.add(inked('theirs', 10))
		await Promise.all([a.store.flush(), b.store.flush()])
		await net.quiet()
		await settled(a, b)
		expect(a.state.letGo).toBe(1)
		carry(a, b, partPaths)
		await settled(a, b)
		await net.quiet()
		await settled(a, b)
		// Both let go by now: the server's main note reaches each disk by file sync.
		carry(b, a, [notePath])
		carry(a, b, [notePath])
		await settled(a, b)
		const want = [...Array.from({ length: 700 }, (_, i) => `s${i}`), 'new', 'theirs'].sort()
		for (const side of [a, b]) {
			expect(side.state.bound).toBe(false)
			expect(idsOf(side)).toEqual(want)
			expect(onDisk(side.vault)).toEqual({ mainOnlyEarlyPages: true, doubled: 0, count: 702 })
		}
		expect(b.vault.text(notePath)).toBe(a.vault.text(notePath)!)
		await a.store.close(big)
		await b.store.close(big)
	})

	test('a split with nothing else waiting to go live: the trimmed main note is pushed, then let go, and nothing is written back', async () => {
		const text = textbook()
		const net = twoDevices(text, delayMs)
		const a = await device(net.a, { [notePath]: text })
		await net.quiet()
		expect(net.a.doc.getText('content').toString()).toBe(text)
		a.store.add(inked('new', 70))
		await a.store.flush()
		await settled(a)
		expect(a.state.letGo).toBe(1)
		// The document moved on to the trimmed main note before letting go: writing it over the file changed nothing.
		expect(a.state.docAtLetGo).not.toBe(text)
		expect(a.state.docAtLetGo).toBe(a.state.fileAtLetGo)
		expect(onDisk(a.vault)).toEqual({ mainOnlyEarlyPages: true, doubled: 0, count: 701 })
		// Not bound again while in parts.
		await settled(a)
		expect([a.state.bound, a.state.binds]).toEqual([false, 1])
		await a.store.close(big)
	})

	/**
	 * Both devices hold the companion in parts (a save split it before); A deletes most strokes and saves twice (the
	 * first still goes by the size before), so its companion is one note again and bound. `want` is what's left.
	 */
	async function joinedOnA() {
		const whole = textbook()
		const seedNet = twoDevices(whole, delayMs)
		const seed = await device(seedNet.a, { [notePath]: whole })
		seed.store.add(inked('new', 70))
		await seed.store.flush()
		await settled(seed)
		const files = Object.fromEntries([notePath, ...partPaths].map((path) => [path, seed.vault.text(path)!]))
		expect(onDisk(seed.vault)).toEqual({ mainOnlyEarlyPages: true, doubled: 0, count: 701 })
		await seed.store.close(big)
		await seedNet.quiet()
		const net = twoDevices(files[notePath], delayMs)
		const a = await device(net.a, files)
		const b = await device(net.b, files)
		expect([a.store.liveFile(), b.store.liveFile(), a.state.bound, b.state.bound]).toEqual([null, null, false, false])
		const kept = idsOf(a).filter((id) => id === 'new' || Number(id.slice(1)) % 4 === 0)
		a.store.change((c) => ({ ...c, annotations: c.annotations.filter((x) => kept.includes(x.id)) }))
		await a.store.flush()
		expect(a.state.bound).toBe(false)
		a.store.add(inked('after', 120))
		await a.store.flush()
		await settled(a)
		expect(partPaths.map((path) => a.vault.text(path))).toEqual([null, null])
		// Joined: one note, so bound again, and the server has the joined text.
		expect(a.state.bound).toBe(true)
		await net.quiet()
		return { net, a, b, want: [...kept, 'after'].sort() }
	}

	/** After the join reached both: one note, bound, every annotation left in memory and in the main note. */
	const joinedOnBoth = (want: string[], ...devices: Device[]) => {
		for (const side of devices) {
			expect(side.state.bound).toBe(true)
			expect(idsOf(side)).toEqual(want)
			expect(partPaths.map((path) => side.vault.text(path))).toEqual([null, null])
			// (Bound, the file follows what came live: sync writes nothing into a note it holds.)
			expect(readCompanionNote(side.vault.text(notePath)!).companion.annotations.map((x) => x.id).sort()).toEqual(want)
		}
	}

	for (const order of ['main note first', 'parts first'] as const) {
		test(`J1: a companion in parts is never bound, and a join reaching the other device by file sync (${order}), with nothing saved there meanwhile, loses nothing`, async () => {
			const { net, a, b, want } = await joinedOnA()
			if (order === 'main note first') {
				carry(a, b, [notePath])
				await settled(a, b)
				expect(b.state.bound).toBe(false)
				carry(a, b, partPaths)
			} else {
				carry(a, b, partPaths)
				await settled(a, b)
				carry(a, b, [notePath])
			}
			await settled(a, b)
			await net.quiet()
			await settled(a, b)
			joinedOnBoth(want, a, b)
			await a.store.close(big)
			await b.store.close(big)
		})
	}

	/** Each device's annotations by id, as shown. */
	const byId = (d: Device) => new Map(d.store.companion.annotations.map((x) => [x.id, x]))
	const recolour = (id: string, color: string) => (c: Companion): Companion => ({ ...c, annotations: c.annotations.map((x) => (x.id === id ? ({ ...x, color } as Annotation) : x)) })

	for (const settlement of ['the parts’ removal reaches it', 'its parts survive (sync keeps them)'] as const) {
		test(`P1: the joined main note arrives first and the other device saves edits before the parts are gone; ${settlement}`, async () => {
			const { net, a, b, want } = await joinedOnA()
			carry(a, b, [notePath])
			await settled(a, b)
			const stale = new Set(partPaths.flatMap((path) => readCompanionNote(b.vault.text(path)!).companion.annotations.map((x) => x.id)))
			// B still has its parts: it edits one annotation on page 1 and one on page 53 (in the joined main note and in
			// a part), and saves. It writes in place: its main note, and no part.
			const wroteBefore = b.vault.writes.length
			b.store.change((c) => recolour('s52', '#00ff00')(recolour('s0', '#ff0000')(c)))
			await b.store.flush()
			await settled(a, b)
			expect(b.vault.writes.slice(wroteBefore).filter((path) => partPaths.includes(path))).toEqual([])
			expect(readCompanionNote(b.vault.text(notePath)!).companion.annotations.map((x) => x.id).sort()).toEqual(want)
			carry(b, a, [notePath])
			await settled(a, b)
			await net.quiet()
			await settled(a, b)
			if (settlement === 'the parts’ removal reaches it') carry(a, b, partPaths)
			else carry(b, a, partPaths)
			await settled(a, b)
			await net.quiet()
			await settled(a, b)
			carry(b, a, [notePath])
			carry(a, b, [notePath])
			await settled(a, b)
			await net.quiet()
			await settled(a, b)
			if (settlement === 'its parts survive (sync keeps them)') {
				// Both hold the joined main note and the parts now, some annotations in two notes on disk. Nothing ever
				// removes the parts: once the main note has been quiet for the settle time, A's next save lays out again.
				expect(onDisk(a.vault).doubled).toBeGreaterThan(0)
				settleTimePasses()
				a.store.change(recolour('s4', '#0000ff'))
				await a.store.flush()
				await settled(a)
				carry(a, b, [notePath, ...partPaths])
				await settled(a, b)
				await net.quiet()
				await settled(a, b)
			}
			for (const side of [a, b]) {
				const held = byId(side)
				// Nothing A kept is lost, and both edits are there.
				expect(want.filter((id) => !held.has(id))).toEqual([])
				expect(held.get('s0')).toMatchObject({ color: '#ff0000' })
				expect(held.get('s52')).toMatchObject({ color: '#00ff00' })
				const extra = [...held.keys()].filter((id) => !want.includes(id))
				if (settlement === 'the parts’ removal reaches it') expect(extra).toEqual([])
				// Kept by sync, the parts bring back what the join deleted on their pages (a known limit): only that.
				else expect(extra.every((id) => stale.has(id))).toBe(true)
				expect(onDisk(side.vault).doubled).toBe(0)
			}
			if (settlement === 'the parts’ removal reaches it') joinedOnBoth(want, a, b)
			await a.store.close(big)
			await b.store.close(big)
		})
	}

	/** Both devices hold all 701 (700 and the one that split it), each once, in memory and on disk, the same main note. */
	const allThere = (...devices: Device[]) => {
		const want = [...Array.from({ length: 700 }, (_, i) => `s${i}`), 'new'].sort()
		for (const side of devices) {
			expect(idsOf(side)).toEqual(want)
			expect(onDisk(side.vault)).toEqual({ mainOnlyEarlyPages: true, doubled: 0, count: 701 })
		}
		expect(devices[1].vault.text(notePath)).toBe(devices[0].vault.text(notePath)!)
	}

	test('split order: the parts arrive before the trimmed main note (live slower than file sync): nothing lost on either', async () => {
		const text = textbook()
		const net = twoDevices(text, 400)
		const a = await device(net.a, { [notePath]: text })
		const b = await device(net.b, { [notePath]: text })
		a.store.add(inked('new', 70))
		await a.store.flush()
		await settled(a)
		carry(a, b, partPaths)
		await settled(b)
		// B is in parts now (never bound so), the main note still whole on its disk until file sync brings it.
		expect([b.state.letGo, b.state.bound]).toEqual([1, false])
		await net.quiet()
		carry(a, b, [notePath])
		await settled(a, b)
		allThere(a, b)
		await a.store.close(big)
		await b.store.close(big)
	})

	for (const order of ['parts first', 'main note first'] as const) {
		test(`split order: a device offline during the split catches up, ${order}: nothing lost on either`, async () => {
			const text = textbook()
			const net = twoDevices(text, delayMs)
			const a = await device(net.a, { [notePath]: text })
			const b = await device(net.b, { [notePath]: text })
			net.cut()
			a.store.add(inked('new', 70))
			await a.store.flush()
			await settled(a)
			expect(a.state.letGo).toBe(1)
			if (order === 'parts first') {
				carry(a, b, partPaths)
				await settled(b)
				net.reconnect()
				await net.quiet()
				carry(a, b, [notePath])
			} else {
				// Back online while still bound: the trimmed main note comes live, the parts after it.
				net.reconnect()
				await net.quiet()
				await settled(a, b)
				carry(a, b, partPaths)
				await settled(a, b)
				await net.quiet()
			}
			await settled(a, b)
			allThere(a, b)
			await a.store.close(big)
			await b.store.close(big)
		})
	}

	test('split order: a device with the PDF closed during the split opens it with the parts, then the trimmed main note arrives', async () => {
		const text = textbook()
		const net = twoDevices(text, delayMs)
		const a = await device(net.a, { [notePath]: text })
		a.store.add(inked('new', 70))
		await a.store.flush()
		await settled(a)
		await net.quiet()
		// On B's disk: the main note from before the split, and the parts file sync brought.
		const b = await device(net.b, { [notePath]: text, ...Object.fromEntries(partPaths.map((path) => [path, a.vault.text(path)!])) })
		expect([b.store.liveFile(), b.state.bound]).toEqual([null, false])
		expect(b.store.companion.annotations).toHaveLength(701)
		carry(a, b, [notePath])
		await settled(a, b)
		allThere(a, b)
		await a.store.close(big)
		await b.store.close(big)
	})

	test('split order, the other way: a device that took edits to its whole main note live gets the new parts first and saves edits; the trimmed main note arrives after: nothing lost or doubled on either', async () => {
		const text = textbook()
		// (A slow network: file sync is quicker than the live change.)
		const net = twoDevices(text, 400)
		const a = await device(net.a, { [notePath]: text })
		const b = await device(net.b, { [notePath]: text })
		// A changes the whole main note while both are bound: B takes it in live (its main note changed elsewhere).
		a.store.change(recolour('s1', '#123456'))
		await a.store.flush()
		await net.quiet()
		await settled(a, b)
		a.store.add(inked('new', 70))
		await a.store.flush()
		await settled(a)
		carry(a, b, partPaths)
		await settled(b)
		expect(b.state.bound).toBe(false)
		// B, holding its whole main note and the new parts, edits one annotation on page 1 and one on page 61 (held in
		// both), and saves.
		const wroteBefore = b.vault.writes.length
		b.store.change((c) => recolour('s60', '#00ff00')(recolour('s0', '#ff0000')(c)))
		await b.store.flush()
		await settled(b)
		await net.quiet()
		carry(b, a, [notePath, ...partPaths.filter((path) => b.vault.writes.slice(wroteBefore).includes(path))])
		// (Each carry hands on a device's copy of the server's document: it waits for the network to bring it up to date.)
		await settled(a, b)
		await net.quiet()
		carry(a, b, [notePath, ...partPaths])
		await settled(a, b)
		await net.quiet()
		carry(b, a, [notePath, ...partPaths])
		await settled(a, b)
		await net.quiet()
		await settled(a, b)
		for (const side of [a, b]) {
			const held = byId(side)
			expect(held.size).toBe(701)
			expect(held.get('s1')).toMatchObject({ color: '#123456' })
			expect(held.get('s0')).toMatchObject({ color: '#ff0000' })
			expect(held.get('s60')).toMatchObject({ color: '#00ff00' })
			expect(onDisk(side.vault)).toEqual({ mainOnlyEarlyPages: true, doubled: 0, count: 701 })
		}
		await a.store.close(big)
		await b.store.close(big)
	})

	test('a join whose parts’ removal never reaches this device: saved in place until the settle time passes, then joined; nothing past page 50 is lost, and what the join deleted from those parts comes back', async () => {
		const { net, a, b, want } = await joinedOnA()
		carry(a, b, [notePath])
		await settled(a, b)
		const stale = new Set(partPaths.flatMap((path) => readCompanionNote(b.vault.text(path)!).companion.annotations.map((x) => x.id)))
		const back = [...stale].filter((id) => !want.includes(id)).sort()
		expect(back.length).toBeGreaterThan(0)
		b.store.change(recolour('s0', '#ff0000'))
		await b.store.flush()
		await settled(b)
		// In place: the main note as joined (and edited), the parts as they were, some annotations in two notes.
		expect(readCompanionNote(b.vault.text(notePath)!).companion.annotations.map((x) => x.id).sort()).toEqual(want)
		expect(onDisk(b.vault).doubled).toBeGreaterThan(0)
		settleTimePasses()
		b.store.change(recolour('s4', '#0000ff'))
		await b.store.flush()
		await settled(b)
		// Sized without the stale parts: joined, the main note holding what they alone held too, the parts gone.
		expect(partPaths.map((path) => b.vault.text(path))).toEqual([null, null])
		expect(readCompanionNote(b.vault.text(notePath)!).companion.annotations.map((x) => x.id).sort()).toEqual([...want, ...back].sort())
		carry(b, a, [notePath, ...partPaths])
		await settled(a, b)
		await net.quiet()
		await settled(a, b)
		for (const side of [a, b]) {
			const held = byId(side)
			expect(want.filter((id) => !held.has(id))).toEqual([])
			expect([...held.keys()].filter((id) => !want.includes(id)).sort()).toEqual(back)
			expect(held.get('s0')).toMatchObject({ color: '#ff0000' })
			expect(held.get('s4')).toMatchObject({ color: '#0000ff' })
			expect(onDisk(side.vault).doubled).toBe(0)
		}
		await a.store.close(big)
		await b.store.close(big)
	})

	test('a split reaching this device whose main note had just changed elsewhere: an edit to an annotation held in both goes to its part, and the trimmed main note arriving after keeps it', async () => {
		const text = textbook()
		// A's split, made on its own device.
		const net = twoDevices(text, delayMs)
		const a = await device(net.a, { [notePath]: text })
		a.store.add(inked('new', 70))
		await a.store.flush()
		await settled(a)
		// B has the PDF open, not bound. File sync brings a change to its whole main note made elsewhere, then the
		// split's parts; B edits an annotation on page 1 and one on page 61 (held in both) and saves.
		const vault = fakeVault()
		const pdf = vault.pdf('Paper.pdf')
		vault.put(notePath, text)
		const b = CompanionStore.open(vault.app as never, pdf as never, big)
		await b.ready
		vault.put(notePath, writeCompanionNote(text, recolour('s1', '#123456')(readCompanionNote(text).companion), 'Paper.pdf'))
		await Bun.sleep(20)
		for (const path of partPaths) vault.put(path, a.vault.text(path)!)
		await Bun.sleep(20)
		b.change((c) => recolour('s60', '#00ff00')(recolour('s0', '#ff0000')(c)))
		await b.flush()
		// Then the server's main note: A's trimmed one, merged with B's edit on page 1 and the change from elsewhere
		// (page 61 is past the trim: not in it).
		const trimmed = readCompanionNote(a.vault.text(notePath)!)
		vault.put(notePath, writeCompanionNote(a.vault.text(notePath)!, recolour('s1', '#123456')(recolour('s0', '#ff0000')(trimmed.companion)), 'Paper.pdf'))
		await Bun.sleep(20)
		await b.flush()
		const held = new Map(b.companion.annotations.map((x) => [x.id, x]))
		expect(held.size).toBe(701)
		expect(held.get('s0')).toMatchObject({ color: '#ff0000' })
		expect(held.get('s60')).toMatchObject({ color: '#00ff00' })
		expect(onDisk(vault).doubled).toBe(0)
		await a.store.close(big)
		await b.close(big)
	})

	test('a bound device that just took a live edit from the other splits its companion as ever when it grows past the line', async () => {
		// Just under the line: one more stroke takes it over.
		let count = 500
		const note = (n: number) => writeCompanionNote(null, { ...emptyCompanion(), annotations: Array.from({ length: n }, (_, i) => inked(`s${i}`, 1 + (i % 140))) }, 'Paper.pdf')
		while (note(count + 1).length <= splitAbove) count++
		const text = note(count)
		const net = twoDevices(text, delayMs)
		const a = await device(net.a, { [notePath]: text })
		const b = await device(net.b, { [notePath]: text })
		b.store.change(recolour('s1', '#123456'))
		await b.store.flush()
		await net.quiet()
		await settled(a, b)
		expect([byId(a).get('s1')?.color, b.state.letGo]).toEqual(['#123456', 0])
		a.store.add(inked('new', 70))
		a.store.add(inked('new2', 71))
		await a.store.flush()
		await settled(a)
		expect(a.state.letGo).toBe(1)
		expect(onDisk(a.vault)).toEqual({ mainOnlyEarlyPages: true, doubled: 0, count: count + 2 })
		await a.store.close(big)
		await b.store.close(big)
	})

	/** After a join: the joined main note's round trip and the parts' removal, both ways, until all is quiet. */
	async function syncAll(net: ReturnType<typeof twoDevices>, a: Device, b: Device) {
		for (let i = 0; i < 2; i++) {
			carry(b, a, [notePath])
			await settled(a, b)
			await net.quiet()
			carry(a, b, [notePath, ...partPaths])
			await settled(a, b)
			await net.quiet()
			await settled(a, b)
		}
	}

	/** Both devices: what A kept, `plus`, each once, in memory and in the one main note, with the edits given. */
	const exactly = (want: string[], plus: string[], edits: Record<string, string>, ...devices: Device[]) => {
		const all = [...want, ...plus].sort()
		for (const side of devices) {
			expect(idsOf(side)).toEqual(all)
			expect(partPaths.map((path) => side.vault.text(path))).toEqual([null, null])
			expect(readCompanionNote(side.vault.text(notePath)!).companion.annotations.map((x) => x.id).sort()).toEqual(all)
			for (const [id, color] of Object.entries(edits)) expect(byId(side).get(id)).toMatchObject({ color })
		}
	}

	test('PARTEDIT: in place, an edit to an annotation only a stale part holds goes to the main note; no part is written, the main note isn’t cut', async () => {
		const { net, a, b, want } = await joinedOnA()
		carry(a, b, [notePath])
		await settled(a, b)
		// `s51` (page 52) is one A's join deleted; B's stale part 51–100 still holds it.
		expect([want.includes('s51'), byId(b).has('s51')]).toEqual([false, true])
		const wroteBefore = b.vault.writes.length
		b.store.change((c) => recolour('s51', '#00ff00')(recolour('s0', '#ff0000')(c)))
		await b.store.flush()
		await settled(a, b)
		expect(b.vault.writes.slice(wroteBefore).filter((path) => partPaths.includes(path))).toEqual([])
		expect(readCompanionNote(b.vault.text(notePath)!).companion.annotations.map((x) => x.id).sort()).toEqual([...want, 's51'].sort())
		await syncAll(net, a, b)
		// The edit outlives the join's deletion of it; nothing else the join deleted comes back.
		exactly(want, ['s51'], { s0: '#ff0000', s51: '#00ff00' }, a, b)
		await a.store.close(big)
		await b.store.close(big)
	})

	for (const order of ['the joined main note first', 'the parts’ removal first'] as const) {
		test(`QA5-LEFT: a join reaching a device with a save pending (${order}): the pending change is kept, nothing the join deleted comes back`, async () => {
			const { net, a, b, want } = await joinedOnA()
			if (order === 'the joined main note first') {
				carry(a, b, [notePath])
				await settled(a, b)
			}
			// B changes an annotation on page 1; before its save (1.5 s later, unbound), the parts' removal arrives.
			b.store.change(recolour('s0', '#ff0000'))
			carry(a, b, partPaths)
			await Bun.sleep(20)
			expect(partPaths.map((path) => b.vault.text(path))).toEqual([null, null])
			await b.store.flush()
			await settled(a, b)
			await syncAll(net, a, b)
			exactly(want, [], { s0: '#ff0000' }, a, b)
			await a.store.close(big)
			await b.store.close(big)
		})
	}

	test('a PDF opened with a joined main note beside its old parts is saved in place too', async () => {
		const { net, a, b, want } = await joinedOnA()
		await b.store.close(big)
		// B's PDF is closed when the joined main note arrives; it opens it, edits, and saves before the removal.
		// (The old parts were written before the joined main note reached B: they go on its disk first.)
		const disk = { ...Object.fromEntries(partPaths.map((path) => [path, b.vault.text(path)!])), [notePath]: a.vault.text(notePath)! }
		const reopened = await device(net.b, disk)
		expect(reopened.state.bound).toBe(false)
		const wroteBefore = reopened.vault.writes.length
		reopened.store.change(recolour('s0', '#ff0000'))
		await reopened.store.flush()
		await settled(a, reopened)
		expect(reopened.vault.writes.slice(wroteBefore).filter((path) => partPaths.includes(path))).toEqual([])
		expect(readCompanionNote(reopened.vault.text(notePath)!).companion.annotations.map((x) => x.id).sort()).toEqual(want)
		await syncAll(net, a, reopened)
		exactly(want, [], { s0: '#ff0000' }, a, reopened)
		await a.store.close(big)
		await reopened.store.close(big)
	})

	test('a stale part changed elsewhere after the settle time doesn’t make the main note newly arrived: the next save lays out', async () => {
		const { a, b } = await joinedOnA()
		carry(a, b, [notePath])
		await settled(a, b)
		settleTimePasses()
		// Someone changes the stale part 101–150 elsewhere; it reaches B. Then B saves.
		const part = readCompanionNote(b.vault.text(partPaths[1])!)
		b.vault.put(partPaths[1], writeCompanionNote(b.vault.text(partPaths[1])!, recolour(part.companion.annotations[0].id, '#abcdef')(part.companion), 'Paper.pdf'))
		await settled(b)
		b.store.change(recolour('s0', '#ff0000'))
		await b.store.flush()
		await settled(b)
		expect(onDisk(b.vault).doubled).toBe(0)
		await a.store.close(big)
		await b.store.close(big)
	})

	/** A companion in one note just under the line to split: two more strokes take it over. */
	const nearLine = () => {
		const note = (n: number) => writeCompanionNote(null, { ...emptyCompanion(), annotations: Array.from({ length: n }, (_, i) => inked(`s${i}`, 1 + (i % 140))) }, 'Paper.pdf')
		let count = 500
		while (note(count + 1).length <= splitAbove) count++
		return { text: note(count), count }
	}

	/**
	 * A splits its companion while both are bound, and B's live change to the whole main note arrives while A's split
	 * is under way: after its parts are made, before its main note is written.
	 */
	async function splitMeetsLiveChange() {
		const { text, count } = nearLine()
		const net = twoDevices(text, delayMs)
		const a = await device(net.a, { [notePath]: text })
		const b = await device(net.b, { [notePath]: text })
		const arm = (): void =>
			a.vault.beforeNextWrite(async (): Promise<void> => {
				// (Every part made first, then the main note: the third write.)
				if (partPaths.some((path) => a.vault.text(path) === null)) return arm()
				b.store.change(recolour('s1', '#123456'))
				await b.store.flush()
				await net.quiet()
			})
		arm()
		a.store.add(inked('new', 70))
		a.store.add(inked('new2', 71))
		await a.store.flush()
		await settled(a, b)
		expect(b.state.letGo).toBe(0)
		return { net, a, b, total: count + 2 }
	}

	test('a live change to the main note arriving while this device splits: its own new parts aren’t stale; once the save ends, the main note holds pages 1–50 only', async () => {
		const { net, a, b, total } = await splitMeetsLiveChange()
		expect(a.state.letGo).toBe(1)
		expect(byId(a).get('s1')).toMatchObject({ color: '#123456' })
		expect(onDisk(a.vault)).toEqual({ mainOnlyEarlyPages: true, doubled: 0, count: total })
		// A edits an annotation on page 69 (in a part); B gets the main note first and the parts after, and saves.
		a.store.change(recolour('s68', '#00ff00'))
		await a.store.flush()
		await settled(a, b)
		await net.quiet()
		await settled(a, b)
		carry(a, b, partPaths)
		await settled(a, b)
		b.store.change(recolour('s0', '#ff0000'))
		await b.store.flush()
		await settled(a, b)
		await net.quiet()
		carry(b, a, [notePath, ...partPaths])
		await settled(a, b)
		await net.quiet()
		carry(a, b, [notePath, ...partPaths])
		await settled(a, b)
		for (const side of [a, b]) {
			const held = byId(side)
			expect(held.size).toBe(total)
			expect(held.get('s68')).toMatchObject({ color: '#00ff00' })
			expect(held.get('s0')).toMatchObject({ color: '#ff0000' })
			expect(onDisk(side.vault)).toEqual({ mainOnlyEarlyPages: true, doubled: 0, count: total })
		}
		await a.store.close(big)
		await b.store.close(big)
	})

	test('reopened after that split, the PDF is laid out as ever: an edit goes to its part, nothing is kept twice', async () => {
		const { a, b, total } = await splitMeetsLiveChange()
		await a.store.close(big)
		const reopened = CompanionStore.open(a.vault.app as never, a.vault.app.vault.getFileByPath('Paper.pdf') as never, big)
		await reopened.ready
		reopened.change(recolour('s68', '#00ff00'))
		await reopened.flush()
		expect(readCompanionNote(a.vault.text(partPaths[0])!).companion.annotations.find((x) => x.id === 's68')).toMatchObject({ color: '#00ff00' })
		expect(onDisk(a.vault)).toEqual({ mainOnlyEarlyPages: true, doubled: 0, count: total })
		await reopened.close(big)
		await b.store.close(big)
	})

	/**
	 * One device splits the textbook and the other gets it all; then B edits `bEdits` in its parts to #00ff00 (A doesn't
	 * get it before its join), and A, after editing `aEdits` to #0000aa, deletes most strokes and joins (two saves),
	 * then edits `aEditsAfter` to #0000aa in its joined main note.
	 * @param aSeen - edited by A to #0000aa first, that change synced to B before B's edits (B's then made after seeing it)
	 * @param splitter - which device split it (B's parts then made by B, or read from A's by file sync)
	 * @param reopenB - B closes the PDF and opens it again before editing (its notes read on opening)
	 */
	async function joinOfBsSplit(bEdits: string[], { aEdits = [] as string[], aEditsAfter = [] as string[], aSeen = [] as string[], splitter = 'b' as 'a' | 'b', reopenB = false } = {}) {
		const text = textbook()
		const net = twoDevices(text, delayMs)
		const a = await device(net.a, { [notePath]: text })
		let b = await device(net.b, { [notePath]: text })
		const [from, to] = splitter === 'b' ? [b, a] : [a, b]
		from.store.add(inked('new', 70))
		await from.store.flush()
		await settled(a, b)
		await net.quiet()
		carry(from, to, partPaths)
		await settled(a, b)
		carry(from, to, [notePath])
		await settled(a, b)
		expect(onDisk(to.vault)).toEqual({ mainOnlyEarlyPages: true, doubled: 0, count: 701 })
		if (reopenB) {
			await b.store.close(big)
			b = await device(net.b, {}, b)
			expect(b.store.companion.annotations).toHaveLength(701)
		}
		if (aSeen.length) {
			for (const id of aSeen) a.store.change(recolour(id, '#0000aa'))
			await a.store.flush()
			await settled(a)
			carry(a, b, partPaths.filter((path) => aSeen.some((id) => readCompanionNote(a.vault.text(path)!).companion.annotations.some((x) => x.id === id))))
			await settled(a, b)
			for (const id of aSeen) expect(byId(b).get(id)).toMatchObject({ color: '#0000aa' })
		}
		for (const id of bEdits) b.store.change(recolour(id, '#00ff00'))
		await b.store.flush()
		await settled(b)
		const changedParts = partPaths.filter((path) => bEdits.some((id) => readCompanionNote(b.vault.text(path)!).companion.annotations.some((x) => x.id === id)))
		expect(changedParts).toHaveLength(bEdits.length)
		for (const id of aEdits) a.store.change(recolour(id, '#0000aa'))
		const kept = idsOf(a).filter((id) => id === 'new' || Number(id.slice(1)) % 4 === 0)
		a.store.change((c) => ({ ...c, annotations: c.annotations.filter((x) => kept.includes(x.id)) }))
		await a.store.flush()
		a.store.add(inked('after', 120))
		await a.store.flush()
		await settled(a)
		expect(partPaths.map((path) => a.vault.text(path))).toEqual([null, null])
		if (aEditsAfter.length) {
			for (const id of aEditsAfter) a.store.change(recolour(id, '#0000aa'))
			await a.store.flush()
			await settled(a)
		}
		await net.quiet()
		const want = [...kept, 'after'].sort()
		const stale = new Set(partPaths.flatMap((path) => readCompanionNote(b.vault.text(path)!).companion.annotations.map((x) => x.id)))
		return { net, a, b, want, stale, changedParts }
	}

	/**
	 * After the join reached B: sync keeps a part B changed over the join's removal of it and removes one it didn't
	 * (`planner.ts`), so those come back to A, with the join's deletions on their pages.
	 */
	async function settleChangedParts(net: ReturnType<typeof twoDevices>, a: Device, b: Device, changedParts: string[]) {
		carry(b, a, [notePath, ...changedParts])
		await settled(a, b)
		await net.quiet()
		carry(a, b, partPaths.filter((path) => !changedParts.includes(path)))
		await settled(a, b)
		await net.quiet()
		carry(b, a, [notePath])
		carry(a, b, [notePath])
		await settled(a, b)
		await net.quiet()
		await settled(a, b)
	}

	test('parts this device split out itself, earlier, are stale once a join made elsewhere arrives: saved in place, nothing lost', async () => {
		const { net, a, b, want } = await joinOfBsSplit([])
		// The joined main note reaches B before the parts' removal; B edits and saves: in place, no part written.
		carry(a, b, [notePath])
		await settled(a, b)
		const wroteBefore = b.vault.writes.length
		b.store.change(recolour('s0', '#ff0000'))
		await b.store.flush()
		await settled(a, b)
		expect(b.vault.writes.slice(wroteBefore).filter((path) => partPaths.includes(path))).toEqual([])
		expect(readCompanionNote(b.vault.text(notePath)!).companion.annotations.map((x) => x.id).sort()).toEqual(want)
		await syncAll(net, a, b)
		exactly(want, [], { s0: '#ff0000' }, a, b)
		await a.store.close(big)
		await b.store.close(big)
	})

	for (const edited of [['s68'], ['s68', 's108']]) {
		for (const order of ['the joined main note first', 'B’s changed parts first'] as const) {
			const where = edited.length === 1 ? 'one part' : 'both parts'
			test(`edits this device made in ${where} (${edited.join(', ')}) before a join made elsewhere arrives survive it, on both devices (${order}); the main note isn’t cut`, async () => {
				const { net, a, b, want, stale, changedParts } = await joinOfBsSplit(edited)
				if (order === 'B’s changed parts first') {
					carry(b, a, changedParts)
					await settled(a, b)
					await net.quiet()
				}
				carry(a, b, [notePath])
				await settled(a, b)
				// B saves: in place, no part written, the main note not cut, the edits kept.
				const wroteBefore = b.vault.writes.length
				b.store.change(recolour('s0', '#ff0000'))
				await b.store.flush()
				await settled(a, b)
				expect(b.vault.writes.slice(wroteBefore).filter((path) => partPaths.includes(path))).toEqual([])
				expect(readCompanionNote(b.vault.text(notePath)!).companion.annotations.map((x) => x.id).sort()).toEqual(want)
				await settleChangedParts(net, a, b, changedParts)
				for (const side of [a, b]) {
					const held = byId(side)
					expect(want.filter((id) => !held.has(id))).toEqual([])
					expect([...held.keys()].filter((id) => !want.includes(id)).every((id) => stale.has(id))).toBe(true)
					expect(held.get('s0')).toMatchObject({ color: '#ff0000' })
					for (const id of edited) expect(held.get(id)).toMatchObject({ color: '#00ff00' })
				}
				await a.store.close(big)
				await b.store.close(big)
			})
		}
	}

	for (const [how, options] of [
		['parts B read from A’s split by file sync', { splitter: 'a' as const }],
		['parts B read on opening the PDF again', { reopenB: true }]
	] as const) {
		test(`edits B made in ${how} survive a join made elsewhere, on both devices`, async () => {
			const edited = ['s68', 's108']
			const { net, a, b, want, changedParts } = await joinOfBsSplit(edited, options)
			carry(a, b, [notePath])
			await settled(a, b)
			b.store.change(recolour('s0', '#ff0000'))
			await b.store.flush()
			await settled(a, b)
			await settleChangedParts(net, a, b, changedParts)
			for (const side of [a, b]) {
				const held = byId(side)
				expect(want.filter((id) => !held.has(id))).toEqual([])
				for (const id of edited) expect(held.get(id)).toMatchObject({ color: '#00ff00' })
			}
			await a.store.close(big)
			await b.store.close(big)
		})
	}

	test('an edit kept over a join is saved at once: B’s main note on disk carries it, with no save asked of B', async () => {
		const { a, b } = await joinOfBsSplit(['s68'])
		carry(a, b, [notePath])
		await settled(a, b)
		await b.store.flush()
		const s68 = readCompanionNote(b.vault.text(notePath)!).companion.annotations.find((x) => x.id === 's68')
		expect(s68).toMatchObject({ color: '#00ff00' })
		await a.store.close(big)
		await b.store.close(big)
	})

	/**
	 * B splits; B edits `s68` in its part (`B1`) and that change syncs to A before A's join (A's joined main note
	 * carries it), A editing `s68` again first if `aEdits` (`A1`). The joined main note then reaches B, after B edits
	 * `s68` again to #ff00ff (`B2`, not synced to A) if `bAgain`.
	 */
	async function joinAfterSyncedEdit(aEdits: boolean, bAgain = false) {
		const { net, a, b } = await (async () => {
			const text = textbook()
			const net = twoDevices(text, delayMs)
			const a = await device(net.a, { [notePath]: text })
			const b = await device(net.b, { [notePath]: text })
			return { net, a, b }
		})()
		b.store.add(inked('new', 70))
		await b.store.flush()
		await settled(a, b)
		await net.quiet()
		carry(b, a, partPaths)
		await settled(a, b)
		carry(b, a, [notePath])
		await settled(a, b)
		b.store.change(recolour('s68', '#00ff00'))
		await b.store.flush()
		await settled(b)
		// B's change syncs: A takes its part as B wrote it.
		carry(b, a, [partPaths[0]])
		await settled(a, b)
		expect(byId(a).get('s68')).toMatchObject({ color: '#00ff00' })
		if (aEdits) a.store.change(recolour('s68', '#0000aa'))
		const kept = idsOf(a).filter((id) => id === 'new' || Number(id.slice(1)) % 4 === 0)
		a.store.change((c) => ({ ...c, annotations: c.annotations.filter((x) => kept.includes(x.id)) }))
		await a.store.flush()
		a.store.add(inked('after', 120))
		await a.store.flush()
		await settled(a)
		expect(partPaths.map((path) => a.vault.text(path))).toEqual([null, null])
		await net.quiet()
		const want = [...kept, 'after'].sort()
		const wroteBefore = b.vault.writes.length
		if (bAgain) {
			b.store.change(recolour('s68', '#ff00ff'))
			await b.store.flush()
			await settled(b)
		}
		carry(a, b, [notePath])
		await settled(a, b)
		await b.store.flush()
		await settled(a, b)
		return { net, a, b, want, wroteBefore }
	}

	/**
	 * What sync does with B's parts: a part B wrote after the join arrived goes up again as new (the join's deletions
	 * on its pages with it); one it didn't write is removed. Then the main note's round trip.
	 */
	async function partsSettle(net: ReturnType<typeof twoDevices>, a: Device, b: Device, wroteBefore: number) {
		const written = partPaths.filter((path) => b.vault.writes.slice(wroteBefore).includes(path))
		carry(b, a, written)
		carry(a, b, partPaths.filter((path) => !written.includes(path)))
		await settled(a, b)
		await net.quiet()
		await syncAll(net, a, b)
		return written
	}

	test('T1: an edit already synced, then a join, then B edits it again: no part is written, no join deletion comes back', async () => {
		const { net, a, b, want, wroteBefore } = await joinAfterSyncedEdit(false)
		b.store.change(recolour('s68', '#ff00ff'))
		await b.store.flush()
		await settled(a, b)
		expect(await partsSettle(net, a, b, wroteBefore)).toEqual([])
		for (const side of [a, b]) expect(idsOf(side)).toEqual(want)
		await a.store.close(big)
		await b.store.close(big)
	})

	test('T2: an edit already synced, then the joiner edits it too and joins: on arrival no part is written, no join deletion comes back, both end on the joiner’s edit', async () => {
		const { net, a, b, want, wroteBefore } = await joinAfterSyncedEdit(true)
		expect(await partsSettle(net, a, b, wroteBefore)).toEqual([])
		for (const side of [a, b]) {
			expect(idsOf(side)).toEqual(want)
			expect(byId(side).get('s68')).toMatchObject({ color: '#0000aa' })
		}
		await a.store.close(big)
		await b.store.close(big)
	})

	test('T3b: B’s latest edit, made before the join that carried its earlier one reaches B and not synced to A, survives on both devices', async () => {
		const { net, a, b, wroteBefore } = await joinAfterSyncedEdit(false, true)
		expect(byId(b).get('s68')).toMatchObject({ color: '#ff00ff' })
		await partsSettle(net, a, b, wroteBefore)
		for (const side of [a, b]) expect(byId(side).get('s68')).toMatchObject({ color: '#ff00ff' })
		await a.store.close(big)
		await b.store.close(big)
	})

	test('T3: B’s latest edit, made after a join that carried its earlier one, survives on both devices', async () => {
		const { net, a, b, wroteBefore } = await joinAfterSyncedEdit(false)
		b.store.change(recolour('s68', '#ff00ff'))
		await b.store.flush()
		await settled(a, b)
		await partsSettle(net, a, b, wroteBefore)
		for (const side of [a, b]) expect(byId(side).get('s68')).toMatchObject({ color: '#ff00ff' })
		await a.store.close(big)
		await b.store.close(big)
	})

	const orders = ['the joined main note reaches B first', 'B’s changed part reaches A first', 'both cross'] as const

	/**
	 * After `joinOfBsSplit`: the joined main note reaches B and B's changed parts reach A, in `order`, then sync keeps
	 * B's changed parts (once) and removes its unchanged ones, and the main notes go round; A, having settled a
	 * returned part, saves, and its notes reach B. B writes no part on the join's arrival.
	 * @param returned - checks A as soon as it has taken B's changed parts, before anything of B's main note reaches it
	 */
	async function crossAfterJoin(net: ReturnType<typeof twoDevices>, a: Device, b: Device, changedParts: string[], order: (typeof orders)[number], returned: () => void) {
		const wroteBefore = b.vault.writes.length
		if (order === 'B’s changed part reaches A first') {
			carry(b, a, changedParts)
			await settled(a, b)
			returned()
			await net.quiet()
			carry(a, b, [notePath])
		} else if (order === 'both cross') {
			carry(b, a, changedParts)
			carry(a, b, [notePath])
		} else carry(a, b, [notePath])
		await settled(a, b)
		if (order === 'both cross') returned()
		await b.store.flush()
		await settled(a, b)
		expect(b.vault.writes.slice(wroteBefore).filter((path) => partPaths.includes(path))).toEqual([])
		if (order === 'the joined main note reaches B first') {
			carry(b, a, changedParts)
			await settled(a, b)
			returned()
		}
		carry(a, b, partPaths.filter((path) => !changedParts.includes(path)))
		await settled(a, b)
		await net.quiet()
		carry(b, a, [notePath])
		await settled(a, b)
		await net.quiet()
		await a.store.flush()
		await settled(a, b)
		await net.quiet()
		carry(a, b, [notePath, ...partPaths])
		await settled(a, b)
		await net.quiet()
		await settled(a, b)
	}

	/** Both devices hold `want`, and nothing else but what B's stale parts held (the join's deletions there), `colours` as given. */
	function bothHold(sides: Device[], want: string[], stale: Set<string>, colours: Record<string, string>) {
		for (const side of sides) {
			const held = byId(side)
			for (const [id, color] of Object.entries(colours)) expect({ side: side === sides[0] ? 'A' : 'B', id, ...held.get(id) }).toMatchObject({ id, color })
			expect(want.filter((id) => !held.has(id))).toEqual([])
			expect([...held.keys()].filter((id) => !want.includes(id)).every((id) => stale.has(id))).toBe(true)
		}
	}

	for (const order of orders) {
		test(`an annotation B edited before a join and A edited after its join ends as A's edit, on both devices (${order}); B writes no part`, async () => {
			const { net, a, b, want, stale, changedParts } = await joinOfBsSplit(['s68'], { aEditsAfter: ['s68'] })
			const colours = { s68: '#0000aa' }
			await crossAfterJoin(net, a, b, changedParts, order, () => bothHold([a], want, stale, colours))
			bothHold([a, b], want, stale, colours)
			await a.store.close(big)
			await b.store.close(big)
		})

		test(`Q1c: B's edit made after seeing A's, before A's join, ends as B's edit, on both devices (${order})`, async () => {
			const { net, a, b, want, stale, changedParts } = await joinOfBsSplit(['s68'], { aSeen: ['s68'] })
			const colours = { s68: '#00ff00' }
			await crossAfterJoin(net, a, b, changedParts, order, () => bothHold([a], want, stale, colours))
			bothHold([a, b], want, stale, colours)
			await a.store.close(big)
			await b.store.close(big)
		})

		for (const when of ['before', 'after'] as const) {
			test(`Q1${when === 'before' ? 'a' : 'b'}: B edits one annotation of a part, A another ${when} its join: both edits stand, on both devices (${order})`, async () => {
				const { net, a, b, want, stale, changedParts } = await joinOfBsSplit(['s72'], when === 'before' ? { aEdits: ['s68'] } : { aEditsAfter: ['s68'] })
				const colours = { s68: '#0000aa', s72: '#00ff00' }
				await crossAfterJoin(net, a, b, changedParts, order, () => bothHold([a], want, stale, colours))
				bothHold([a, b], want, stale, colours)
				await a.store.close(big)
				await b.store.close(big)
			})
		}
	}

	test('the same with A closing the PDF and opening it again before B’s part comes back: what its join moved is remembered on the device', async () => {
		const { net, a: first, b, changedParts } = await joinOfBsSplit(['s68'], { aEditsAfter: ['s68'] })
		carry(first, b, [notePath])
		await settled(first, b)
		await first.store.close(big)
		const a = await device(net.a, {}, first)
		carry(b, a, changedParts)
		carry(a, b, partPaths.filter((path) => !changedParts.includes(path)))
		await settled(a, b)
		await net.quiet()
		await a.store.flush()
		await settled(a, b)
		await net.quiet()
		carry(a, b, [notePath, ...partPaths])
		await settled(a, b)
		await net.quiet()
		await settled(a, b)
		for (const side of [a, b]) expect(byId(side).get('s68')).toMatchObject({ color: '#0000aa' })
		await a.store.close(big)
		await b.store.close(big)
	})

	test('an annotation edited on both sides before a join: on its arrival the joiner’s edit, moved into the joined main note, stands as ever', async () => {
		const { a, b } = await joinOfBsSplit(['s68'], { aEdits: ['s68'] })
		expect(byId(b).get('s68')).toMatchObject({ color: '#00ff00' })
		carry(a, b, [notePath])
		await settled(a, b)
		// The moved copy isn't the one B's part was agreed with: the joiner changed it, and it stands.
		expect(byId(b).get('s68')).toMatchObject({ color: '#0000aa' })
		await a.store.close(big)
		await b.store.close(big)
	})

	test('a stale part made new elsewhere within the 2 minutes (the joiner split again) isn’t stale: an edit held in both reaches it, and survives the trimmed main note', async () => {
		const { net, a, b } = await joinedOnA()
		carry(a, b, [notePath])
		await settled(a, b)
		// A grows past the line again and splits: its new parts reach B before its trimmed main note.
		for (let i = 0; i < 420; i++) a.store.add(inked(`more${i}`, 1 + (i % 140)))
		await a.store.flush()
		await settled(a)
		expect(a.vault.text(partPaths[0])).not.toBeNull()
		await net.quiet()
		carry(a, b, partPaths)
		await settled(a, b)
		// B edits `s52` (page 53: in its joined main note and in A's new part) and saves.
		b.store.change(recolour('s52', '#00ff00'))
		await b.store.flush()
		await settled(a, b)
		await net.quiet()
		carry(b, a, [notePath, ...partPaths])
		await settled(a, b)
		await net.quiet()
		carry(a, b, [notePath, ...partPaths])
		await settled(a, b)
		await net.quiet()
		carry(b, a, [notePath, ...partPaths])
		await settled(a, b)
		for (const side of [a, b]) {
			expect(byId(side).get('s52')).toMatchObject({ color: '#00ff00' })
			expect(onDisk(side.vault).doubled).toBe(0)
		}
		expect(idsOf(a)).toEqual(idsOf(b))
		await a.store.close(big)
		await b.store.close(big)
	})
})
