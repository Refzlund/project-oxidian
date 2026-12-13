import { afterEach, describe, expect, test } from 'bun:test'
import type OxidianPlugin from '../../../main'
import { doc } from '../../../testing/obsidian-dom'
import { saveMemory } from '../view/view-memory'
import { PdfEmbeds } from './service'

/*
	How embedded pages look follows the look chosen for their PDF in its view on this device (design → Following
	the theme), read from the view's memory, and changes as soon as it's chosen there. Obsidian's app is stood
	in for: local storage, and events that are never fired except the theme's.
*/

/** What the services made here registered with their plugin: undone after each test (they hear view memory). */
const cleanups: (() => void)[] = []
afterEach(() => cleanups.splice(0).forEach((cleanup) => cleanup()))

/** The embeds service over a stand-in app; `theme()` fires Obsidian's theme change. */
function service() {
	const stored = new Map<string, unknown>()
	const themeListeners: (() => void)[] = []
	const app = {
		vault: { on: () => ({}) },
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
})
