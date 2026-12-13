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

const { checkPendingNotes, followPageChanges, followSummary, keptOnDemandCap, registerLinkHolder } = await import('./links')
const { downloadQueued, setOnDemandFiles } = await import('../store/on-demand')
const { loadPending, renamedIn, updatePending } = await import('./pending-checks')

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
 * Obsidian's metadata cache nor the vault's cache has caught up, so both keep answering what they knew before.
 *
 * @param options.whole - files whole on this device from the start
 * @param options.lagging - placeholders sync's record doesn't know of yet (a move its queue hasn't recorded):
 *   `placeholderOf` says no, but its queue downloads them
 */
function keptOnDemandVault(local: Record<string, string>, server: Record<string, string>, options: { whole?: Record<string, string | Uint8Array>; lagging?: string[]; bookmarks?: unknown[] } = {}) {
	const v = fakeApp({ 'Papers/Paper.pdf': new Uint8Array([1]), ...options.whole, ...local }, { bookmarks: options.bookmarks })
	const onServerOnly = new Set(Object.keys(local))
	const recordSays = new Set(Object.keys(local).filter((path) => !options.lagging?.includes(path)))
	const placeholderText = new Map(Object.entries(local))
	const live = Object.getOwnPropertyDescriptor(v.app.metadataCache, 'resolvedLinks')!.get!.bind(v.app.metadataCache)
	const linksBefore = live()
	Object.defineProperty(v.app.metadataCache, 'resolvedLinks', { get: () => (sync.caughtUp ? live() : linksBefore) })
	const cachedRead = v.app.vault.cachedRead
	v.app.vault.cachedRead = async (file: FakeFile) => (sync.caughtUp ? undefined : placeholderText.get(file.path)) ?? cachedRead(file)
	/**
	 * The stand-in sync: whether it can reach its server, paths it can't download even then, and what was asked;
	 * `caughtUp` says Obsidian's caches have read what was downloaded (as they have by the time a person checks).
	 */
	const sync = { online: true, unreachable: new Set<string>(), asked: [] as string[], caughtUp: false }
	setOnDemandFiles(() => ({
		placeholderOf: (path: string) => (recordSays.has(path) ? { size: 1 } : null),
		async downloadNow(path: string) {
			sync.asked.push(path)
			if (!onServerOnly.has(path)) return true
			if (!sync.online || sync.unreachable.has(path)) return false
			await v.app.vault.modify(v.file(path), server[path])
			onServerOnly.delete(path)
			recordSays.delete(path)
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
function heldNotes(count: number, from = 1): { local: Record<string, string>; server: Record<string, string>; name: (i: number) => string } {
	const name = (i: number) => `Held/N${String(i).padStart(2, '0')}.md`
	const local: Record<string, string> = {}
	const server: Record<string, string> = {}
	for (let i = from; i < from + count; i++) {
		local[name(i)] = head
		server[name(i)] = `${head}See [[Paper.pdf#page=3]].\n`
	}
	return { local, server, name }
}

const pdfOf = (v: ReturnType<typeof fakeApp>) => v.file('Papers/Paper.pdf') as never
/** Delete page 1 of three, then of the two left. */
const dropFirstOfThree = [null, 1, 2]
const dropFirstOfTwo = [null, 1]

describe('notes and canvases sync keeps on demand', () => {
	afterEach(() => setOnDemandFiles(() => null))

	test('under the cap, each is downloaded and followed; one that can’t be is left whole and owes the change', async () => {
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
		const owed = loadPending(v.app as never)
		expect(owed.notes).toEqual({ 'Notes/Away.md': 1 })
		expect(owed.changes).toEqual([{ id: 1, pdf: 'Papers/Paper.pdf', remap }])
	})

	test('past the cap, the rest are left whole, frontmatter too; the check moves each link once, in every holder', async () => {
		const { local, server, name } = heldNotes(keptOnDemandCap)
		// First by path, so the first pass downloads them: a canvas, a drawing and a sheet that link the PDF.
		local['A/Board.canvas'] = ''
		server['A/Board.canvas'] = JSON.stringify({ nodes: [{ id: 'a', type: 'file', file: 'Papers/Paper.pdf', subpath: '#page=3' }], edges: [] })
		local['A/Drawing.md'] = head
		server['A/Drawing.md'] = blockNote('oxidian-drawing', '{"version":1}', '{"id":"p","type":"pdf","x":0,"y":0,"w":1,"h":1,"link":"[[Paper.pdf#page=3&rect=1,2,3,4]]"}')
		local['A/Sheet.md'] = head
		server['A/Sheet.md'] = blockNote('oxidian-sheet', '{"sheet":"S","cell":"A1","input":"[[Paper.pdf#page=3]]"}')
		// Past the cap, one whose frontmatter (here on the device) links the PDF too.
		const linkedHead = '---\nsource: "[[Paper.pdf#page=3]]"\n---\n'
		local[name(keptOnDemandCap)] = linkedHead
		server[name(keptOnDemandCap)] = `${linkedHead}See [[Paper.pdf#page=3]].\n`
		const { v, sync } = keptOnDemandVault(local, server, { bookmarks: [{ type: 'file', path: 'Papers/Paper.pdf', subpath: '#page=3', title: 'Result' }] })

		const first = await followPageChanges(v.app as never, { pdf: pdfOf(v), remap }, false)
		const left = [name(keptOnDemandCap - 2), name(keptOnDemandCap - 1), name(keptOnDemandCap)]
		expect(sync.asked).toHaveLength(keptOnDemandCap)
		expect(first.unchecked).toEqual(left)
		for (const path of left) expect(v.textOf(path)).toBe(local[path])
		expect(JSON.parse(v.textOf('A/Board.canvas')!).nodes[0].subpath).toBe('#page=1')
		expect(v.textOf('A/Drawing.md')).toContain('"link":"[[Paper.pdf#page=1&rect=1,2,3,4]]"')
		expect(v.textOf('A/Sheet.md')).toContain('"input":"[[Paper.pdf#page=1]]"')

		sync.caughtUp = true
		const later = await first.checkUnchecked(false)
		// Exactly once: what the first pass followed isn't moved again (page 1 would become 2), holder by holder.
		expect(JSON.parse(v.textOf('A/Board.canvas')!).nodes[0].subpath).toBe('#page=1')
		expect(v.textOf('A/Drawing.md')).toContain('"link":"[[Paper.pdf#page=1&rect=1,2,3,4]]"')
		expect(v.textOf('A/Sheet.md')).toContain('"input":"[[Paper.pdf#page=1]]"')
		for (let i = 1; i <= keptOnDemandCap; i++) expect(v.textOf(name(i))).toContain('See [[Paper.pdf#page=1]].')
		expect((v.bookmarks!.items[0] as { subpath: string }).subpath).toBe('#page=1')
		expect(v.bookmarks!.saves).toBe(1)
		expect(v.textOf(name(keptOnDemandCap))).toBe('---\nsource: "[[Paper.pdf#page=1]]"\n---\nSee [[Paper.pdf#page=1]].\n')
		expect(later.unchecked).toEqual([])
		expect(later.changed).toBe(4)
		expect(loadPending(v.app as never).notes).toEqual({})
	})

	test('a later check reads only the notes it checks, not the vault’s', async () => {
		const { local, server, name } = heldNotes(keptOnDemandCap + 1)
		const { v } = keptOnDemandVault(local, server, {
			whole: {
				'Boards/Board.canvas': JSON.stringify({ nodes: [{ id: 'a', type: 'file', file: 'Papers/Paper.pdf', subpath: '#page=1' }], edges: [] }),
				'Notes/Sketch.md': blockNote('oxidian-drawing', '{"version":1}', '{"id":"p","type":"pdf","x":0,"y":0,"w":1,"h":1,"link":"[[Paper.pdf#page=1]]"}')
			}
		})
		const first = await followPageChanges(v.app as never, { pdf: pdfOf(v), remap }, false)
		const left = name(keptOnDemandCap + 1)
		expect(first.unchecked).toEqual([left])
		const read: string[] = []
		for (const method of ['read', 'cachedRead'] as const) {
			const original = v.app.vault[method]
			v.app.vault[method] = async (file: FakeFile) => {
				read.push(file.path)
				return original(file)
			}
		}
		await first.checkUnchecked(false)
		expect([...new Set(read)]).toEqual([left])
	})

	test('two page changes in a row, the first leaving notes past the cap: after the check every link is where both put it', async () => {
		const { local, server, name } = heldNotes(keptOnDemandCap + 3)
		const { v } = keptOnDemandVault(local, server)
		await followPageChanges(v.app as never, { pdf: pdfOf(v), remap: dropFirstOfThree }, false)
		const second = await followPageChanges(v.app as never, { pdf: pdfOf(v), remap: dropFirstOfTwo }, false)
		const left = [name(keptOnDemandCap + 1), name(keptOnDemandCap + 2), name(keptOnDemandCap + 3)]
		// The second change left them whole and listed them, rather than moving them by its own remap alone.
		expect(second.unchecked).toEqual(left)
		for (const path of left) expect(v.textOf(path)).toBe(head)
		for (let i = 1; i <= keptOnDemandCap; i++) expect(v.textOf(name(i))).toContain('See [[Paper.pdf#page=1]].')
		await second.checkUnchecked(false)
		for (let i = 1; i <= keptOnDemandCap + 3; i++) expect(v.textOf(name(i))).toContain('See [[Paper.pdf#page=1]].')
	})

	test('offline for two page changes, then checked from the later notice: both changes are applied, in order', async () => {
		const { v, sync } = keptOnDemandVault({ 'Notes/Lecture.md': head }, { 'Notes/Lecture.md': `${head}See [[Paper.pdf#page=3]].\n` })
		sync.online = false
		await followPageChanges(v.app as never, { pdf: pdfOf(v), remap: dropFirstOfThree }, false)
		const second = await followPageChanges(v.app as never, { pdf: pdfOf(v), remap: dropFirstOfTwo }, false)
		expect(second.unchecked).toEqual(['Notes/Lecture.md'])
		sync.online = true
		const later = await second.checkUnchecked(false)
		expect(v.textOf('Notes/Lecture.md')).toBe(`${head}See [[Paper.pdf#page=1]].\n`)
		expect(later.changed).toBe(2)
	})

	test('a note opened between two page changes still owes the first: the second leaves it, and the check applies both', async () => {
		const { v, sync } = keptOnDemandVault({ 'Notes/Lecture.md': head }, { 'Notes/Lecture.md': `${head}See [[Paper.pdf#page=3]].\n` })
		sync.online = false
		await followPageChanges(v.app as never, { pdf: pdfOf(v), remap: dropFirstOfThree }, false)
		sync.online = true
		// Opened: sync downloads it whole.
		await downloadQueued('Notes/Lecture.md')
		const second = await followPageChanges(v.app as never, { pdf: pdfOf(v), remap: dropFirstOfTwo }, false)
		expect(second.unchecked).toEqual(['Notes/Lecture.md'])
		expect(v.textOf('Notes/Lecture.md')).toBe(`${head}See [[Paper.pdf#page=3]].\n`)
		await checkPendingNotes(v.app as never, { notify: false })
		expect(v.textOf('Notes/Lecture.md')).toBe(`${head}See [[Paper.pdf#page=1]].\n`)
	})

	test('two checks at once (the notice’s button and the command) apply what a note owes once', async () => {
		const { v, sync } = keptOnDemandVault({ 'Notes/Lecture.md': head }, { 'Notes/Lecture.md': `${head}See [[Paper.pdf#page=3]].\n` })
		sync.online = false
		await followPageChanges(v.app as never, { pdf: pdfOf(v), remap }, false)
		sync.online = true
		await Promise.all([checkPendingNotes(v.app as never, { notify: false }), checkPendingNotes(v.app as never, { notify: false })])
		expect(v.textOf('Notes/Lecture.md')).toBe(`${head}See [[Paper.pdf#page=1]].\n`)
	})

	test('a check that can download only some leaves the others owed and listed, untouched', async () => {
		const { v, sync } = keptOnDemandVault(
			{ 'Notes/A.md': head, 'Notes/B.md': head },
			{ 'Notes/A.md': `${head}[[Paper.pdf#page=3]]\n`, 'Notes/B.md': `${head}[[Paper.pdf#page=3]]\n` }
		)
		sync.online = false
		await followPageChanges(v.app as never, { pdf: pdfOf(v), remap }, false)
		sync.online = true
		sync.unreachable.add('Notes/B.md')
		const later = await checkPendingNotes(v.app as never, { notify: false })
		expect(v.textOf('Notes/A.md')).toBe(`${head}[[Paper.pdf#page=1]]\n`)
		expect(v.textOf('Notes/B.md')).toBe(head)
		expect(later.unchecked).toEqual(['Notes/B.md'])
		expect(Object.keys(loadPending(v.app as never).notes)).toEqual(['Notes/B.md'])
	})

	test('a split part renamed before the check: the links follow it to its new name', async () => {
		const { v, sync } = keptOnDemandVault({ 'Notes/Lecture.md': head }, { 'Notes/Lecture.md': `${head}See [[Paper.pdf#page=2]].\n` }, { whole: { 'Papers/Paper (part 2).pdf': new Uint8Array([2]) } })
		sync.online = false
		const first = await followPageChanges(v.app as never, { pdf: pdfOf(v), remap: [1, 1], newFiles: [null, 'Papers/Paper (part 2).pdf'] }, false)
		expect(first.unchecked).toEqual(['Notes/Lecture.md'])
		v.rename('Papers/Paper (part 2).pdf', 'Papers/Chapter 2.pdf')
		updatePending(v.app as never, (state) => renamedIn(state, 'Papers/Paper (part 2).pdf', 'Papers/Chapter 2.pdf'))
		sync.online = true
		await checkPendingNotes(v.app as never, { notify: false })
		expect(v.textOf('Notes/Lecture.md')).toBe(`${head}See [[Chapter 2.pdf#page=1]].\n`)
	})

	test('a crop or rotate after the page change (the PDF rewritten, its pages not renumbered) doesn’t stop the check', async () => {
		const { v, sync } = keptOnDemandVault({ 'Notes/Lecture.md': head }, { 'Notes/Lecture.md': `${head}See [[Paper.pdf#page=3]].\n` })
		sync.online = false
		const first = await followPageChanges(v.app as never, { pdf: pdfOf(v), remap }, false)
		v.file('Papers/Paper.pdf').stat.mtime += 1
		v.file('Papers/Paper.pdf').stat.size += 10
		sync.online = true
		const later = await first.checkUnchecked(false)
		expect(v.textOf('Notes/Lecture.md')).toBe(`${head}See [[Paper.pdf#page=1]].\n`)
		expect(later.unchecked).toEqual([])
	})

	test('a note no more than its frontmatter is asked of sync’s queue, whose record of placeholders may lag a move', async () => {
		const { v, sync } = keptOnDemandVault(
			{ 'Courses/Moved.md': head, 'Courses/Away.md': head },
			{ 'Courses/Moved.md': `${head}See [[Paper.pdf#page=3]].\n`, 'Courses/Away.md': `${head}See [[Paper.pdf#page=3]].\n` },
			{ lagging: ['Courses/Moved.md', 'Courses/Away.md'], whole: { 'Notes/Properties only.md': head } }
		)
		sync.unreachable.add('Courses/Away.md')
		const result = await followPageChanges(v.app as never, { pdf: pdfOf(v), remap }, false)
		expect(v.textOf('Courses/Moved.md')).toBe(`${head}See [[Paper.pdf#page=1]].\n`)
		expect(result.unchecked).toEqual(['Courses/Away.md'])
		expect(v.textOf('Courses/Away.md')).toBe(head)
		// A note that really is only properties is asked too, and stays as it is.
		expect(sync.asked).toContain('Notes/Properties only.md')
		expect(v.textOf('Notes/Properties only.md')).toBe(head)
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

	test('counts the notes kept on demand that weren’t checked, even when nothing else needs saying', () => {
		expect(followSummary('Paper.pdf', { changed: 0, files: 0, problems: [], failed: [], unchecked: ['A.md'] })).toEqual({
			headline: 'No links to Paper.pdf needed updating.',
			uncheckedLine: '1 note kept on demand on this device wasn’t checked:'
		})
		expect(followSummary('Paper.pdf', { changed: 0, files: 0, problems: [], failed: [], unchecked: ['A.md', 'B.canvas'] })?.uncheckedLine).toBe('2 files kept on demand on this device weren’t checked:')
	})

	test('says nothing when nothing changed', () => {
		expect(followSummary('Paper.pdf', { changed: 0, files: 0, problems: [], failed: [] })).toBeNull()
	})
})
