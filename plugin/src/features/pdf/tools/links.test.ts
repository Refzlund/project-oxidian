import { afterEach, describe, expect, mock, test } from 'bun:test'
import { FakeFile, fakeApp } from './fake-app'

const notices: string[] = []
mock.module('obsidian', () => ({
	TFile: FakeFile,
	Notice: class {
		constructor(message: string) {
			notices.push(String(message))
		}
		hide() {}
	},
	normalizePath: (path: string) => path,
	Modal: class {},
	FuzzySuggestModal: class {},
	Platform: { isMobile: false },
	requestUrl: async () => ({ arrayBuffer: new ArrayBuffer(0) })
}))

const { downloadKept, findKeptOnDemand, followPageChanges, followSummary, keptOnDemandCap, registerLinkHolder } = await import('./links')
const { setOnDemandFiles } = await import('../store/on-demand')

/** A vault with the PDF and links to it in every place Oxidian keeps them. */
function vault() {
	return fakeApp(
		{
			'Papers/Paper.pdf': new Uint8Array([1]),
			'Notes/Reading.md': 'See [[Paper.pdf#page=3|result]], not [[Paper.pdf#page=2]].\n```js\n// [[Paper.pdf#page=3]] in code stays\n```\n',
			'Notes/Sketch.md': '---\noxidian-drawing: true\n---\n```oxidian-drawing\n{"version":1}\n{"id":"p","type":"pdf","x":0,"y":0,"w":1,"h":1,"link":"[[Paper.pdf#page=3&rect=1,2,3,4]]"}\n```\n',
			'Notes/Unrelated.md': 'Nothing to see.',
			'Boards/Board.canvas': JSON.stringify({ nodes: [{ id: 'a', type: 'file', file: 'Papers/Paper.pdf', subpath: '#page=1' }], edges: [] })
		},
		{ bookmarks: [{ type: 'file', path: 'Papers/Paper.pdf', subpath: '#page=3', title: 'Result' }] }
	)
}

/** Page 2 deleted, page 3 moved to the front. */
const remap = [2, null, 1]

describe('following page changes across the vault', () => {
	test('every place rewrites its own links; links to deleted pages are listed, not moved', async () => {
		const v = vault()
		const result = await followPageChanges(v.app as never, { pdf: v.file('Papers/Paper.pdf') as never, remap }, false)
		expect(v.textOf('Notes/Reading.md')).toContain('See [[Paper.pdf#page=1|result]], not [[Paper.pdf#page=2]].')
		expect(v.textOf('Notes/Reading.md')).toContain('// [[Paper.pdf#page=3]] in code stays')
		expect(v.textOf('Notes/Sketch.md')).toContain('"link":"[[Paper.pdf#page=1&rect=1,2,3,4]]"')
		expect(JSON.parse(v.textOf('Boards/Board.canvas')!).nodes[0].subpath).toBe('#page=2')
		expect((v.bookmarks!.items[0] as { subpath: string }).subpath).toBe('#page=1')
		expect(v.bookmarks!.saves).toBe(1)
		expect(result.changed).toBe(4)
		expect(result.problems).toEqual([{ where: 'Notes/Reading.md', text: '[[Paper.pdf#page=2]]', status: 'deleted' }])
		expect(result.failed).toEqual([])
		// A file with nothing to change isn't written.
		expect(v.record.writes.some((w) => w.includes('Unrelated'))).toBe(false)
	})

	test('Undo link changes puts every place back', async () => {
		const v = vault()
		const before = Object.fromEntries(v.paths().map((path) => [path, v.textOf(path)]))
		const result = await followPageChanges(v.app as never, { pdf: v.file('Papers/Paper.pdf') as never, remap }, false)
		await result.undo()
		for (const path of v.paths()) expect(v.textOf(path)).toBe(before[path])
		expect((v.bookmarks!.items[0] as { subpath: string }).subpath).toBe('#page=3')
	})

	test('a link to another PDF of the same name is left alone', async () => {
		const v = fakeApp({
			'Papers/Paper.pdf': new Uint8Array([1]),
			'Other/Paper.pdf': new Uint8Array([2]),
			'Other/Note.md': 'Theirs: [[Paper.pdf#page=3]]',
			'Notes/Reading.md': 'Ours: [[Papers/Paper.pdf#page=3]]'
		})
		const result = await followPageChanges(v.app as never, { pdf: v.file('Papers/Paper.pdf') as never, remap }, false)
		expect(v.textOf('Other/Note.md')).toBe('Theirs: [[Paper.pdf#page=3]]')
		expect(v.textOf('Notes/Reading.md')).toBe('Ours: [[Papers/Paper.pdf#page=1]]')
		expect(result.changed).toBe(1)
	})

	test('pages that moved into new files take links with them, named as each note would link them', async () => {
		const v = fakeApp({ 'Papers/Paper.pdf': new Uint8Array([1]), 'Papers/Paper (part 2).pdf': new Uint8Array([1]), 'Notes/Reading.md': '[[Paper.pdf#page=2]] [[Paper.pdf#page=1]]' })
		await followPageChanges(v.app as never, { pdf: v.file('Papers/Paper.pdf') as never, remap: [1, 1], newFiles: [null, 'Papers/Paper (part 2).pdf'] }, false)
		expect(v.textOf('Notes/Reading.md')).toBe('[[Paper (part 2).pdf#page=1]] [[Paper.pdf#page=1]]')
	})

	test('a registered holder runs with the rest, and one that fails doesn’t stop the others', async () => {
		const v = vault()
		const seen: (number | null)[][] = []
		const off = registerLinkHolder({
			id: 'test-holder',
			label: 'test things',
			async follow(context) {
				seen.push([...context.pages])
				return { changed: 2, files: 1, problems: [], undo: async () => {} }
			}
		})
		const offBroken = registerLinkHolder({
			id: 'broken',
			label: 'broken things',
			async follow() {
				throw new Error('boom')
			}
		})
		const logged = console.error
		console.error = () => {}
		try {
			const result = await followPageChanges(v.app as never, { pdf: v.file('Papers/Paper.pdf') as never, remap }, false)
			expect(seen).toEqual([remap])
			expect(result.changed).toBe(6)
			expect(result.failed).toEqual(['broken things'])
		} finally {
			console.error = logged
			off()
			offBroken()
		}
	})

	test('a holder registered with a built-in’s id replaces it', async () => {
		const v = vault()
		const off = registerLinkHolder({ id: 'canvas', label: 'canvases', follow: async () => ({ changed: 0, files: 0, problems: [], undo: async () => {} }) })
		try {
			await followPageChanges(v.app as never, { pdf: v.file('Papers/Paper.pdf') as never, remap }, false)
			expect(JSON.parse(v.textOf('Boards/Board.canvas')!).nodes[0].subpath).toBe('#page=1')
		} finally {
			off()
		}
	})
})

/**
 * A vault where some notes and canvases are sync's placeholders (`local`: a note's frontmatter alone, a canvas
 * empty), with a stand-in for sync whose queue downloads `server`'s text. Right after a download neither
 * Obsidian's metadata cache nor the vault's cache has caught up (unless `sync.caughtUp`), so both keep
 * answering what they knew before.
 *
 * @param options.whole - files whole on this device from the start (sync has a record of each)
 * @param options.lagging - placeholders sync has no record of at their path yet (a move its queue hasn't
 *   recorded): `placeholderOf` says no and `fileIdOf` null, but its queue downloads them
 * @param options.recorded - of those, the moves its queue records when asked to finish them (`movesRecorded`);
 *   the others stay unrecorded (renamed to another kind of file while offline)
 * @param options.unsynced - whole files sync has no record of; with `excluded`, ones in paths it doesn't sync
 */
function keptOnDemandVault(local: Record<string, string>, server: Record<string, string>, options: { whole?: Record<string, string | Uint8Array>; lagging?: string[]; recorded?: string[]; unsynced?: string[]; excluded?: string[]; bookmarks?: unknown[] } = {}) {
	const v = fakeApp({ 'Papers/Paper.pdf': new Uint8Array([1]), ...options.whole, ...local }, { bookmarks: options.bookmarks })
	const onServerOnly = new Set(Object.keys(local))
	const recordSays = new Set(Object.keys(local).filter((path) => !options.lagging?.includes(path)))
	// `lagging`: placeholders moved here whose move sync's queue hasn't recorded (its record is still at the old path);
	// `unsynced`: whole files sync has no record of (a folder it doesn't sync, a note new while offline).
	const noRecord = new Set([...(options.lagging ?? []), ...(options.unsynced ?? [])])
	const movedFrom = (path: string) => `Before the move/${path}`
	const placeholderText = new Map(Object.entries(local))
	const live = Object.getOwnPropertyDescriptor(v.app.metadataCache, 'resolvedLinks')!.get!.bind(v.app.metadataCache)
	const linksBefore = live()
	Object.defineProperty(v.app.metadataCache, 'resolvedLinks', { get: () => (sync.caughtUp ? live() : linksBefore) })
	const cachedRead = v.app.vault.cachedRead
	v.app.vault.cachedRead = async (file: FakeFile) => (sync.caughtUp ? undefined : placeholderText.get(file.path)) ?? cachedRead(file)
	/**
	 * The stand-in sync: whether it can reach its server, paths it can't download even then, and what was asked;
	 * `caughtUp` says Obsidian's caches have read what was downloaded.
	 */
	const sync = { online: true, unreachable: new Set<string>(), asked: [] as string[], caughtUp: false }
	setOnDemandFiles(() => ({
		placeholderOf: (path: string) => (recordSays.has(path) ? { size: 1000 } : null),
		fileIdOf: (path: string) => (noRecord.has(path) ? null : `id:${path}`),
		placeholders: () => [...recordSays, ...(options.lagging ?? []).filter((path) => onServerOnly.has(path) && !recordSays.has(path)).map(movedFrom)],
		willSync: (path: string) => !options.excluded?.includes(path),
		async movesRecorded() {
			// (After a turn of the queue: a search that didn't wait reads the record before it follows the moves.)
			await new Promise((resolve) => setTimeout(resolve, 1))
			for (const path of options.recorded ?? []) {
				if (!onServerOnly.has(path)) continue
				recordSays.add(path)
				noRecord.delete(path)
			}
		},
		async downloadNow(path: string) {
			sync.asked.push(path)
			if (!onServerOnly.has(path)) return true
			if (!sync.online || sync.unreachable.has(path)) return false
			await v.app.vault.modify(v.file(path), server[path])
			onServerOnly.delete(path)
			recordSays.delete(path)
			noRecord.delete(path)
			return true
		},
		markUsed: async () => {},
		connected: true,
		events: { on: () => () => {} }
	}))
	return { v, sync }
}

/** A placeholder note's frontmatter. */
const head = '---\ntags: reading\n---\n'

/** A note's text: the frontmatter, then a fenced block of `language` holding `lines`. */
const blockNote = (language: string, ...lines: string[]) => `${head}\`\`\`${language}\n${lines.join('\n')}\n\`\`\`\n`

/** `count` placeholder notes `Held/N01.md`… whose server text links page 3. */
function heldNotes(count: number): { local: Record<string, string>; server: Record<string, string>; name: (i: number) => string } {
	const name = (i: number) => `Held/N${String(i).padStart(2, '0')}.md`
	const local: Record<string, string> = {}
	const server: Record<string, string> = {}
	for (let i = 1; i <= count; i++) {
		local[name(i)] = head
		server[name(i)] = `${head}See [[Paper.pdf#page=3]].\n`
	}
	return { local, server, name }
}

const pdfOf = (v: ReturnType<typeof fakeApp>) => v.file('Papers/Paper.pdf') as never

describe('notes and canvases sync keeps on demand', () => {
	afterEach(() => setOnDemandFiles(() => null))

	test('found before anything changes: sync’s placeholders with the size it records, and none without sync', async () => {
		const { v } = keptOnDemandVault({ 'Notes/B.md': head, 'Boards/A.canvas': '' }, {}, { whole: { 'Notes/Whole.md': head } })
		expect(await findKeptOnDemand(v.app as never)).toEqual({ paths: ['Boards/A.canvas', 'Notes/B.md'], bytes: 2000 })
		setOnDemandFiles(() => null)
		expect(await findKeptOnDemand(v.app as never)).toEqual({ paths: [], bytes: 0 })
	})

	test('at most the cap, with no one to ask: each is downloaded and followed; one that can’t be is left as it is and named', async () => {
		const { v, sync } = keptOnDemandVault(
			{ 'Notes/Kept.md': head, 'Notes/Away.md': head, 'Boards/Kept.canvas': '' },
			{
				'Notes/Kept.md': `${head}The result: [[Paper.pdf#page=3]].\n`,
				'Boards/Kept.canvas': JSON.stringify({ nodes: [{ id: 'a', type: 'file', file: 'Papers/Paper.pdf', subpath: '#page=3' }], edges: [] })
			}
		)
		sync.unreachable.add('Notes/Away.md')
		const result = await followPageChanges(v.app as never, { pdf: pdfOf(v), remap }, false)
		expect(sync.asked.sort()).toEqual(['Boards/Kept.canvas', 'Notes/Away.md', 'Notes/Kept.md'])
		expect(v.textOf('Notes/Kept.md')).toBe(`${head}The result: [[Paper.pdf#page=1]].\n`)
		expect(JSON.parse(v.textOf('Boards/Kept.canvas')!).nodes[0].subpath).toBe('#page=1')
		expect(result.changed).toBe(2)
		expect(result.unchecked).toEqual(['Notes/Away.md'])
		expect(result.failed).toEqual([])
		expect(v.textOf('Notes/Away.md')).toBe(head)
	})

	test('past the cap, with no one to ask: none is downloaded, and each is named, untouched even in its frontmatter', async () => {
		const { local, server, name } = heldNotes(keptOnDemandCap + 1)
		local[name(1)] = '---\nsource: "[[Paper.pdf#page=3]]"\n---\n'
		const { v, sync } = keptOnDemandVault(local, server)
		const result = await followPageChanges(v.app as never, { pdf: pdfOf(v), remap }, false)
		expect(sync.asked).toEqual([])
		expect(result.unchecked).toHaveLength(keptOnDemandCap + 1)
		expect(v.textOf(name(1))).toBe('---\nsource: "[[Paper.pdf#page=3]]"\n---\n')
	})

	test('each link moves exactly once, in notes, canvases, drawings and sheets, even once Obsidian’s caches have read them', async () => {
		const { v, sync } = keptOnDemandVault(
			{ 'A/Board.canvas': '', 'A/Drawing.md': head, 'A/Sheet.md': head, 'A/Note.md': head },
			{
				'A/Board.canvas': JSON.stringify({ nodes: [{ id: 'a', type: 'file', file: 'Papers/Paper.pdf', subpath: '#page=3' }], edges: [] }),
				'A/Drawing.md': blockNote('oxidian-drawing', '{"version":1}', '{"id":"p","type":"pdf","x":0,"y":0,"w":1,"h":1,"link":"[[Paper.pdf#page=3&rect=1,2,3,4]]"}'),
				'A/Sheet.md': blockNote('oxidian-sheet', '{"sheet":"S","cell":"A1","input":"[[Paper.pdf#page=3]]"}'),
				'A/Note.md': `${head}See [[Paper.pdf#page=3]].\n`
			}
		)
		const kept = await downloadKept(['A/Board.canvas', 'A/Drawing.md', 'A/Note.md', 'A/Sheet.md'])
		// By the time the change runs, Obsidian has indexed what came down: the note is found two ways.
		sync.caughtUp = true
		const result = await followPageChanges(v.app as never, { pdf: pdfOf(v), remap }, false, kept)
		expect(JSON.parse(v.textOf('A/Board.canvas')!).nodes[0].subpath).toBe('#page=1')
		expect(v.textOf('A/Drawing.md')).toContain('"link":"[[Paper.pdf#page=1&rect=1,2,3,4]]"')
		expect(v.textOf('A/Sheet.md')).toContain('"input":"[[Paper.pdf#page=1]]"')
		expect(v.textOf('A/Note.md')).toBe(`${head}See [[Paper.pdf#page=1]].\n`)
		expect(result.changed).toBe(4)
	})

	test('while a move of placeholders stays unrecorded, a note no more than a placeholder where sync has no record is counted, and downloaded in the same pass', async () => {
		const { v, sync } = keptOnDemandVault(
			{ 'Courses/Moved.md': head, 'Courses/Away.md': head },
			{ 'Courses/Moved.md': `${head}See [[Paper.pdf#page=3]].\n`, 'Courses/Away.md': `${head}See [[Paper.pdf#page=3]].\n` },
			{ lagging: ['Courses/Moved.md', 'Courses/Away.md'], whole: { 'Notes/Properties only.md': head, 'Courses/Written.md': `${head}Some text.\n` }, unsynced: ['Courses/Written.md'] }
		)
		// One with text past its frontmatter is whole, however new: never a placeholder.
		expect((await findKeptOnDemand(v.app as never)).paths).toEqual(['Courses/Away.md', 'Courses/Moved.md'])
		sync.unreachable.add('Courses/Away.md')
		const result = await followPageChanges(v.app as never, { pdf: pdfOf(v), remap }, false)
		expect(v.textOf('Courses/Moved.md')).toBe(`${head}See [[Paper.pdf#page=1]].\n`)
		expect(result.unchecked).toEqual(['Courses/Away.md'])
		// A note that is only properties, and that sync has a record of, is whole: not counted, not asked.
		expect(sync.asked).not.toContain('Notes/Properties only.md')
	})

	test('moves sync was told of are waited for: a placeholder moved is then found on its record, with its size', async () => {
		const { v, sync } = keptOnDemandVault(
			{ 'Courses/Moved.md': head, 'Courses/Away.md': head },
			{ 'Courses/Moved.md': `${head}See [[Paper.pdf#page=3]].\n`, 'Courses/Away.md': `${head}See [[Paper.pdf#page=3]].\n` },
			{ lagging: ['Courses/Moved.md', 'Courses/Away.md'], recorded: ['Courses/Moved.md', 'Courses/Away.md'], whole: { 'Notes/New.md': head }, unsynced: ['Notes/New.md'] }
		)
		// Both by sync's record (1000 bytes each); the new note, only properties, isn't counted: no move is left unrecorded.
		expect(await findKeptOnDemand(v.app as never)).toEqual({ paths: ['Courses/Away.md', 'Courses/Moved.md'], bytes: 2000 })
		await followPageChanges(v.app as never, { pdf: pdfOf(v), remap }, false)
		expect(v.textOf('Courses/Moved.md')).toBe(`${head}See [[Paper.pdf#page=1]].\n`)
		expect(sync.asked).not.toContain('Notes/New.md')
	})

	test('while a move stays unrecorded, a note only properties in a path sync doesn’t sync is never counted', async () => {
		const { v, sync } = keptOnDemandVault(
			{ 'Courses/Moved.md': head },
			{ 'Courses/Moved.md': `${head}See [[Paper.pdf#page=3]].\n` },
			{ lagging: ['Courses/Moved.md'], whole: { 'Private/Only properties.md': head }, unsynced: ['Private/Only properties.md'], excluded: ['Private/Only properties.md'] }
		)
		expect((await findKeptOnDemand(v.app as never)).paths).toEqual(['Courses/Moved.md'])
		await followPageChanges(v.app as never, { pdf: pdfOf(v), remap }, false)
		expect(sync.asked).toEqual(['Courses/Moved.md'])
	})

	test('with no move unrecorded, notes sync has no record of are whole: in a folder it doesn’t sync, or new while offline', async () => {
		const { v, sync } = keptOnDemandVault(
			{ 'Notes/Held.md': head },
			{ 'Notes/Held.md': `${head}See [[Paper.pdf#page=3]].\n` },
			{ whole: { 'Private/Only properties.md': head, 'Notes/New offline.md': head, 'Boards/New.canvas': '' }, unsynced: ['Private/Only properties.md', 'Notes/New offline.md', 'Boards/New.canvas'] }
		)
		expect(await findKeptOnDemand(v.app as never)).toEqual({ paths: ['Notes/Held.md'], bytes: 1000 })
		await followPageChanges(v.app as never, { pdf: pdfOf(v), remap }, false)
		expect(sync.asked).toEqual(['Notes/Held.md'])
	})
})

describe('the notice', () => {
	test('counts the changes and names what needs attention', () => {
		const problem = { where: 'A.md', text: '[[Paper.pdf#page=2]]', status: 'deleted' as const }
		expect(followSummary('Paper.pdf', { changed: 3, files: 2, problems: [problem], failed: [] })).toEqual({
			headline: 'Updated 3 links to Paper.pdf in 2 places.',
			problemsLine: '1 link pointed at deleted pages and was left as it was:'
		})
		expect(followSummary('Paper.pdf', { changed: 1, files: 1, problems: [{ ...problem, status: 'split' }], failed: ['drawings'] })).toEqual({
			headline: 'Updated 1 link to Paper.pdf in 1 place.',
			problemsLine: '1 link could only partly follow:',
			failedLine: 'Links in drawings couldn’t be checked; see the developer console.'
		})
	})

	test('names the notes kept on demand that weren’t downloaded, and says plainly what that means for their links', () => {
		expect(followSummary('Paper.pdf', { changed: 0, files: 0, problems: [], failed: [], unchecked: ['A.md'] })).toEqual({
			headline: 'No links to Paper.pdf needed updating in the notes on this device.',
			uncheckedLine: '1 note kept on demand on this device wasn’t downloaded, so its links to Paper.pdf weren’t updated and may now point at the wrong pages:'
		})
		expect(followSummary(null, { changed: 2, files: 1, problems: [], failed: [], unchecked: ['A.md', 'B.canvas'] })).toEqual({
			headline: 'Updated 2 links in 1 place.',
			uncheckedLine: '2 files kept on demand on this device weren’t downloaded, so their links weren’t updated and may now point at the wrong pages:'
		})
	})

	test('says nothing when nothing changed', () => {
		expect(followSummary('Paper.pdf', { changed: 0, files: 0, problems: [], failed: [] })).toBeNull()
	})
})
