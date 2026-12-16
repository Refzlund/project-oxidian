import { afterEach, describe, expect, test } from 'bun:test'
import { frontmatterBlock } from '@oxidian/metadata'
import type OxidianPlugin from '../../../main'
import { doc } from '../../../testing/obsidian-dom'
import { emptyCompanion, writeCompanionNote } from '../core/companion'
import type { Annotation } from '../core/types'
import { setOnDemandFiles } from '../store/on-demand'
import { saveMemory } from '../view/view-memory'
import { PdfEmbeds } from './service'

/*
	How embedded pages look follows the PDF's own look (design → Following the theme): its companion note's once
	read, else the one chosen in its view on this device (the view's memory), and changes as soon as either does.
	Obsidian's app is stood in for: local storage, and events that are never fired except the theme's.
*/

/** What the services made here registered with their plugin: undone after each test (they hear view memory). */
const cleanups: (() => void)[] = []
afterEach(() => cleanups.splice(0).forEach((cleanup) => cleanup()))

/**
 * The embeds service over a stand-in app; `theme()` fires Obsidian's theme change.
 * @param notes - the vault's notes, by path, as text
 */
function service(notes: Record<string, string> = {}) {
	const stored = new Map<string, unknown>()
	const themeListeners: (() => void)[] = []
	const file = (path: string) => ({ path, stat: { mtime: 1, size: notes[path]?.length ?? 0 } })
	const app = {
		vault: {
			on: () => ({}),
			getFileByPath: (path: string) => (path in notes ? file(path) : null),
			getFiles: () => Object.keys(notes).map(file),
			cachedRead: async (f: { path: string }) => notes[f.path] ?? ''
		},
		workspace: { on: (name: string, listener: () => void) => (name === 'css-change' && themeListeners.push(listener), {}) },
		loadLocalStorage: (key: string) => stored.get(key) ?? null,
		saveLocalStorage: (key: string, value: unknown) => stored.set(key, value)
	}
	const plugin = {
		app,
		registerEvent: () => {},
		register: (cleanup: () => void) => void cleanups.push(cleanup),
		settings: { data: { pdf: { darkMode: 'theme', lightMode: 'original', keepPictures: true } } }
	}
	return { embeds: new PdfEmbeds(plugin as unknown as OxidianPlugin), app: app as never, theme: () => themeListeners.forEach((listener) => listener()) }
}

describe('embedded pages’ look', () => {
	test('is the look chosen for the PDF in its view, else the settings’ for the theme', () => {
		const { embeds, app } = service()
		const el = doc.createElement('div')
		doc.body.appendChild(el)
		expect(embeds.look(el, 'Paper.pdf').mode).toBe('original')
		saveMemory(app, 'Paper.pdf', { cx: 0, cy: 0, zoom: 1, mode: 'sepia' })
		expect(embeds.look(el, 'Paper.pdf').mode).toBe('sepia')
		expect(embeds.look(el, 'Other.pdf').mode).toBe('original')
	})

	test('changes when a look is chosen for that PDF, and on a theme change, and not for other PDFs', () => {
		const { embeds, app, theme } = service()
		const heard: string[] = []
		const stop = embeds.onLook('Paper.pdf', () => heard.push('Paper'))
		embeds.onLook('Other.pdf', () => heard.push('Other'))
		saveMemory(app, 'Paper.pdf', { cx: 0, cy: 0, zoom: 1, mode: 'sepia' })
		expect(heard).toEqual(['Paper'])
		theme()
		expect(heard.sort()).toEqual(['Other', 'Paper', 'Paper'])
		stop()
		saveMemory(app, 'Paper.pdf', { cx: 0, cy: 0, zoom: 1, mode: 'original' })
		expect(heard).toHaveLength(3)
	})

	test("is the PDF's companion note's look once embeds have read it, over this device's, and is told when read", async () => {
		const note = writeCompanionNote(null, { ...emptyCompanion(), header: { ...emptyCompanion().header, look: 'sepia' } }, 'Paper.pdf')
		const notes: Record<string, string> = { 'Paper.pdf.annotations.md': note }
		const { embeds, app } = service(notes)
		const el = doc.createElement('div')
		doc.body.appendChild(el)
		saveMemory(app, 'Paper.pdf', { cx: 0, cy: 0, zoom: 1, mode: 'theme' })
		const heard: string[] = []
		embeds.onLook('Paper.pdf', () => heard.push('Paper'))
		await embeds.annotations({ path: 'Paper.pdf' } as never)
		expect(heard).toEqual(['Paper'])
		expect(embeds.look(el, 'Paper.pdf').mode).toBe('sepia')
		// Read again unchanged: nothing to tell.
		notes['Paper.pdf.annotations.md'] = `${note}\n`
		await embeds.annotations({ path: 'Paper.pdf' } as never)
		expect(heard).toHaveLength(1)
		// The note gone: this device's look again.
		delete notes['Paper.pdf.annotations.md']
		await embeds.annotations({ path: 'Paper.pdf' } as never)
		expect(heard).toHaveLength(2)
		expect(embeds.look(el, 'Paper.pdf').mode).toBe('theme')
	})
})

describe('what an `#id=` link reads', () => {
	test("its annotation's page once embeds have read the PDF's note, and nothing is read for it", async () => {
		const highlight = { id: 'h1', type: 'highlight', page: 4, map: 0, color: 'yellow', quads: [[72, 640, 410, 652]], quote: { exact: 'x', prefix: '', suffix: '' } } as Annotation
		const note = writeCompanionNote(null, { ...emptyCompanion(), annotations: [highlight] }, 'Paper.pdf')
		const { embeds } = service({ 'Paper.pdf.annotations.md': note })
		const pdf = { path: 'Paper.pdf' } as never
		expect(embeds.annotationPage(pdf, 'h1')).toBeNull()
		await embeds.annotations(pdf)
		expect(embeds.annotationPage(pdf, 'h1')).toBe(4)
		expect(embeds.annotationPage(pdf, 'h2')).toBeNull()
	})
})

describe('notes sync keeps on demand, in embeds', () => {
	afterEach(() => setOnDemandFiles(() => null))

	test('a note that is only a placeholder is left out and asked for; the others are shown, and nothing refuses', async () => {
		const highlight = { id: 'h1', type: 'highlight', page: 4, map: 0, color: 'yellow', quads: [[72, 640, 410, 652]], quote: { exact: 'x', prefix: '', suffix: '' } } as Annotation
		const part = 'Paper.pdf.annotations 51-100.md'
		const later = { ...emptyCompanion(), header: { version: 1 as const, pageMap: 0, remaps: [], part: '51-100' }, annotations: [{ ...highlight, id: 'h60', page: 60 } as Annotation] }
		const { embeds } = service({
			'Paper.pdf.annotations.md': writeCompanionNote(null, { ...emptyCompanion(), annotations: [highlight] }, 'Paper.pdf'),
			[part]: frontmatterBlock(writeCompanionNote(null, later, 'Paper.pdf'))
		})
		// Offline: the download fails, and the embed goes on without the part.
		const asked: string[] = []
		setOnDemandFiles(() => ({
			placeholderOf: (path: string) => (path === part ? { size: 1 } : null),
			downloadNow: async (path: string) => {
				asked.push(path)
				return false
			},
			markUsed: async () => {},
			connected: false,
			events: { on: () => () => {} }
		}))
		const shown = await embeds.annotations({ path: 'Paper.pdf' } as never)
		expect(shown.map((a) => a.id)).toEqual(['h1'])
		expect(asked).toEqual([part])
	})
})
