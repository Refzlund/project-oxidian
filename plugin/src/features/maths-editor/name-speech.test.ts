import { describe, expect, test } from 'bun:test'
import { settle, useTestDom, window } from './test-dom'

/*
	What a screen reader hears of a name's box (`name-speech.ts`): MathLive's own announcements, read from
	where it writes them (the live region and the keyboard sink's label), as a screen reader reads them.
*/

useTestDom()
const { spokenLatex, spokenNames } = await import('./name-speech')
const { body, keyInField, runtime, sinkOf } = await import('./test-editor')
type Field = import('./test-editor').Field

describe('MathLive’s speech made readable', () => {
	test('each box is spoken as its name, in order; one past the names given as "variable"', () => {
		expect(spokenNames('oxidianName plus oxidianName', ['rate', 'budget'])).toBe('rate plus budget ')
		expect(spokenNames('2oxidianName over 3', [])).toBe('2 variable over 3')
	})

	test('MathLive’s speech markup is taken out; the rest is as it was', () => {
		expect(spokenNames('<mark name="a1"/>2<mark name="b2"/>oxidianName <break time="150ms"/> plus 1', ['budget'])).toBe('2 budget plus 1')
		expect(spokenNames('deleted: oxidianNames xoxidianName', [])).toBe('deleted: oxidianNames xoxidianName')
	})
})

describe('a formula drawn where no field is open', () => {
	test('is heard as MathLive speaks a field’s formula, without its speech markup', () => {
		expect(spokenLatex(runtime, '\\frac12')).toBe('half')
		expect(spokenLatex(runtime, '\\sqrt{16}+2^3')).toBe('the square root of 16. End square root plus 2 cubed')
		expect(spokenLatex(runtime, '')).toBe('')
		// MathLive's own speech of a pause carries markup a screen reader would read out.
		expect(spokenLatex(runtime, 'a\\quad b')).not.toMatch(/[<>]/)
	})
})

/** A field made as the editor makes them, holding `latex`, focused with the caret at `caret` (its end by default). */
async function field(latex: string, caret?: number): Promise<Field> {
	const made = runtime.createField(window.document as unknown as Document, { display: false, phone: false })
	made.value = latex
	body().appendChild(made)
	await settle()
	made.position = caret ?? made.lastOffset
	made.focus()
	await settle()
	return made
}

/** What the field's live region says now, as a screen reader reads it (MathLive's own trailing spaces trimmed). */
const live = (field: Field) => (field.shadowRoot?.querySelector('[role=status]')?.textContent ?? '').replace(/\s+$/, '')

describe('a field’s announcements', () => {
	const latex = '2\\oxidianName{budget}+\\frac{\\oxidianName{rate}}{3}'

	test('its label speaks the whole formula, each box as its name, wherever the caret is', async () => {
		const made = await field(latex, 0)
		expect(sinkOf(made).getAttribute('aria-label')).toBe('math input field: 2 budget plus rate over 3')
		made.remove()
	})

	test('stepping over a box speaks its name; deleting it says which', async () => {
		const made = await field(latex)
		made.position = 1
		await keyInField(made, 'ArrowRight')
		expect(live(made)).toBe('budget')
		await keyInField(made, 'Backspace')
		expect(live(made)).toBe('deleted: budget')
		made.remove()
	})

	test('a box further in speaks its own name, not an earlier box’s', async () => {
		const made = await field(latex)
		// After `+`: into the numerator, then over its box.
		made.position = 10
		await keyInField(made, 'ArrowRight')
		await keyInField(made, 'ArrowRight')
		expect(live(made)).toBe('rate ; end of numerator')
		await keyInField(made, 'Backspace')
		expect(live(made)).toBe('deleted: rate')
		made.remove()
	})
})
