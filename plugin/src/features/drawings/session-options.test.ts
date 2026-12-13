import { describe, expect, test } from 'bun:test'
import { defaultSettings } from '../../settings/settings'
import { mapDefaults } from './mindmap'
import { drawingOptions, mapDefaultsOf } from './session.svelte'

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
