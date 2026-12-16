import { describe, expect, test } from 'bun:test'
import { defaultSettings, withDefaults } from '../../settings/settings'
import { mapDefaults } from './mindmap'
import { drawingOptions, mapDefaultsOf } from './session.svelte'
import type { SavedBrush } from './brushes'

describe('new mind maps take their look from the settings', () => {
	test('the default settings are the built-in defaults', () => {
		expect(mapDefaultsOf(defaultSettings.drawings)).toEqual(mapDefaults)
	})

	test('every chosen setting becomes the look, and the colour with its opacity', () => {
		const drawings = { ...defaultSettings.drawings, mindLayout: 'radial', mindBranch: 'straight', mindIdeas: 'pill', mindCentre: 'circle', mindSpacing: 'roomy', mindColours: 'rainbow', mindLineColour: 'blue', mindLineOpacity: 60 } as const
		const out = mapDefaultsOf(drawings)
		expect(out.look).toEqual({ layout: 'radial', branch: 'straight', nodes: 'pill', center: 'circle', spacing: 'roomy', colors: 'rainbow' })
		expect(out.colour).toBe('blue/60')
		// (At full opacity, the bare colour.)
		expect(mapDefaultsOf({ ...drawings, mindLineColour: 'green', mindLineOpacity: 100 }).colour).toBe('green')
		// And what a drawing is given: the drawing options carry them.
		const settings = { ...defaultSettings, drawings }
		expect(drawingOptions(settings).mapDefaults).toEqual(out)
	})
})

describe('the Comments setting', () => {
	test('off, a drawing offers no Comment tool and no Shift+C (mutant: comments always offered)', () => {
		expect(drawingOptions({ ...defaultSettings, comments: { ...defaultSettings.comments, enabled: false } }).comments).toBe(false)
		expect(drawingOptions({ ...defaultSettings, comments: { ...defaultSettings.comments, enabled: true } }).comments).toBe(true)
	})
})

describe('saved brushes reach the drawings from the settings', () => {
	const brush: SavedBrush = { id: 'b1', name: 'Ink', brush: 'pencil', widthBy: ['nib'], size: 6, stroke: 'red/60' }

	test('a saved brush is kept by the settings, and one a newer version wrote is dropped alone', () => {
		const saved = withDefaults({ drawings: { brushes: [brush, { id: 'b2', name: 'Odd', brush: 'watercolour', widthBy: [], size: 4, stroke: 'red' }] } })
		expect(saved.drawings.brushes).toEqual([brush])
		expect(withDefaults(undefined).drawings.brushes).toEqual([])
	})

	test('the drawing options carry them', () => {
		const settings = { ...defaultSettings, drawings: { ...defaultSettings.drawings, brushes: [{ ...brush, widthBy: [...brush.widthBy] }] } }
		expect(drawingOptions(settings).brushes.map((b) => b.id)).toEqual(['b1'])
	})
})

describe('collapsing the toolbar (a PDF’s *Collapse the tools*)', () => {
	test('a drawing never collapses its tools: its options carry no `collapseTools` (only the PDF view adds it)', () => {
		expect(drawingOptions(defaultSettings).collapseTools).toBeUndefined()
	})

	test('the editor shows the collapsed bar only with the option, and picking a tool or Escape collapses it again', async () => {
		// (Read from the source, as the editor isn't mounted in tests: this sees the wiring is there, not that it works.)
		const source = (await Bun.file(new URL('./Drawing.svelte', import.meta.url)).text()).replace(/\r\n/g, '\n')
		expect(source).toContain('const toolsCollapsed = $derived(!!session.options.collapseTools && !toolsOpen)')
		expect(source).toMatch(/function pickTool\(next: string\) \{\n\t\ttoolMenu = null\n\t\ttoolsOpen = false\n/)
		expect(source).toContain('{#if toolsCollapsed}')
		expect(source).toMatch(/if \(toolsOpen\) \{\n\t+toolsOpen = false\n\t+e\.stopPropagation\(\)/)
	})
})
