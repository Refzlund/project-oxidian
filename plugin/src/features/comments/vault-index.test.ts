import { describe, expect, test } from 'bun:test'
import { startThread } from '@oxidian/comments/ops'
import { appendLines, applyEdits } from '@oxidian/comments/section'
import type { CommentIndex } from './inbox-index'

/*
	The index as the plugin starts it (`startIndex`), against a vault and metadata cache in memory: what the
	Comments setting and Obsidian's metadata decide about what is read.
*/

const { TFile } = await import('obsidian')
const { startIndex } = await import('./vault-index')

/** A Markdown file as the vault lists it. */
const fileOf = (path: string) => Object.assign(Object.create(TFile.prototype) as object, { path, extension: 'md' }) as { path: string }

/** A note's text with one thread in its comments section. */
function withThread(text: string): string {
	const { lines } = startThread({ by: 'p1', name: 'Ann' }, 'Hello', '2026-12-12T10:00:00.000Z', () => `id${Math.random().toString(36).slice(2, 8)}`)
	return applyEdits(text, [appendLines(text, lines)])
}

/** A note: its text on disk, and its sections as Obsidian's metadata cache has them now. */
interface Note {
	text: string
	sections: string[]
}

/** The plugin's vault, metadata cache and settings in memory, counting reads; the index started on them. */
function started(notes: Record<string, Note>, enabled: boolean) {
	const reads: string[] = []
	const events = new Map<string, (...args: unknown[]) => void>()
	const settingsListeners: (() => void)[] = []
	const data = { comments: { enabled } }
	const plugin = {
		app: {
			vault: {
				getMarkdownFiles: () => Object.keys(notes).map(fileOf),
				getFileByPath: (path: string) => (path in notes ? fileOf(path) : null),
				cachedRead: async (file: { path: string }) => (reads.push(file.path), notes[file.path].text),
				on: (name: string, callback: (...args: unknown[]) => void) => (events.set(`vault ${name}`, callback), {})
			},
			workspace: { onLayoutReady: (ready: () => void) => ready() },
			metadataCache: {
				getCache: (path: string) => (path in notes ? { sections: notes[path].sections.map((type) => ({ type })) } : null),
				on: (name: string, callback: (...args: unknown[]) => void) => (events.set(`metadata ${name}`, callback), {})
			}
		},
		settings: { data, onChange: (listener: () => void) => (settingsListeners.push(listener), () => {}) },
		register: () => {},
		registerEvent: () => {}
	}
	const index = startIndex(plugin as never)
	return {
		index,
		reads,
		/** Turns Comments on or off, as the setting does. */
		set: (on: boolean) => {
			data.comments.enabled = on
			for (const listener of settingsListeners) listener()
		},
		/** Obsidian's metadata cache read a note anew: it now has these sections. */
		reparsed: (path: string, sections: string[]) => {
			notes[path].sections = sections
			events.get('metadata changed')?.(fileOf(path), notes[path].text, { sections: sections.map((type) => ({ type })) })
		}
	}
}

/** Resolves once the index's first full read has finished. */
function loaded(index: CommentIndex): Promise<void> {
	return new Promise((resolve) => {
		if (index.loaded) return resolve()
		const off = index.subscribe(() => {
			if (!index.loaded) return
			off()
			resolve()
		})
	})
}

const held = (index: CommentIndex) => index.files().map((file) => file.path)

describe('the index as the plugin starts it', () => {
	test('with Comments off nothing is read; turned on, the first read runs (mutant: the index runs whatever the setting)', async () => {
		const { index, reads, set } = started({ 'A.md': { text: withThread('Note A\n'), sections: ['paragraph', 'html'] } }, false)
		await Bun.sleep(5)
		expect(reads).toEqual([])
		expect(index.loaded).toBe(false)

		set(true)
		await loaded(index)
		expect(held(index)).toEqual(['A.md'])
	})

	test('the first read skips a note whose metadata shows only plain sections (mutant: no metadata filter)', async () => {
		const { index, reads } = started(
			{
				'Plain.md': { text: 'Just text\n', sections: ['paragraph'] },
				'Commented.md': { text: withThread('Note\n'), sections: ['paragraph', 'html'] }
			},
			true
		)
		await loaded(index)
		expect(reads).toEqual(['Commented.md'])
		expect(held(index)).toEqual(['Commented.md'])
	})

	test('a note whose metadata was stale at the start is read once Obsidian reads it anew (mutant: no metadata listener)', async () => {
		// Its first comment came in while Obsidian was closed; its metadata is still the old note's.
		const { index, reads, reparsed } = started({ 'Synced.md': { text: withThread('Note\n'), sections: ['paragraph'] }, 'Plain.md': { text: 'Text\n', sections: ['paragraph'] } }, true)
		await loaded(index)
		expect(held(index)).toEqual([])

		reparsed('Synced.md', ['paragraph', 'html'])
		await index.flush()
		expect(held(index)).toEqual(['Synced.md'])

		// A plain note's re-read reads nothing.
		reparsed('Plain.md', ['paragraph'])
		await index.flush()
		expect(reads).toEqual(['Synced.md'])
	})
})
