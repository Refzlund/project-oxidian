import { describe, expect, test } from 'bun:test'
import { join } from 'node:path'
import { mergeDrawings } from '@oxidian/drawing/merge'
import { parseCompanion, serializeCompanion } from '../pdf/core/companion'
import { parseDrawing, serializeDrawing } from './format'
import type { BoxElement, DrawingElement } from './model'
import { fittedSize, fixedByResize, isAutoSized, OwedSizes, pastedTextSize, pastedTextWidth, refitsOnChange, withSizing } from './text-size'

/*
	A text box sized to its text (`autoSize`) or with a fixed width its text wraps in (`text-size.ts`). The
	measuring is the editor's, on screen (`Drawing.svelte`'s `measure` and `followTypedSize`); nothing mounts the
	editor in tests (as `drawn-hook.test.ts` says), so its wiring is read from the source, as `placed-text.test.ts`
	reads it.
*/

/** A text box at (10, 20), 240 wide, one line of 20px text tall. */
const text = (more: Partial<BoxElement> = {}): BoxElement => ({ id: 't', type: 'text', x: 10, y: 20, w: 240, h: 28, text: '1 + 1 = 2', fontSize: 20, ...more })

describe('which text boxes are sized to their text', () => {
	test('only one saying so: a text saved before the field has a fixed width', () => {
		expect(isAutoSized(text({ autoSize: true }))).toBe(true)
		expect(isAutoSized(text())).toBe(false)
		expect(isAutoSized(text({ autoSize: false }))).toBe(false)
		// (A newer version's other value is not this one's "auto": read as fixed, so the box keeps its size.)
		expect(isAutoSized(text({ autoSize: 'grow' as unknown as boolean }))).toBe(false)
	})

	test('never a shape, a mind map idea (its map sizes it) or a width set from a value', () => {
		expect(isAutoSized({ ...text({ autoSize: true }), type: 'rectangle' })).toBe(false)
		expect(isAutoSized(text({ autoSize: true, mind: { root: 'r' } as BoxElement['mind'] }))).toBe(false)
		expect(isAutoSized(text({ autoSize: true, bind: { w: '$width' } }))).toBe(false)
		// (A blank expression sets nothing.)
		expect(isAutoSized(text({ autoSize: true, bind: { w: '  ' } }))).toBe(true)
	})
})

describe('the size kept from the text as measured', () => {
	test('auto: as wide and tall as the text, short or long', () => {
		expect(fittedSize(text({ autoSize: true }), { w: 84, h: 28 })).toEqual({ w: 84 })
		expect(fittedSize(text({ autoSize: true }), { w: 900, h: 56 })).toEqual({ w: 900, h: 56 })
	})

	test('fixed: the width stays (the text wraps in it); only the height follows the text', () => {
		expect(fittedSize(text(), { w: 84, h: 28 })).toBeNull()
		expect(fittedSize(text(), { w: 240, h: 84 })).toEqual({ h: 84 })
	})

	test('never under one line, and nothing for a pixel’s difference (fonts rounding apart)', () => {
		expect(fittedSize(text({ autoSize: true, w: 84, h: 40 }), { w: 84, h: 10 })).toEqual({ h: 28 })
		expect(fittedSize(text({ autoSize: true, w: 84 }), { w: 84.9, h: 28.9 })).toBeNull()
		expect(fittedSize(text({ autoSize: true, w: 84 }), { w: 0, h: 28 })).toEqual({ w: 1 })
	})
})

describe('switching between auto size and a fixed width', () => {
	test('the style option sets it on text boxes, and fixed leaves the field out (as older texts have it)', () => {
		const auto = withSizing(text(), true)
		expect(auto.autoSize).toBe(true)
		const fixed = withSizing(auto, false)
		expect('autoSize' in fixed).toBe(false)
		expect(fixed.w).toBe(240)
		// (Not on shapes or mind map ideas.)
		const shape: DrawingElement = { ...text(), type: 'rectangle' }
		expect(withSizing(shape, true)).toBe(shape)
		const idea = text({ mind: { root: 'r' } as BoxElement['mind'] })
		expect(withSizing(idea, true)).toBe(idea)
	})

	test('dragging its width fixes it; a drag that leaves the width alone (top or bottom) keeps it auto', () => {
		const auto = text({ autoSize: true })
		expect('autoSize' in fixedByResize(auto, { ...auto, w: 160 })).toBe(false)
		expect(fixedByResize(auto, { ...auto, h: 90 }).autoSize).toBe(true)
		// (A fixed one, or anything else, is left as it is.)
		const fixed = text()
		const wider = { ...fixed, w: 300 }
		expect(fixedByResize(fixed, wider)).toBe(wider)
	})
})

describe('when a measured size is saved', () => {
	test('for an auto-sized text whose text, text size or sizing changed here, or that was just made', () => {
		const auto = text({ autoSize: true })
		expect(refitsOnChange(undefined, auto)).toBe(true)
		expect(refitsOnChange(auto, { ...auto, text: '1 + 1 = 2 and more' })).toBe(true)
		expect(refitsOnChange(auto, { ...auto, fontSize: 28 })).toBe(true)
		expect(refitsOnChange(text(), auto)).toBe(true)
	})

	test('not for one moved or left as it was, nor for a fixed one (its height is kept on screen, as before)', () => {
		const auto = text({ autoSize: true })
		expect(refitsOnChange(auto, { ...auto, x: 50 })).toBe(false)
		expect(refitsOnChange(text(), text({ text: 'changed' }))).toBe(false)
	})
})

describe('which measured sizes are saved (`OwedSizes`)', () => {
	const auto = text({ autoSize: true })

	test('a drawing just opened owes nothing: no size measured on opening is saved, however it differs', () => {
		const opened = new OwedSizes()
		expect(opened.owes(auto)).toBe(false)
		expect(opened.owes(text({ autoSize: true, id: 'other' }))).toBe(false)
		// (Nor after this person changes something else: a move, a fixed text's words.)
		opened.saved([auto, text({ id: 'f' })], [{ ...auto, x: 50 }, text({ id: 'f', text: 'changed' })])
		expect(opened.owes(auto)).toBe(false)
		expect(opened.owes(text({ id: 'f', autoSize: true }))).toBe(false)
	})

	test('a text this person changed owes its size for as long as it’s shown, however late it settles', () => {
		const owed = new OwedSizes()
		owed.saved([auto], [{ ...auto, text: 'longer' }])
		expect(owed.owes(auto)).toBe(true)
		// (Its own measured size saved, and the maths typeset later: still owed.)
		owed.saved([{ ...auto, text: 'longer' }], [{ ...auto, text: 'longer', w: 300 }])
		expect(owed.owes(auto)).toBe(true)
		// (A new one too, and one switched to auto size; one switched to a fixed width owes nothing.)
		const fresh = new OwedSizes()
		fresh.saved([text()], [auto, text({ id: 'n', autoSize: true })])
		expect([fresh.owes(auto), fresh.owes(text({ id: 'n', autoSize: true })), fresh.owes(text())]).toEqual([true, true, false])
	})

	test('it stops owing when its content changes elsewhere, when it goes, or when another note is shown', () => {
		const owed = new OwedSizes()
		const typed = { ...auto, text: 'longer' }
		owed.saved([auto], [typed])
		// (Its own save coming back, rounded, changes nothing.)
		owed.arrived([typed], [{ ...typed, w: 84.004 }])
		expect(owed.owes(typed)).toBe(true)
		owed.arrived([typed], [{ ...typed, text: 'theirs' }])
		expect(owed.owes(typed)).toBe(false)
		owed.saved([auto], [typed])
		owed.saved([typed], [])
		expect(owed.owes(typed)).toBe(false)
		owed.saved([auto], [typed])
		owed.clear()
		expect(owed.owes(typed)).toBe(false)
	})
})

describe('a pasted text', () => {
	/** Ten pixels a letter. */
	const measure = (line: string) => line.length * 10

	test('sized to its text when its longest line fits, wrapping at a readable width when it does not', () => {
		expect(pastedTextSize('short\nlines', 20, measure)).toEqual({ w: 50, autoSize: true })
		expect(pastedTextSize('x'.repeat(100), 20, measure)).toEqual({ w: pastedTextWidth })
	})
})

describe('the field in the files', () => {
	const line = '{"id":"t","type":"text","x":10,"y":20,"w":84,"h":28,"text":"1 + 1 = 2","fontSize":20,"autoSize":true}'

	test('a drawing keeps it, and a text without it reads back without it (fixed, at its size)', () => {
		const drawing = parseDrawing(`{"version":1}\n${line}\n{"id":"o","type":"text","x":0,"y":0,"w":240,"h":28,"text":"old"}`)
		expect(drawing.elements.map((el) => [el.id, isAutoSized(el), el.w])).toEqual([
			['t', true, 84],
			['o', false, 240]
		])
		expect(serializeDrawing(drawing).split('\n')[1]).toBe(line)
		expect(serializeDrawing(drawing)).not.toContain('"autoSize":false')
	})

	test('a PDF’s companion note keeps it on its text lines too', () => {
		const companion = parseCompanion(`{"version":1}\n{"id":"t","type":"text","page":1,"map":0,"x":10,"y":20,"w":84,"h":28,"text":"1 + 1 = 2","autoSize":true}`)
		expect(companion.annotations).toHaveLength(1)
		expect(isAutoSized(companion.annotations[0] as DrawingElement)).toBe(true)
		expect(serializeCompanion(companion)).toContain('"autoSize":true')
	})

	test('sync merges it as any field: one side switching it, the other moving the box, keeps both', () => {
		const base = { version: 1, elements: [text()] }
		const ours = { version: 1, elements: [withSizing(text(), true)] }
		const theirs = { version: 1, elements: [text({ x: 99 })] }
		const merged = mergeDrawings(base, ours, theirs)
		expect(merged.conflicts).toEqual([])
		expect(merged.drawing.elements[0]).toMatchObject({ x: 99, autoSize: true })
	})
})

describe('the editor sizes text boxes so (read from `Drawing.svelte`)', async () => {
	const source = (await Bun.file(join(import.meta.dir, 'Drawing.svelte')).text()).replace(/\r\n/g, '\n')
	const css = (await Bun.file(join(import.meta.dir, '../../../styles.css')).text()).replace(/\r\n/g, '\n')

	/** The body of the editor's function `name`, from its first line to its closing brace (one tab in). */
	const body = (name: string) => {
		const start = source.indexOf(`\tfunction ${name}(`)
		expect({ name, found: start > -1 }).toEqual({ name, found: true })
		return source.slice(start, source.indexOf('\n\t}\n', start))
	}

	test('a new text box is sized to its text; a table keeps its width', () => {
		expect(body('placeText')).toContain('autoSize: true')
		expect(source).toMatch(/type: 'text', x: at\.x, y: at\.y, w: 320, h: style\.fontSize \* 4\.5, text: tableTemplate, fontSize: style\.fontSize, stroke: style\.textColor \}/)
		expect(body('pastePlainText')).toContain('pastedTextSize(text.trim(), style.fontSize, measureIdea)')
	})

	test('shown, an auto-sized text is laid out unwrapped and measured into its box; typed, its box follows the editor', () => {
		expect(source).toContain("class={['oxidian-drawing-text', `is-${el.align ?? 'left'}`, { 'is-auto': isAutoSized(el) }]}")
		expect(body('measure')).toContain('fittedSize(element, { w: el.offsetWidth + 1, h: el.offsetHeight })')
		expect(body('followTypedSize')).toContain('fittedSize(element, { w: (box.offsetWidth + 1) / zoom, h: box.offsetHeight / zoom })')
		expect(source).toContain('style:width={auto ? undefined :')
		expect(source).toContain('{@attach followTypedSize}')
		for (const rule of ['.oxidian-drawing-text.is-auto {\n\twidth: max-content;', '.oxidian-drawing-textbox.is-auto {\n\twidth: max-content;']) expect(css).toContain(rule)
	})

	test('a measured size is saved only when owed: the ledger is fed by this person’s saves alone', () => {
		// (Opening a drawing doesn't save, so nothing is owed and nothing measured on opening is saved.)
		expect(source.match(/owedSizes\.saved\(/g)).toHaveLength(1)
		expect(body('save')).toContain('owedSizes.saved(lastSaved.elements, elements)')
		expect(body('takeElsewhere')).toContain('owedSizes.arrived(lastSaved.elements, next.elements)')
		expect(body('showOtherNote')).toContain('owedSizes.clear()')
		const measure = body('measure')
		expect(measure).toContain('if (owedSizes.owes(element) && !gesture) save()')
		expect(measure.match(/save\(\)/g)).toHaveLength(1)
	})

	test('while typing, the size is held apart from the elements and given to the element as editing ends', () => {
		const follow = body('followTypedSize')
		expect(follow).toContain('if (size) typedSize = { id, w: element.w, h: element.h, ...size }')
		expect(follow).not.toContain('elements =')
		expect(body('finishEditing')).toContain('if (typedSize?.id === id) elements = elements.map((x) => (x.id === id ? withTypedSize(x) : x))')
	})

	test('a side handle’s drag fixes the width; the style bar switches it', () => {
		expect(source).toContain('.map((el, i) => fixedByResize(g.before[i], el))')
		expect(body('setTextSizing')).toContain('withSizing(el, auto)')
		const menu = body('textSizeMenu')
		expect(menu).toContain("setTitle('Auto size')")
		expect(menu).toContain("setTitle('Fixed width')")
	})

	test('no outline round a text box being typed: the selection’s box shows it once it is not', () => {
		expect(css).toContain('.oxidian-drawing-textbox.is-text {\n\toutline: none;')
	})
})
