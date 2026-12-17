import { describe, expect, test } from 'bun:test'
import { join } from 'node:path'
import type { CanvasFeature } from './session.svelte'

/*
	The editor's own views a host leaves out (`DrawingHost.hiddenFeatures`, a PDF's grid, find, map and position
	fields). Nothing mounts the editor in tests (`drawn-hook.test.ts`), so this reads `Drawing.svelte`'s source:
	every way each view opens (its key, the command palette, the zoom menu, its panel) asks `offers` first.
*/

describe("each view a host leaves out is never opened (Drawing.svelte's source)", async () => {
	const source = (await Bun.file(join(import.meta.dir, 'Drawing.svelte')).text()).replace(/\r\n/g, '\n')
	const all: CanvasFeature[] = ['grid', 'zen', 'minimap', 'fields', 'find']

	test('offers reads the host’s list, and nothing is left out without one', () => {
		expect(source).toContain('const offers = (feature: CanvasFeature) => !host.hiddenFeatures?.includes(feature)')
	})

	test('its key: Ctrl/Cmd+\' and Ctrl/Cmd+F go on; Alt+Z, Alt+M and Alt+/ do nothing', () => {
		expect(source).toContain(`if ((key === "'" && !offers('grid')) || (key.toLowerCase() === 'f' && !shift && !offers('find'))) return false`)
		expect(source).toContain(`((e.code === 'KeyZ' && offers('zen')) || (e.code === 'KeyM' && offers('minimap')) || (e.code === 'Slash' && offers('fields')))`)
		// (Before the read-only branch, which would take Ctrl/Cmd+F for the editor's find.)
		expect(source.indexOf("!offers('find'))) return false")).toBeLessThan(source.indexOf("if (readOnly && key.toLowerCase() === 'f' && !shift)"))
	})

	test('the command palette offers none of them', () => {
		for (const feature of all) expect({ feature, gated: new RegExp(`if \\(offers\\('${feature}'\\)( && [^)]*\\))?\\) add\\('${feature}'`).test(source) }).toEqual({ feature, gated: true })
	})

	test('the zoom menu and what is drawn: the map, the position fields and the find bar', () => {
		expect(source).toContain("if (offers('minimap')) menu.addItem((i) => i.setTitle(titleWithShortcut('Map of the drawing'")
		expect(source).toContain("if (offers('fields')) menu.addItem((i) => i.setTitle(titleWithShortcut('Position and size'")
		// (Shown or not is remembered on the device, for every drawing: the host's choice must still win.)
		expect(source).toContain("{#if mode === 'edit' && panels.minimap && offers('minimap') && !zen}")
		expect(source).toContain("{#if mode === 'edit' && panels.fields && offers('fields') && fieldValues && !zen}")
		expect(source).toContain("{#if findOpen && offers('find')}")
	})
})
