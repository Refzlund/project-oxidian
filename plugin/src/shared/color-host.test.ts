import { expect, test } from 'bun:test'
import { Window } from 'happy-dom'
import type OxidianPlugin from '../main'
import { askSystemColor, colorTabKey, pluginColorHost } from './color-host'

/** Obsidian's local storage of one vault on one device, and settings that count their saves. */
function fakeDevice(palette: string[] = []) {
	const stored = new Map<string, unknown>()
	const saves: number[] = []
	const app = {
		loadLocalStorage: (key: string) => (stored.has(key) ? stored.get(key) : null),
		saveLocalStorage: (key: string, value: unknown) => void (value === null ? stored.delete(key) : stored.set(key, value))
	}
	const settings = { data: { colors: { palette } }, changed: () => void saves.push(1) }
	/** The plugin as a spreadsheet's host gets it (each spreadsheet makes its own `ColorHost`). */
	const plugin = () => ({ app, settings, register: () => {} }) as unknown as OxidianPlugin
	return { stored, saves, settings, plugin }
}

// Mutants killed: the tab not stored (each picker back to Faded); stored per spreadsheet; stored in the
// settings (synced, and saved on every switch).
test('the tab shown is kept on the device: a picker in another spreadsheet, opened later, shows it', () => {
	const device = fakeDevice()
	const budget = pluginColorHost(device.plugin())
	expect(budget.tab()).toBe('faded')
	budget.setTab('vibrant')
	const trips = pluginColorHost(device.plugin())
	expect(trips.tab()).toBe('vibrant')
	expect(device.stored.get(colorTabKey)).toBe('vibrant')
	expect(device.saves).toEqual([])
})

test('a stored tab a newer version wrote (or nothing) reads as Faded', () => {
	const device = fakeDevice()
	device.stored.set(colorTabKey, 'neon')
	expect(pluginColorHost(device.plugin()).tab()).toBe('faded')
})

// Mutant killed: the palette changed without saving the settings (so it never reaches data.json or another device).
test('My Palette is the settings’ own: changing it saves them', () => {
	const device = fakeDevice(['#111111'])
	const host = pluginColorHost(device.plugin())
	expect(host.palette()).toEqual(['#111111'])
	host.setPalette(['#111111', '#abcdef'])
	expect(device.settings.data.colors.palette).toEqual(['#111111', '#abcdef'])
	expect(device.saves).toEqual([1])
})

// Mutants killed: a new input each time (one left in the page per pick); a listener added per ask (a cancelled
// ask applying its colour too).
test('the system’s colour picker: one hidden input per window, started at the colour; only the last ask gets the answer', () => {
	const window = new Window()
	const doc = window.document as unknown as Document
	const got: string[] = []
	const shown = new Set<HTMLInputElement>()
	askSystemColor(doc, '#112233', (color) => got.push(`first ${color}`), shown)
	askSystemColor(doc, '#445566', (color) => got.push(`second ${color}`), shown)
	expect(shown.size).toBe(1)
	const inputs = doc.querySelectorAll('input.oxidian-color-input')
	expect(inputs).toHaveLength(1)
	const input = inputs[0] as HTMLInputElement
	expect([input.type, input.value, input.getAttribute('aria-hidden'), input.tabIndex]).toEqual(['color', '#445566', 'true', -1])
	input.value = '#ABCDEF'
	input.dispatchEvent(new window.Event('change') as unknown as Event)
	expect(got).toEqual(['second #abcdef'])
})

// Mutant killed: the input kept (and with it the closed window's whole page) until the plugin unloads.
test('a pop-out window closing lets its input go', () => {
	const window = new Window()
	const doc = window.document as unknown as Document
	const shown = new Set<HTMLInputElement>()
	askSystemColor(doc, '#112233', () => {}, shown)
	const [input] = shown
	window.dispatchEvent(new window.Event('pagehide'))
	expect([shown.size, input.isConnected]).toEqual([0, false])
})
