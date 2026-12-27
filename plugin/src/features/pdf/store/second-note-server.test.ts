import { afterEach, describe, expect, test } from 'bun:test'
import { LIMITS, SyncError } from '@oxidian/protocol'
import { idsIn, pdfOfNote } from '@oxidian/notes/pdf-notes'
import { NoteMerges } from '@oxidian/sync-client'
import { offline, online, until, World, type JoinOptions, type TestDevice } from '../../../../../server/tests/harness'
import { emptyCompanion, readCompanionNote, writeCompanionNote } from '../core/companion'
import { companionNoteMerge } from '../core/note-merge'
import type { Annotation, CompanionHeader } from '../core/types'

/**
 * What a device does with its annotations note for a PDF that has one already (`sendSecond` and `joinedWith` in the sync client): they
 * become one note, and nobody is told of a conflict copy, for there is none.
 */
let world: World
let arthur: TestDevice
let basia: TestDevice

const pdf = 'Papers/Paper.pdf'
const note = `${pdf}.annotations.md`

/** Notes merged as the plugin has them merged (`registerCompanionMerge`). */
function options(more: JoinOptions = {}): JoinOptions {
	const merges = new NoteMerges()
	merges.register('PDFs', (path) => pdfOfNote(path) !== null, companionNoteMerge)
	return { merges, ...more }
}

async function start(basias: JoinOptions = {}): Promise<void> {
	world = new World(undefined, true)
	arthur = await world.setup('Arthur', options())
	await online(arthur)
	basia = await world.join(await arthur.engine.api.invite('person'), 'Basia', "Basia's laptop", 'Basia', options(basias))
	await online(basia)
	arthur.fs.put(pdf, 'a pdf')
	await world.settle()
}
afterEach(() => world.stop())

const stroke = (id: string, more: Record<string, unknown> = {}) => JSON.stringify({ id, type: 'stroke', page: 1, map: 0, x: 1, y: 2, w: 3, h: 4, points: [[0, 0, 0.5]], ...more })
const noteWith = (...lines: string[]) =>
	['---', 'oxidian-pdf: "[[Paper.pdf]]"', '---', '```oxidian-pdf', '{"version":1,"pageMap":0,"remaps":[]}', ...lines, '```', '', '<!-- oxidian-pdf-text -->', '', '<!-- /oxidian-pdf-text -->', ''].join('\n')

/** The annotations notes of both, which are to be the same, by path with the ids of their marks; and that nobody heard of a conflict. */
function oneAndQuiet(): Record<string, string[]> {
	const of = (d: TestDevice) => Object.fromEntries([...d.fs.files.keys()].filter((path) => path.includes('.annotations')).map((path) => [path, d.fs.text(path)]))
	expect(of(basia)).toEqual(of(arthur))
	expect([...arthur.events, ...basia.events].filter(({ type }) => type === 'conflict' || type === 'refused')).toEqual([])
	return Object.fromEntries(Object.entries(of(arthur)).map(([path, text]) => [path, [...idsIn(text!)].sort()]))
}

test('one offline, with the other’s note there as she comes back', async () => {
	await start()
	await offline(basia)
	basia.fs.put(note, noteWith(stroke('b1')))
	arthur.fs.put(note, noteWith(stroke('a1')))
	await world.settle()
	await online(basia)
	await world.settle(6)
	expect(oneAndQuiet()).toEqual({ [note]: ['a1', 'b1'] })
})

test('one who may only read the first keeps hers as a copy', async () => {
	await start()
	await arthur.engine.api.setRules([{ id: 'r', filter: 'file.inFolder("Papers")', who: 'everyone', level: 'read' }])
	await offline(basia)
	basia.fs.put(note, noteWith(stroke('b1')))
	arthur.fs.put(note, noteWith(stroke('a1')))
	await world.settle()
	await online(basia)
	await world.settle(6)
	expect([...idsIn(arthur.fs.text(note)!)]).toEqual(['a1'])
	expect(basia.fs.text(note)).toBe(arthur.fs.text(note))
	expect(basia.events.filter(({ type }) => type === 'conflict')).toHaveLength(1)
})

test('two first notes at once', async () => {
	await start()
	arthur.fs.put(note, noteWith(stroke('a1')))
	basia.fs.put(note, noteWith(stroke('b1'), stroke('b2')))
	await world.settle(6)
	expect(oneAndQuiet()).toEqual({ [note]: ['a1', 'b1', 'b2'] })
})

test('what is drawn while the first save is on its way isn’t lost', async () => {
	let hold: Promise<void> | null = null
	await start({
		fetch: (async (input: string | URL | Request, init?: RequestInit) => {
			const response = await fetch(input as string, init)
			if (hold && String(input).endsWith('/commit')) await hold
			return response
		}) as typeof fetch
	})
	await offline(basia)
	basia.fs.put(note, noteWith(stroke('b1')))
	arthur.fs.put(note, noteWith(stroke('a1')))
	await world.settle()
	let answer!: () => void
	hold = new Promise((resolve) => (answer = resolve))
	const sending = online(basia)
	await until(async () => (await arthur.engine.syncNow(), arthur.fs.text(note)!.includes('"b1"')))
	basia.fs.put(note, noteWith(stroke('b1', { x: 50 }), stroke('b2')))
	hold = null
	answer()
	await sending
	await world.settle(6)
	expect(oneAndQuiet()).toEqual({ [note]: ['a1', 'b1', 'b2'] })
	expect(arthur.fs.text(note)).toContain(stroke('b1', { x: 50 }))
	expect(arthur.fs.text(note)).not.toContain(stroke('b1'))
})

test('one the server won’t take there is kept as a copy, and the first one comes', async () => {
	let refuse = false
	await start({
		fetch: (async (input: string | URL | Request, init?: RequestInit) => {
			if (!refuse || !String(input).endsWith('/commit') || !String(init?.body).includes(note)) return fetch(input as string, init)
			return Response.json({ results: [{ ok: false, code: new SyncError('forbidden').code }] })
		}) as typeof fetch
	})
	await offline(basia)
	basia.fs.put(note, noteWith(stroke('b1')))
	arthur.fs.put(note, noteWith(stroke('a1')))
	await world.settle()
	refuse = true
	await online(basia)
	await world.settle()
	expect(basia.fs.text(note)).toBe(arthur.fs.text(note))
	expect(basia.events.filter(({ type }) => type === 'conflict')).toHaveLength(1)
})

test('notes as PDFs write them, with text boxes and the version of the PDF, are one with everything in it', async () => {
	const box = (id: string, text: string) => ({ id, type: 'text', page: 1, map: 0, x: 1, y: 2, w: 3, h: 4, text }) as unknown as Annotation
	const written = (annotations: Annotation[], header: Partial<CompanionHeader>) => {
		const companion = emptyCompanion()
		return writeCompanionNote(null, { ...companion, header: { ...companion.header, ...header }, annotations }, 'Paper.pdf')
	}
	await start()
	await offline(basia)
	arthur.fs.put(note, written([box('a1', 'His words')], {}))
	basia.fs.put(note, written([box('b1', 'Her words')], { sha256: 'a'.repeat(64), size: 5, pages: 1 }))
	await world.settle()
	await online(basia)
	await world.settle(6)
	expect(oneAndQuiet()).toEqual({ [note]: ['a1', 'b1'] })
	const text = arthur.fs.text(note)!
	expect(basia.fs.text(note)).toBe(text)
	expect(readCompanionNote(text).companion.header).toMatchObject({ sha256: 'a'.repeat(64), pages: 1 })
	// (Listed below the marks too, where the search finds them.)
	for (const words of ['His words', 'Her words']) expect(text.split(words)).toHaveLength(3)
})

test.each([0, 3])('she goes on typing in a mark while it goes up and his comes first, with %d other new files', async (others) => {
	const typed = (text: string) => JSON.stringify({ id: 'b1', type: 'text', page: 1, map: 0, x: 1, y: 2, w: 3, h: 4, text })
	let commits = 0
	await start({
		fetch: (async (input: string | URL | Request, init?: RequestInit) => {
			if (!String(input).endsWith('/commit') || commits++) return fetch(input as string, init)
			arthur.fs.put(note, noteWith(stroke('a1')))
			await arthur.engine.syncNow()
			const response = await fetch(input as string, init)
			basia.fs.put(note, noteWith(typed('Hello, this is what I meant')))
			return response
		}) as typeof fetch
	})
	await offline(basia)
	for (let n = 0; n < others; n++) basia.fs.put(`New/${n}.md`, `new ${n}`)
	basia.fs.put(note, noteWith(typed('H')))
	commits = 0
	await online(basia)
	await world.settle(6)
	expect(oneAndQuiet()).toEqual({ [note]: ['a1', 'b1'] })
	expect(arthur.fs.text(note)).toContain(typed('Hello, this is what I meant'))
	expect(arthur.fs.text(note)).not.toContain(typed('H'))
})

test('another PDF put where one was moved away, and marked, with no connection: each keeps its own marks', async () => {
	await start()
	await offline(basia)
	const away = pdf.replace('Papers/', 'Read/')
	await basia.fs.rename(pdf, away)
	basia.fs.put(pdf, 'the next one')
	basia.fs.put(note, noteWith(stroke('b1')))
	await online(basia)
	await world.settle(6)
	expect(oneAndQuiet()).toEqual({ [note]: ['b1'] })
	expect(arthur.fs.files.has(away)).toBe(true)
})

test('a PDF moved away, put there once more, and marked: the marks stay with that one', async () => {
	await start()
	const away = pdf.replace('Papers/', 'Read/')
	await basia.fs.rename(pdf, away)
	basia.engine.fileRenamed(pdf, away)
	basia.fs.put(pdf, 'a pdf')
	basia.fs.put(note, noteWith(stroke('b1')).replace('"remaps":[]', '"remaps":[],"size":5'))
	await world.settle(6)
	expect(oneAndQuiet()).toEqual({ [note]: ['b1'] })
	expect(arthur.fs.files.has(away)).toBe(true)
})

/** Strokes as long as somebody draws them. */
const drawn = (count: number) => Array.from({ length: count }, (_, n) => stroke(`c${n}`, { points: Array.from({ length: 70 }, (_, at) => [at, n, 0.5]) }))
/** Of a note with very many marks: how many both have in each one, and that nothing was kept aside. */
function marksOfBoth(): Record<string, number>[] {
	expect([...arthur.events, ...basia.events].filter(({ type }) => ['conflict', 'refused', 'unsaved'].includes(type))).toEqual([])
	return [arthur, basia].map((d) => Object.fromEntries([...d.fs.files.keys()].filter((path) => path.includes('.annotations')).map((path) => [path, idsIn(d.fs.text(path)!).size])))
}

test('more than one part of a note holds, drawn with no connection while the PDF is open: all of it goes in', async () => {
	await start()
	arthur.fs.put(note, noteWith(stroke('a1'), stroke('a2')))
	await world.settle()
	const open = (await basia.engine.openNote(note))!
	await until(() => open.answered === true)
	await offline(basia)
	const [first] = open.segments()
	first!.insert(first!.toString().indexOf(stroke('a2')), drawn(1500).join('\n') + '\n')
	await online(basia)
	await until(() => idsIn(arthur.fs.text(note)!).size === 1502, 20_000).catch(() => undefined)
	open.close()
	await world.settle(6)
	expect(marksOfBoth()).toEqual([{ [note]: 1502 }, { [note]: 1502 }])
}, 40_000)

test.each(['deleted', 'moved'])('a first note that never got there, and was %s by then: nothing is kept of it', async (what) => {
	let tried = 0
	let down = false
	await start({
		fetch: (async (input: string | URL | Request, init?: RequestInit) => {
			if (!down || (!tried && !String(input).endsWith('/commit'))) return fetch(input as string, init)
			tried++
			throw new TypeError('network')
		}) as typeof fetch
	})
	down = true
	basia.fs.put(note, noteWith(stroke('b1')))
	basia.engine.fileChanged(note)
	await until(() => tried > 0)
	expect(await basia.store.keys('sent:')).toEqual([`sent:${note}`])
	const away = 'Elsewhere.pdf.annotations.md'
	if (what === 'moved') {
		await basia.fs.rename(note, away)
		basia.engine.fileRenamed(note, away)
	} else {
		await basia.fs.remove(note, true)
		basia.engine.fileDeleted(note)
	}
	await basia.engine.syncNow().catch(() => undefined)
	expect(await basia.store.keys('sent:')).toContain(`sent:${note}`)
	down = false
	await online(basia)
	await world.settle(6)
	expect(await basia.store.keys('sent:')).toEqual([])
	expect(oneAndQuiet()).toEqual(what === 'moved' ? { [away]: ['b1'] } : {})
})

describe('the answer to her first save got lost', () => {
	const typed = (id: string, text: string) => JSON.stringify({ id, type: 'text', page: 1, map: 0, x: 1, y: 2, w: 3, h: 4, text })

	/** Commits that found no connection. */
	let tried = 0

	/**
	 * Her first save arrives, its answer doesn't, and nothing goes through until `meanwhile` is over.
	 * @param meanwhile - what she does by then: her note as it is after that, or more than one save
	 * @param arthurs - what he drew before that; null when he has no note
	 * @param answered - the answer does arrive, and the connection goes right after it
	 */
	async function lostAnswer(first: string, meanwhile: string | (() => Promise<unknown>), arthurs: string | null = noteWith(stroke('a1')), answered = false) {
		let lose = false
		let down = false
		await start({
			fetch: (async (input: string | URL | Request, init?: RequestInit) => {
				if (down) {
					if (String(input).endsWith('/commit')) tried++
					throw new TypeError('network')
				}
				const response = await fetch(input as string, init)
				if (!lose || !String(input).endsWith('/commit')) return response
				// (Read whole first: the connection goes only then.)
				const answer = new Response(await response.text(), response)
				down = true
				if (answered) return answer
				throw new TypeError('network')
			}) as typeof fetch
		})
		await offline(basia)
		basia.fs.put(note, first)
		if (arthurs) arthur.fs.put(note, arthurs)
		await world.settle()
		lose = true
		void online(basia)
		await until(() => down)
		await world.settle()
		if (typeof meanwhile === 'string') basia.fs.put(note, meanwhile)
		else await meanwhile()
		lose = down = false
		await world.settle(8)
		return arthur.fs.text(note)!
	}

	test('a mark that she deleted since stays deleted', async () => {
		await lostAnswer(noteWith(stroke('b1'), stroke('b2')), noteWith(stroke('b1')))
		expect(oneAndQuiet()).toEqual({ [note]: ['a1', 'b1'] })
	})

	test('so does her only one, with another drawn since', async () => {
		await lostAnswer(noteWith(stroke('b1')), noteWith(stroke('b2')))
		expect(oneAndQuiet()).toEqual({ [note]: ['a1', 'b2'] })
	})

	test('what she went on typing in a mark is what everybody has', async () => {
		const text = await lostAnswer(noteWith(typed('b1', 'H')), noteWith(typed('b1', 'Hello, this is what I meant')))
		expect(oneAndQuiet()).toEqual({ [note]: ['a1', 'b1'] })
		expect(text).toContain(typed('b1', 'Hello, this is what I meant'))
		expect(text).not.toContain(typed('b1', 'H'))
	})

	test('once her note came back by itself, nothing of that save is left when it’s deleted and she begins anew', async () => {
		await lostAnswer(noteWith(stroke('b1')), noteWith(stroke('b1')), null)
		expect(oneAndQuiet()).toEqual({ [note]: ['b1'] })
		expect(await basia.store.keys('sent:')).toEqual([])
		await arthur.fs.remove(note, true)
		arthur.engine.fileDeleted(note)
		await world.settle()
		basia.fs.put(note, noteWith(stroke('b2')))
		await world.settle()
		expect(oneAndQuiet()).toEqual({ [note]: ['b2'] })
	})

	test('the same with nobody else’s note there', async () => {
		const text = await lostAnswer(noteWith(typed('b1', 'H'), stroke('b2')), noteWith(typed('b1', 'Hello, this is what I meant')), null)
		expect(oneAndQuiet()).toEqual({ [note]: ['b1'] })
		expect(text).toContain(typed('b1', 'Hello, this is what I meant'))
	})

	test('however often she saves until the connection is back', async () => {
		await lostAnswer(noteWith(stroke('b1'), stroke('b2')), async () => {
			for (let n = 1; n <= 20; n++) {
				basia.fs.put(note, noteWith(stroke('b1'), ...Array.from({ length: n }, (_, i) => stroke(`c${i}`))))
				const before = tried
				basia.engine.fileChanged(note)
				await until(() => tried > before)
			}
		})
		expect(oneAndQuiet()).toEqual({ [note]: ['a1', 'b1', ...Array.from({ length: 20 }, (_, i) => `c${i}`)].sort() })
		expect(await basia.store.keys('sent:')).toEqual([])
	})

	test('with that save forgotten here, nothing is lost, and she is told of the two', async () => {
		await lostAnswer(noteWith(typed('b1', 'H'), stroke('b2')), async () => {
			const now = noteWith(typed('b1', 'Hello, this is what I meant'), stroke('b3'))
			await basia.store.set(`sent:${note}`, { text: now, next: 1 })
			basia.fs.put(note, now)
		})
		expect(basia.events.filter(({ type }) => type === 'conflict')).toHaveLength(1)
		const notes = [...arthur.fs.files.keys()].filter((path) => path.includes('.annotations'))
		expect(new Set(notes.flatMap((path) => [...idsIn(arthur.fs.text(path)!)]))).toEqual(new Set(['a1', 'b1', 'b2', 'b3']))
		expect(notes.some((path) => arthur.fs.text(path)!.includes(typed('b1', 'Hello, this is what I meant')))).toBe(true)
	})

	test('she deletes her whole note and begins anew', async () => {
		await lostAnswer(noteWith(stroke('b1')), async () => {
			await basia.fs.remove(note, true)
			basia.engine.fileDeleted(note)
			await basia.engine.syncNow().catch(() => {})
			basia.fs.put(note, noteWith(stroke('b2')))
		})
		expect(oneAndQuiet()).toEqual({ [note]: ['a1', 'b2'] })
	})

	test.each([false, true])('she draws on, more than one part of a note holds: all of it goes in, also with the PDF open: %p', async (isOpen) => {
		const more = drawn(1500)
		expect(more.join('\n').length).toBeGreaterThan(LIMITS.segmentHardCap)
		await lostAnswer(noteWith(stroke('b1'), stroke('b2')), async () => {
			if (isOpen) basia.engine.on('note-created', () => void basia.engine.openNote(note))
			basia.fs.put(note, noteWith(stroke('b1'), ...more))
		})
		expect(marksOfBoth()).toEqual([{ [note]: 1502 }, { [note]: 1502 }])
		expect(basia.fs.text(note)).not.toContain('"b2"')
	}, 30_000)

	test('it got there, and the connection went before the note itself came: the same', async () => {
		const text = await lostAnswer(noteWith(typed('b1', 'H'), stroke('b2')), noteWith(typed('b1', 'Hello, this is what I meant')), undefined, true)
		expect(oneAndQuiet()).toEqual({ [note]: ['a1', 'b1'] })
		expect(text).toContain(typed('b1', 'Hello, this is what I meant'))
		expect(text).not.toContain(typed('b1', 'H'))
		expect(await basia.store.keys('sent:')).toEqual([])
	})
})
