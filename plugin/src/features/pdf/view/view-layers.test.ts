import { describe, expect, test } from 'bun:test'
import { tools } from '../../drawings/tools'
import { clearAreaToolId, movePartToolId, redactToolId } from './area-marks'
import { markTools, selectTextTool } from './host-tools'
import type { DrawingElement } from '../../drawings/model'
import type { Annotation } from '../core/types'
import { hiddenClass, layerOfMark, layerOfTool, readHidden, toggled, viewLayers } from './view-layers'

describe('the tools that draw on each layer', () => {
	test('marking text draws highlights, Clear area and Move part of the page cleared areas and moved parts, and every editor tool but the pointers ink', () => {
		for (const mark of markTools) expect(layerOfTool(mark.id)).toBe('highlights')
		expect(layerOfTool(clearAreaToolId)).toBe('covers')
		expect(layerOfTool(movePartToolId)).toBe('covers')
		const drawing = tools.filter((tool) => tool.id !== 'select' && tool.id !== 'hand')
		// (The eraser among them: it changes ink, so it must never work on ink that can't be seen.)
		expect(drawing.map((tool) => tool.id)).toContain('eraser')
		for (const tool of drawing) expect(layerOfTool(tool.id)).toBe('ink')
	})

	test('looking, selecting, zooming and Redact draw on none; another tool is ink only when named', () => {
		for (const tool of ['select', 'hand', selectTextTool.id, 'pdf-zoom-area', redactToolId]) expect(layerOfTool(tool)).toBeNull()
		expect(layerOfTool('pdf-snippets')).toBeNull()
		expect(layerOfTool('pdf-snippets', ['pdf-snippets'])).toBe('ink')
	})
})

describe('the layer each mark is on', () => {
	test('highlights (every style), cleared areas with moved parts, and every other drawing element as ink; the PDF’s other kinds on none', () => {
		const mark = (type: string) => ({ id: type, type }) as unknown as Annotation
		expect(layerOfMark({ ...mark('highlight'), style: 'squiggly' } as Annotation)).toBe('highlights')
		expect(layerOfMark(mark('cover'))).toBe('covers')
		// (A moved part is a drawing element, but it's the page's content: hidden, the page is as it was.)
		expect(layerOfMark(mark('piece'))).toBe('covers')
		for (const type of ['stroke', 'rectangle', 'text', 'image', 'arrow']) expect(layerOfMark({ id: type, type } as unknown as DrawingElement)).toBe('ink')
		// (Redaction marks stay clickable whatever is hidden: no toggle hides them.)
		for (const type of ['redaction', 'bookmark', 'quote', 'field']) expect(layerOfMark(mark(type))).toBeNull()
	})
})

describe('a PDF’s hidden layers', () => {
	test('toggling hides a shown layer and shows a hidden one, kept in the menu’s order', () => {
		expect(toggled([], 'covers')).toEqual(['covers'])
		expect(toggled(['covers'], 'highlights')).toEqual(['highlights', 'covers'])
		expect(toggled(['highlights', 'covers'], 'highlights')).toEqual(['covers'])
	})

	test('stored layers are read back; anything else is dropped', () => {
		expect(readHidden(['forms', 'ink'])).toEqual(['ink', 'forms'])
		expect(readHidden(['ink', 'comments', 3, null])).toEqual(['ink'])
		for (const value of [null, undefined, 'ink', { ink: true }]) expect(readHidden(value)).toEqual([])
	})

	test('each layer has its own class on the view', () => {
		expect(new Set(viewLayers.map(hiddenClass)).size).toBe(viewLayers.length)
		expect(hiddenClass('forms')).toBe('oxidian-pdf-hide-forms')
	})
})
