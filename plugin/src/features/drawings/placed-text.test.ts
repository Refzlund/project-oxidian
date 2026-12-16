import { describe, expect, test } from 'bun:test'
import { join } from 'node:path'
import { paperClass } from './paper'

/*
	A text box placed and left empty, a double-click on empty canvas, and the box being typed over a host's paper.
	Nothing mounts the editor in tests (as `drawn-hook.test.ts` says), so this reads `Drawing.svelte`'s source:
	it sees each rule where it stands, not the editor running. Tried in Obsidian 1.15.1 (2026-12-16): a PDF's
	Text tool, Escape on an empty box and on one holding only spaces, left Undo disabled; a box with text took one
	step; a drawing's double-click still placed a box.
*/

const source = (await Bun.file(join(import.meta.dir, 'Drawing.svelte')).text()).replace(/\r\n/g, '\n')

/** The body of the editor's function `name`, from its first line to its closing brace (one tab in). */
function body(name: string): string {
	const start = source.indexOf(`\tfunction ${name}(`)
	expect({ name, found: start > -1 }).toEqual({ name, found: true })
	return source.slice(start, source.indexOf('\n\t}\n', start))
}

/** Where `text` is in `within`; it must be there. */
function at(within: string, text: string): number {
	const i = within.indexOf(text)
	expect({ text, found: i > -1 }).toEqual({ text, found: true })
	return i
}

describe('a text box placed and left empty goes as if never placed', () => {
	test('the Text tool and the double-click place it through `placeText`, which takes no undo step yet', () => {
		const place = body('placeText')
		expect(place).not.toContain('remember(')
		// (The drawing before it, for the step taken once it has text.)
		expect(at(place, 'const before = elements')).toBeLessThan(at(place, 'elements = [...elements, el]'))
		expect(at(place, 'startEditing(el.id, true)')).toBeLessThan(at(place, 'editBefore = before'))
		expect(source.match(/placeText\(snapPoint\(world, e\)\)/g)).toHaveLength(2)
		// (No other empty text box is made by hand.)
		expect(source).not.toMatch(/text: '', fontSize: style\.fontSize[^\n]*\n\t+remember\(\)/)
	})

	test('left empty or only white space: removed, with no step and nothing saved unless it was saved meanwhile', () => {
		const finish = body('finishEditing')
		expect(finish).toContain('const placed = before !== null && newTextId === id')
		const emptyArm = finish.slice(at(finish, "if (el.type === 'text' && !text.trim()) {"), at(finish, '} else if (typedEmbed) {'))
		const vanish = emptyArm.slice(at(emptyArm, 'if (placed) {'))
		expect(vanish).toContain('if (lastSaved.elements.some((x) => x.id === id)) save()')
		expect(vanish).toContain('return')
		expect(vanish).not.toContain('remember(')
		// (Typed: the step is the drawing before it was placed, taken as editing ends.)
		expect(finish.slice(at(finish, 'if (before) {'))).toContain('remember(before)')
	})

	test('another step while it is typed takes its step first, so the steps keep their order', () => {
		expect(body('settlePlacement')).toContain('history.push(editBefore)')
		for (const name of ['remember', 'hostRecordStep', 'undo', 'redo']) {
			const fn = body(name)
			expect({ name, settles: at(fn, 'settlePlacement()') < fn.indexOf('history.') }).toEqual({ name, settles: true })
		}
	})
})

describe('a double-click on empty canvas', () => {
	test('places a text box unless the host says not to (a PDF)', () => {
		const dbl = body('onDoubleClick')
		expect(dbl).toContain("if (!hit && host.textOnDoubleClick !== false) placeText(snapPoint(world, e))")
	})
})

describe('the box being typed takes the paper it is drawn on', () => {
	test('its classes are the paper’s under it, as the element is drawn (`paperOf`)', () => {
		expect(source).toContain("class={['oxidian-drawing-textbox', paperClass(paperOf(el, session.host)),")
		expect(source).toContain('{@const paper = part ? themeOf(part.paper) : paperOf(el, session.host)}')
	})

	test('none beside the paper or without it (a drawing): the app’s colours', () => {
		expect(paperClass(null)).toBeNull()
		expect(paperClass('light')).toBe('oxidian-on-paper theme-light')
	})

	test('the caret and the selection follow the paper too (`styles.css`)', async () => {
		const css = (await Bun.file(join(import.meta.dir, '../../../styles.css')).text()).replace(/\r\n/g, '\n')
		const onPaper = css.slice(at(css, ':where(.oxidian-on-paper) {'))
		const rule = onPaper.slice(0, onPaper.indexOf('}'))
		expect(rule).toContain('--caret-color: var(--text-normal);')
		expect(rule).toContain('--text-selection: color-mix(in oklch, var(--interactive-accent) 20%, transparent);')
		expect(rule).toContain('--text-faint: var(--color-base-50);')
	})
})
