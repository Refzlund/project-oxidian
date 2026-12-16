import { afterAll, beforeAll, expect, test } from 'bun:test'
import { emptyCompanion } from '../core/companion'
import type { Annotation, Companion, HighlightAnnotation } from '../core/types'
import { compileRunes, type CompiledRunes } from '../../../testing/rune-modules'
import { litLook, markSelection } from './highlights'
import type { SelectionPopupState as PopupState } from './selection-popup.svelte'
import type { PdfTextSelection } from './text-selection'

/*
	What the selection pop-up shows picked (its lit colour and style): the marks the selected text has NOW, never
	a colour or style picked for other text before, nor one of a mark since deleted (Arthur, 2026-12-16: after
	deleting an underline, selecting that text again showed *Underline* lit). The pop-up's state is the real rune
	module; the companion is changed as the view changes it (`markSelection`, a deletion).
*/

let runes: CompiledRunes
let SelectionPopupState: typeof PopupState

beforeAll(async () => {
	runes = await compileRunes(import.meta.dir, ['selection-popup'])
	;({ SelectionPopupState } = await runes.load<{ SelectionPopupState: typeof PopupState }>('selection-popup'))
})
afterAll(() => runes.remove())

const quote = { exact: 'Contrast', prefix: '', suffix: '' }
/** "Contrast" on page 2: span 4, characters 0–8. */
const contrast: PdfTextSelection = { parts: [{ page: 2, selection: [4, 0, 4, 8], quads: [[72, 600, 130, 612]], quote }], text: 'Contrast' }

let n = 0
const ids = () => `m${++n}`

/** A pop-up whose buttons do nothing: only what it shows is looked at. */
const newPopup = () => new SelectionPopupState({ pickColour() {}, pickStyle() {}, run() {}, remove() {} })

/** Opens the pop-up on selected text over a companion's annotations, as the view does. */
const show = (popup: PopupState, companion: Companion, selection = contrast) => popup.show(selection, { items: [], colours: ['yellow', 'red'], annotations: companion.annotations })

test('underline, delete the underline, select the same text: Underline is not lit', () => {
	const popup = newPopup()
	const underlined = markSelection(emptyCompanion(), contrast, 'red', 'underline', ids).companion
	// (The control: while the underline is there, it is what's lit.)
	show(popup, underlined)
	expect(popup.style).toBe('underline')
	expect(popup.colour).toBe('red')
	const deleted = { ...underlined, annotations: underlined.annotations.filter((a) => a.id !== underlined.annotations[0].id) }
	show(popup, deleted)
	expect(popup.style).toBeNull()
	expect(popup.colour).toBeNull()
})

test('a style picked for other text is not lit on the next text selected', () => {
	const popup = newPopup()
	// (As the pop-up's Underline button does before marking: then the pop-up closes.)
	popup.style = 'underline'
	popup.colour = 'red'
	popup.close()
	show(popup, emptyCompanion())
	expect(popup.style).toBeNull()
	expect(popup.colour).toBeNull()
})

test('a highlight clicked shows its own colour and style', () => {
	const popup = newPopup()
	const marked = markSelection(emptyCompanion(), contrast, 'green', 'strike', ids).companion
	const highlight = marked.annotations[0] as HighlightAnnotation
	popup.show({ ...contrast, highlight }, { items: [], colours: [], annotations: [] })
	expect([popup.colour, popup.style]).toEqual(['green', 'strike'])
})

test('lit: the marks covering all of the selection, the topmost on each page; none where part of it has none', () => {
	const sentence: PdfTextSelection = { ...contrast, parts: [{ ...contrast.parts[0], selection: [3, 5, 6, 2] }] }
	const underlined = markSelection(emptyCompanion(), sentence, 'red', 'underline', ids).companion
	// "Contrast" lies inside the underlined sentence.
	expect(litLook(underlined.annotations, contrast)).toEqual({ colour: 'red', style: 'underline' })
	// A highlight on top of it, over just "Contrast", is the one seen.
	const both = markSelection(underlined, contrast, 'yellow', 'highlight', ids).companion
	expect(litLook(both.annotations, contrast)).toEqual({ colour: 'yellow', style: 'highlight' })
	// Text running past the underline isn't all underlined.
	const longer: PdfTextSelection = { ...contrast, parts: [{ ...contrast.parts[0], selection: [3, 0, 4, 8] }] }
	expect(litLook(underlined.annotations, longer)).toEqual({ colour: null, style: null })
	// Another page's mark, or a comment's own invisible highlight, lights nothing.
	const elsewhere = underlined.annotations.map((a) => ({ ...a, page: 3 }) as Annotation)
	expect(litLook(elsewhere, contrast)).toEqual({ colour: null, style: null })
	const comments = underlined.annotations.map((a) => ({ ...a, color: 'none' }) as Annotation)
	expect(litLook(comments, contrast)).toEqual({ colour: null, style: null })
})

test('lit across pages: a colour or style the pages’ marks don’t share is not lit', () => {
	const twoPages: PdfTextSelection = { parts: [contrast.parts[0], { page: 3, selection: [0, 0, 0, 5], quads: [[72, 700, 100, 712]], quote }], text: 'Contrast Every' }
	const marked = markSelection(emptyCompanion(), twoPages, 'red', 'underline', ids).companion
	expect(litLook(marked.annotations, twoPages)).toEqual({ colour: 'red', style: 'underline' })
	const recoloured = { ...marked, annotations: marked.annotations.map((a, i) => (i === 1 ? ({ ...a, color: 'blue' } as Annotation) : a)) }
	expect(litLook(recoloured.annotations, twoPages)).toEqual({ colour: null, style: 'underline' })
})
