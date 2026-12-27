import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { compileSvelte, type CompiledSvelte } from '../../testing/rune-modules'
import { useTestDom, window } from '../maths-editor/test-dom'

/*
	What someone else types as it is drawn, over its cell (`PeerPlaces.svelte`) and in the formula bar
	(`FormulaBar.svelte`): the real components, compiled for bun and mounted on happy-dom.
*/

useTestDom()
const { spreadsheetWith } = await import('./engine/workbook-fixture')
const { typedEnd } = await import('./typing-previews')
const { showTypedEnd } = await import('./typed-end-in-view')
type Session = import('./session.svelte').SheetSession

const doc = window.document as unknown as Document
let svelte: CompiledSvelte
let SheetSession: new (host: unknown) => Session
beforeAll(async () => {
	// Svelte's client runtime reads these of the page as it loads, beyond what the maths editor's tests need.
	Object.assign(globalThis, { Text: window.Text, Comment: window.Comment, HTMLTemplateElement: window.HTMLTemplateElement, HTMLMediaElement: window.HTMLMediaElement })
	svelte = await compileSvelte(import.meta.dir, { components: ['PeerPlaces', 'FormulaBar', 'Assist', 'FormulaInput'], runes: ['session', 'markdown-cells', 'formula-bar'] })
	SheetSession = (await svelte.load<{ SheetSession: typeof SheetSession }>('session')).SheetSession
})
afterAll(() => svelte.remove())

/** A text that would load a picture and make an element, were it read as anything but text. */
const hostile = '<img src=x onerror=1> **bold** =1+1'

describe('a text being typed, drawn', () => {
	test('over its cell: as plain text, in the typist’s colour; “typing…” for one too long (mutant: drawn as HTML)', () => {
		const top = doc.createElement('div')
		const rect = { x: 46, y: 96, width: 100, height: 24 }
		const unmount = svelte.mount('PeerPlaces', top, { marks: [], typing: [{ key: 'a', color: '#3949ab', rect, text: hostile, long: false }, { key: 'b', color: '#00897b', rect, text: '', long: true }] })
		const drawn = [...top.querySelectorAll<HTMLElement>('.oxidian-sheet-peer-typing')]
		expect(drawn.map((one) => [one.textContent, one.querySelectorAll('*:not(span)').length, one.style.left, one.style.top, one.style.width, one.style.height, one.style.getPropertyValue('--oxidian-sheet-peer-color')])).toEqual([
			[hostile, 0, '46px', '96px', '100px', '24px', '#3949ab'],
			['typing…', 0, '46px', '96px', '100px', '24px', '#00897b']
		])
		unmount()
	})

	test('of a text of several lines, the last, where they are typing', () => {
		expect([typedEnd({ text: 'one\ntwo', long: false }), typedEnd({ text: 'one', long: false }), typedEnd({ text: 'one\n', long: false }), typedEnd({ text: '', long: true })]).toEqual(['two', 'one', '', 'typing…'])
	})

	test('a text wider than its cell or the bar is scrolled to its end, in the theme’s own text colour (mutants: cut at the end; their colour)', async () => {
		// (Read as source: happy-dom lays nothing out.)
		for (const [file, name] of [['PeerPlaces', 'peer-typing'], ['FormulaBar', 'formula-peer']] as const) {
			const [markup, style] = (await Bun.file(`${import.meta.dir}/${file}.svelte`).text()).split('<style>')
			expect(markup).toContain('{@attach typedEndInView(typedEnd(')
			const rule = (selector: string) => style.slice(style.indexOf(`.oxidian-sheet-${name}${selector} {`)).split('}')[0]
			expect(rule('')).toContain('overflow: hidden;')
			expect(rule('')).toContain('white-space: pre;')
			// (Mutant: the page's own direction, where the text overflows to the left and no scrolling shows its end.)
			expect(rule('')).toContain('direction: ltr;')
			expect(rule('')).toContain('color: var(--text-normal);')
			expect(rule(' > span')).toContain('display: inline-block;')
		}
	})

	/**
	 * How far a box 100 px wide is scrolled for `text`, whose last letter is drawn from `left` to `right`, in the box's own
	 * px from its left edge (as Chromium says for these texts); `drawn` times as large.
	 */
	const scrolled = (text: string, left: number, right: number, drawn = 1) => {
		const at = (from: number, to: number) => ({ left: 300 + from * drawn, right: 300 + to * drawn, width: (to - from) * drawn })
		const asked: [number, number][] = []
		const range = { setStart: (_: unknown, i: number) => void asked.push([i, 0]), setEnd: (_: unknown, i: number) => void (asked[0][1] = i), getBoundingClientRect: () => at(left, right) }
		const box = { scrollLeft: 7, offsetWidth: 100, ownerDocument: { createRange: () => range }, getBoundingClientRect: () => at(0, 100), querySelector: () => ({ firstChild: { nodeValue: text } }) }
		showTypedEnd(box as unknown as HTMLElement)
		return { by: Math.round(box.scrollLeft), last: text.slice(...asked[0]) }
	}

	test('its end is where its last letter is drawn, whichever way the text runs', () => {
		expect(scrolled('fits', 20, 28)).toEqual({ by: 0, last: 's' })
		expect(scrolled('a long English text', 237, 245)).toEqual({ by: 149, last: 't' })
		expect(scrolled('a long English text', 237, 245, 1.5)).toEqual({ by: 149, last: 't' })
		// (Written to the left: the end is at the left edge, though the text is wider than the box.)
		expect(scrolled('שלום עולם זה טקסט ארוך', 4, 12)).toEqual({ by: 0, last: 'ך' })
		// (After English, the end is where that ended: what was typed before it is at its right.)
		expect(scrolled('some English words, שלום עולם', 177, 185)).toEqual({ by: 173, last: 'ם' })
		expect(scrolled('some English words, שלום עולם!', 177, 185)).toEqual({ by: 173, last: '!' })
		expect(scrolled('a long text and 😀', 140, 158)).toEqual({ by: 62, last: '😀' })
		// (Spaces typed after it: at the end of it too, but where it is written to the left.)
		expect(scrolled('a long English text ', 237, 245)).toEqual({ by: 149, last: ' ' })
		expect(scrolled('שלום עולם  ', 4, 12)).toEqual({ by: 0, last: 'ם' })
		expect(scrolled('  ', 2, 5)).toEqual({ by: 0, last: ' ' })
	})

	test('in the formula bar: over the bar, which itself keeps the cell’s own text', () => {
		const session = new SheetSession({ openLink() {}, notify() {} })
		session.load(spreadsheetWith({ A1: 'own' }), true)
		const drawnWith = (barTyping: unknown) => {
			const top = doc.createElement('div')
			const unmount = svelte.mount('FormulaBar', top, { input: { session, view: { session, barTyping }, assist: {}, useEditor: () => () => {} } })
			const over = top.querySelector('.oxidian-sheet-formula-peer')
			const result = [over?.textContent ?? null, over?.querySelectorAll('*:not(span)').length ?? 0, top.textContent!.includes('own')]
			unmount()
			return result
		}
		expect(drawnWith(null)).toEqual([null, 0, true])
		expect(drawnWith({ key: 'a', color: '#3949ab', text: hostile, long: false })).toEqual([hostile, 0, true])
		expect(drawnWith({ key: 'a', color: '#3949ab', text: '', long: true })).toEqual(['typing…', 0, true])
	})
})

test('the sheet hands its texts to the grid, and says which pane is in use on a press or the focus', async () => {
	// (Read as source: the whole sheet can't be mounted here, as `grid-input.ts` takes rune modules bun can't run.)
	const sheet = await Bun.file(`${import.meta.dir}/Sheet.svelte`).text()
	expect(sheet).toContain('typing: () => presence.typing')
	for (const event of ['focusin', 'pointerdown']) expect(sheet).toContain(`addEventListener('${event}', inUse)`)
	expect(sheet).toContain('const inUse = () => presence.focus()')
	expect(await Bun.file(`${import.meta.dir}/Pane.svelte`).text()).toContain('<PeerPlaces marks={view.peerMarks} typing={view.typingMarks} />')
})
