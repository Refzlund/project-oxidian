import { describe, expect, test } from 'bun:test'
import { emptyCompanion, writeCompanionNote } from '../core/companion'
import type { CompanionHeader } from '../core/types'
import { PageLabelCache } from './page-labels'

/*
	The PDF's own page labels for link labels, without opening the PDF: read from the header of its companion
	note (where a view that read them remembered them), once per change of the note.
*/

/** A PDF as the cache knows one: its path and size. */
const pdf = { path: 'Papers/Paper.pdf', stat: { size: 100 } } as never
const main = 'Papers/Paper.pdf.annotations.md'

/** A companion note whose header keeps `labels` for the PDF it is placed against (of `size` bytes). */
function noteWith(labels: string[] | null, size = 100): string {
	const header: CompanionHeader = { version: 1, pageMap: 0, remaps: [], sha256: 'abc', size, pages: 3, ...(labels ? { pageLabels: { sha256: 'abc', labels } } : {}) }
	return writeCompanionNote(null, { ...emptyCompanion(), header }, 'Paper.pdf')
}

/** A vault of notes by path; `reads` counts what was read. */
function vaultOf(notes: Record<string, string>) {
	let clock = 1
	const files = new Map(Object.keys(notes).map((path) => [path, { path, stat: { mtime: clock, size: notes[path].length } }]))
	const counted = { reads: 0 }
	const vault = {
		getFileByPath: (path: string) => files.get(path) ?? null,
		cachedRead: async (file: { path: string }) => {
			counted.reads++
			return notes[file.path]
		}
	}
	/** Another device (or the view) changes a note. */
	const put = (path: string, text: string) => {
		notes[path] = text
		files.set(path, { path, stat: { mtime: ++clock, size: text.length } })
	}
	return { vault, counted, put }
}

describe('page labels for link labels', () => {
	test('numbers until the note is read, then its labels, and those who listen hear it once', async () => {
		const { vault, counted } = vaultOf({ [main]: noteWith(['i', 'ii', '1']) })
		const cache = new PageLabelCache(vault as never)
		let heard = 0
		cache.onChange(() => heard++)
		expect(cache.now(pdf)).toBeNull()
		expect(await cache.fresh(pdf)).toEqual(['i', 'ii', '1'])
		expect(cache.now(pdf)).toEqual(['i', 'ii', '1'])
		expect(heard).toBe(1)
		expect(counted.reads).toBe(1)
	})

	test('read again only when the note changes; the same labels again say nothing', async () => {
		const { vault, counted, put } = vaultOf({ [main]: noteWith(['i', 'ii', '1']) })
		const cache = new PageLabelCache(vault as never)
		let heard = 0
		cache.onChange(() => heard++)
		await cache.fresh(pdf)
		await cache.fresh(pdf)
		expect(counted.reads).toBe(1)
		put(main, `${noteWith(['i', 'ii', '1'])}\nA comment.\n`)
		cache.noteChanged(main)
		expect(await cache.fresh(pdf)).toEqual(['i', 'ii', '1'])
		expect(heard).toBe(1)
		put(main, noteWith(['a', 'b', 'c']))
		cache.noteChanged(main)
		expect(await cache.fresh(pdf)).toEqual(['a', 'b', 'c'])
		expect(heard).toBe(2)
		expect(counted.reads).toBe(3)
		// A change whose event hasn't come yet is seen by the next link that asks.
		put(main, noteWith(['x', 'y', 'z']))
		expect(await cache.fresh(pdf)).toEqual(['x', 'y', 'z'])
		expect(counted.reads).toBe(4)
	})

	test('a PDF without a companion note reads nothing; a note keeping no labels, or sync’s placeholder of it, is numbers', async () => {
		const none = vaultOf({})
		const cache = new PageLabelCache(none.vault as never)
		expect(cache.now(pdf)).toBeNull()
		expect(await cache.fresh(pdf)).toBeNull()
		expect(none.counted.reads).toBe(0)
		expect(await new PageLabelCache(vaultOf({ [main]: noteWith(null) }).vault as never).fresh(pdf)).toBeNull()
		expect(await new PageLabelCache(vaultOf({ [main]: '---\noxidian-pdf: "[[Paper.pdf]]"\n---\n' }).vault as never).fresh(pdf)).toBeNull()
	})

	test('a read that ends after a newer one doesn’t undo it', async () => {
		const { vault, put } = vaultOf({ [main]: noteWith(['i', 'ii', '1']) })
		const cache = new PageLabelCache(vault as never)
		// The first read waits until the second, of the note changed meanwhile, is done.
		let finishFirst: () => void = () => {}
		const cachedRead = vault.cachedRead
		vault.cachedRead = async (file) => {
			const text = await cachedRead(file)
			await new Promise<void>((resolve) => (finishFirst = resolve))
			return text
		}
		cache.now(pdf)
		vault.cachedRead = cachedRead
		put(main, noteWith(['a', 'b', 'c']))
		cache.noteChanged(main)
		expect(await cache.fresh(pdf)).toEqual(['a', 'b', 'c'])
		finishFirst()
		await new Promise((resolve) => setTimeout(resolve, 0))
		expect(cache.now(pdf)).toEqual(['a', 'b', 'c'])
	})

	test('a PDF of another size than the one its note is placed against is another PDF: numbers', async () => {
		const { vault } = vaultOf({ [main]: noteWith(['i', 'ii', '1'], 101) })
		expect(await new PageLabelCache(vault as never).fresh(pdf)).toBeNull()
	})

	test('a note that goes keeps nothing; one that comes is read, and those who listen hear both', async () => {
		const { vault, put } = vaultOf({})
		const cache = new PageLabelCache(vault as never)
		let heard = 0
		cache.onChange(() => heard++)
		expect(await cache.fresh(pdf)).toBeNull()
		put(main, noteWith(['i', 'ii', '1']))
		cache.noteChanged(main)
		expect(await cache.fresh(pdf)).toEqual(['i', 'ii', '1'])
		expect([heard, cache.version]).toEqual([1, 1])
		vault.getFileByPath = () => null
		cache.noteChanged(main)
		expect(cache.now(pdf)).toBeNull()
		expect([heard, cache.version]).toEqual([2, 2])
		// (Any other file changing reads nothing.)
		cache.noteChanged('Notes/Other.md')
		expect(heard).toBe(2)
	})

	test('a note that can’t be read is said once, and read again when it changes', async () => {
		const { vault, counted } = vaultOf({ [main]: noteWith(['i', 'ii', '1']) })
		const cachedRead = vault.cachedRead
		vault.cachedRead = async () => {
			counted.reads++
			throw new Error('EBUSY')
		}
		const errors: unknown[] = []
		const error = console.error
		console.error = (...args: unknown[]) => void errors.push(args)
		const cache = new PageLabelCache(vault as never)
		try {
			expect(await cache.fresh(pdf)).toBeNull()
			expect(await cache.fresh(pdf)).toBeNull()
		} finally {
			console.error = error
		}
		expect(errors).toHaveLength(1)
		vault.cachedRead = cachedRead
		cache.noteChanged(main)
		expect(await cache.fresh(pdf)).toEqual(['i', 'ii', '1'])
		expect(counted.reads).toBe(2)
	})

	test('a hostile label from a note is one plain line', async () => {
		const { vault } = vaultOf({ [main]: noteWith(['i\r\n<img src="https://example.invalid/l.png">', '\u202Eii', '1']) })
		expect(await new PageLabelCache(vault as never).fresh(pdf)).toEqual(['i <img src="https://example.invalid/l.png">', 'ii', '1'])
	})
})
