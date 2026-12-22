import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { Window } from 'happy-dom'
import { numberField, readNumber, stepped, type NumberFieldSpec } from './number-field'
import { drawPicture, section } from './visual-picker'

/* The number typed under a picker's choices: what it reads, and when it sets it. */

const range = { min: 1, max: 400, step: 1 }

describe('a number typed', () => {
	test('a point or a comma, with a unit or without; anything else is no number', () => {
		expect(['10.5', '+10.5', ' 10,5 ', '10.5pt', '10,5 px', '.5', '12.'].map((text) => readNumber(text, { ...range, min: 0.25 }))).toEqual([10.5, 10.5, 10.5, 10.5, 10.5, 0.5, 12])
		expect(['', 'big', '1.2.3', '12 14', '1e3', '-'].map((text) => readNumber(text, range))).toEqual([null, null, null, null, null, null])
	})

	test('held to the range, and to two decimals', () => {
		expect(['0.5', '9999', '10.6666', '0.125'].map((text) => readNumber(text, range))).toEqual([1, 400, 10.67, 1])
	})

	test('no size at all, or one that may be thousands, is refused rather than guessed', () => {
		expect(['0', '-5', '-0.5', '1,000', '+1,000', '1.000', '12,500', '10.666'].map((text) => readNumber(text, range))).toEqual([null, null, null, null, null, null, null, null])
	})

	test('a step goes to the next whole step, and stays in the range', () => {
		expect([stepped(10, 1, range), stepped(10.3, 1, range), stepped(10.3, -1, range), stepped(1, -1, range), stepped(400, 1, range)]).toEqual([11, 11, 10, 1, 400])
		const fine = { min: 0.25, max: 100, step: 0.25 }
		expect([stepped(0.5, 1, fine), stepped(0.75, -1, fine), stepped(0.25, -1, fine), stepped(0.3, 1, fine)]).toEqual([0.75, 0.5, 0.25, 0.5])
	})
})

describe('the field', () => {
	let window: Window
	const realDocument = globalThis.document
	beforeEach(() => {
		window = new Window()
		globalThis.document = window.document as unknown as Document
	})
	afterEach(() => {
		globalThis.document = realDocument
	})

	/** A field in the page over `state.now`, and what it did. */
	function field(now: number | undefined, spec: Partial<NumberFieldSpec> = {}) {
		const state = { now, set: [] as number[], again: [] as boolean[], closed: 0 }
		const made = numberField(
			document,
			{
				...range,
				label: 'Size',
				value: () => state.now,
				isOn: () => state.now !== 20,
				set: (value, again) => {
					state.set.push(value)
					state.again.push(again)
					state.now = value
				},
				...spec
			},
			() => void state.closed++
		)
		document.body.append(made.el)
		const type = (text: string) => {
			made.input.focus()
			made.input.value = text
			made.input.dispatchEvent(new window.Event('input') as unknown as Event)
		}
		const press = (key: string) => made.input.dispatchEvent(new window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }) as unknown as Event)
		return { ...made, state, type, press }
	}

	test('it shows the number now, drawn as chosen when no choice has it; "Mixed" when there are several', () => {
		expect([field(20).input.value, field(20).el.classList.contains('is-on')]).toEqual(['20', false])
		expect([field(10.5).input.value, field(10.5).el.classList.contains('is-on')]).toEqual(['10.5', true])
		expect([field(undefined).input.value, field(undefined).input.placeholder]).toEqual(['', 'Mixed'])
	})

	test('Enter sets it and closes; leaving sets it; Escape puts the old one back', () => {
		const entered = field(20)
		entered.type('12,5')
		expect(entered.state.set).toEqual([])
		entered.press('Enter')
		expect([entered.state.set, entered.state.closed]).toEqual([[12.5], 1])

		const left = field(20)
		left.type('9')
		left.input.blur()
		expect([left.state.set, left.state.closed]).toEqual([[9], 0])

		const escaped = field(20)
		escaped.type('9')
		escaped.press('Escape')
		escaped.input.blur()
		escaped.commit()
		expect([escaped.state.set, escaped.state.closed, escaped.input.value]).toEqual([[], 1, '20'])
	})

	test('all a visit sets is one change: every number after the first says so, and the next visit starts anew', () => {
		const { state, type, press, input } = field(10)
		input.focus()
		press('ArrowUp')
		press('ArrowUp')
		type('30')
		input.blur()
		type('40')
		input.blur()
		expect([state.set, state.again]).toEqual([[11, 12, 30, 40], [false, true, true, false]])
	})

	test('an arrow steps from the number now, not from the one shown before someone else changed it', () => {
		const { state, type, press } = field(20)
		state.now = 30
		press('ArrowUp')
		expect(state.set).toEqual([31])
		type('40')
		press('ArrowUp')
		expect(state.set).toEqual([31, 41])
	})

	test('nothing typed, or no number, or the same number, sets nothing', () => {
		const { state, type, press, input } = field(20)
		press('Enter')
		type('big')
		press('Enter')
		expect(input.value).toBe('20')
		type('20.0')
		press('Enter')
		expect(state.set).toEqual([])
	})

	// What's selected changes on a press, before the field's own blur: the number would go to the wrong thing.
	test('a press anywhere else sets it as the press goes down, before the canvas hears of it', () => {
		const { state, type } = field(20)
		const heard: number[][] = []
		const canvas = document.createElement('div')
		document.body.append(canvas)
		canvas.addEventListener('pointerdown', () => heard.push([...state.set]))
		type('9')
		canvas.dispatchEvent(new window.PointerEvent('pointerdown', { bubbles: true }) as unknown as Event)
		expect(heard).toEqual([[9]])
	})

	test('its keys stay in it, and the arrows step at once', () => {
		const { state, press, el } = field(10.5)
		let out = 0
		el.parentElement!.addEventListener('keydown', () => out++)
		press('ArrowUp')
		press('ArrowDown')
		press('ArrowDown')
		press('Delete')
		expect([state.set, out]).toEqual([[11, 10, 9], 0])
	})

	test("under a picker's picture: the down arrow on the last row goes to it, and it follows a choice picked", () => {
		const host = document.createElement('div')
		document.body.append(host)
		const made = field(10.5)
		const picture = drawPicture(host, 'Size', () => [section({ columns: 1, cell: { w: 10, h: 10 }, options: [{ value: 20, label: '20', draw: () => {} }], isOn: (v) => made.state.now === v, pick: (v) => (made.state.now = v) })], 1, made)
		picture.focusCurrent()
		const key = (name: string) => picture.onKey({ key: name } as KeyboardEvent)
		key('Enter')
		expect([made.input.value, made.el.classList.contains('is-on'), host.contains(made.el)]).toEqual(['20', false, true])
		key('ArrowDown')
		expect(document.activeElement).toBe(made.input)
	})
})
