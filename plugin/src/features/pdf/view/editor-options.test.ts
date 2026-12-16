import { expect, test } from 'bun:test'
import { defaultSettings } from '../../../settings/settings'
import { pdfEditorOptions } from './editor-options'

test('the PDF view’s editor collapses its tools while *Collapse the tools* is on, and shows them all when off', () => {
	expect(pdfEditorOptions(defaultSettings).collapseTools).toBe(true)
	expect(pdfEditorOptions({ ...defaultSettings, pdf: { ...defaultSettings.pdf, collapseTools: false } }).collapseTools).toBe(false)
	// (Its pages are its paper: no grid.)
	expect(pdfEditorOptions(defaultSettings).grid).toBe(false)
})
