import { afterAll, beforeAll, describe, expect, spyOn, test } from 'bun:test'
import { combiningOperators, symbolWords, type FractionSize, type TypedTimesSign } from '../math/notation-symbols'
import { settle, useTestDom, window } from './test-dom'

/*
	Typing conversions in a real MathLive field ("Typing maths" in Tasks/Maths editor in notes.md), and in
	a note's field through the editor (Backspace right after a conversion).
*/

useTestDom()
const { configureTyping, conversionChoices, conversionsListed, fractionConversion, inlineShortcuts, keepFractionsLineSize, switchConversion, timesConversion, wordPause } = await import(
	'./conversions'
)
const { calculateLatex } = await import('../variables/latex/calculate')
const { refocusField } = await import('./field-widget')
const { escapeLeavesField } = await import('./escape-leaves-field')
const { insertIntoField } = await import('./insert-maths')
const { paletteGroups } = await import('./palette/palette-items')
const { body, editor, fieldsOf, keyInField, keyInNote, pressInField, runtime, shown, sinkOf, typeInField } = await import('./test-editor')
type Field = import('./test-editor').Field
type Resolver = import('../variables/expression').Resolver

/**
 * A field on its own, made as the editor makes its fields (names' boxes and all), with typing set up as the
 * settings say (`off`: the conversions turned off; `times`: what `*` becomes; `fraction`: the size `/` makes).
 */
async function fieldWith(off: string[] = [], names: string[] = [], times?: TypedTimesSign, fraction?: FractionSize): Promise<Field> {
	const field = runtime.createField(window.document as unknown as Document, { display: true, phone: false })
	configureTyping(field, new Set(off), () => new Set(names), times, fraction)
	body().appendChild(field)
	await settle()
	field.focus()
	return field
}

/**
 * A press that puts the caret at `at`, as a click or a tap does: the pointer goes down first, then MathLive
 * places the caret.
 */
function pressAt(field: Field, at: number) {
	field.dispatchEvent(new window.PointerEvent('pointerdown', { bubbles: true, composed: true }) as unknown as Event)
	field.position = at
}

/** What typing `text` into a new field gives (its LaTeX), the variables named `names` assigned above it. */
async function typed(text: string, off: string[] = [], names: string[] = [], times?: TypedTimesSign, fraction?: FractionSize): Promise<string> {
	const field = await fieldWith(off, names, times, fraction)
	await typeInField(field, text)
	const latex = field.getValue('latex')
	field.remove()
	return latex
}

describe('the conversions table', () => {
	test('MathLive gets the combining operators but `!=` and `<-`, and its escapes, and no words: those convert only as whole words', () => {
		const shortcuts = inlineShortcuts(new Set())
		for (const { typed, latex } of combiningOperators) {
			if (typed === '!=' || typed === '<-') continue
			expect([typed, shortcuts[typed]]).toEqual([typed, latex])
		}
		// `!=` and `<-` are the keys' to decide (a space before `!` or after `<-` leaves no trace in the field),
		// and so is `*`, which stays in a power.
		expect(shortcuts['!=']).toBeUndefined()
		expect(shortcuts['<-']).toBeUndefined()
		expect(shortcuts['*']).toBeUndefined()
		expect(Object.keys(shortcuts).filter((key) => /[a-z]/i.test(key))).toEqual([])
		expect(shortcuts['%']).toBe('\\%')
	})

	test('`in` never converts (the unit keyword); every id is unique; a conversion turned off is left out', () => {
		const ids = [...combiningOperators, ...symbolWords].map((symbol) => symbol.typed)
		expect(ids).not.toContain('in')
		expect(new Set(ids).size).toBe(ids.length)
		expect(Object.keys(inlineShortcuts(new Set(['>=', '...'])))).not.toContain('>=')
	})
})

describe('the settings', () => {
	test('list every conversion once: fractions, the times sign, then each operator and word of the shared table', () => {
		const ids = conversionChoices.map((choice) => choice.id)
		expect(ids).toEqual([fractionConversion, timesConversion, ...[...combiningOperators, ...symbolWords].map((symbol) => symbol.typed)])
		expect(new Set(ids).size).toBe(ids.length)
		for (const typed of ['<>', '-+', '<-']) expect(ids).toContain(typed)
	})

	test('`*` is listed as becoming the times sign chosen: · by default, × when chosen', () => {
		const becomes = (times: TypedTimesSign) => conversionsListed(times).find((choice) => choice.id === timesConversion)?.becomes
		expect(becomes('dot')).toBe('·')
		expect(becomes('cross')).toBe('×')
		expect(conversionChoices.find((choice) => choice.id === timesConversion)?.becomes).toBe('·')
		// Only `*` changes.
		expect(conversionsListed('cross').filter((choice) => choice.id !== timesConversion)).toEqual(conversionChoices.filter((choice) => choice.id !== timesConversion))
	})

	test('switching one off adds it once; on takes it out; the list given isn’t changed', () => {
		const off = ['pi']
		expect(switchConversion(off, '>=', false)).toEqual(['pi', '>='])
		expect(switchConversion(['pi', '>='], '>=', false)).toEqual(['pi', '>='])
		expect(switchConversion(off, 'pi', true)).toEqual([])
		expect(off).toEqual(['pi'])
	})
})

describe('typing in a field', () => {
	test('combining operators become one symbol; the longest wins', async () => {
		expect(await typed('a>=b')).toBe('a\\ge b')
		expect(await typed('a<=b')).toBe('a\\le b')
		expect(await typed('a<=>b')).toBe('a\\Leftrightarrow b')
		expect(await typed('x~=y')).toBe('x\\approx y')
		expect(await typed('a->b')).toBe('a\\to b')
		expect(await typed('a=>b')).toBe('a\\Rightarrow b')
		expect(await typed('a+-b')).toBe('a\\pm b')
		expect(await typed('1,2...')).toBe('1,2\\ldots')
		expect(await typed('a<>b')).toBe('a\\ne b')
		expect(await typed('a-+b')).toBe('a\\mp b')
	})

	test('`<>` doesn’t take `<=>` or `<=` away, and forms after a power as `<` leaves it', async () => {
		expect(await typed('a<=>b')).toBe('a\\Leftrightarrow b')
		expect(await typed('a<=b')).toBe('a\\le b')
		expect(await typed('x^2<>3')).toBe('x^2\\ne3')
		expect(await typed('a<>b', ['<>'])).toBe('a<>b')
		expect(await typed('a<=>b', ['<>'])).toBe('a\\Leftrightarrow b')
	})

	test('`*` becomes the times sign the settings choose: · by default, × when chosen', async () => {
		expect(await typed('2*3')).toBe('2\\cdot3')
		expect(await typed('2*3', [], [], 'dot')).toBe('2\\cdot3')
		expect(await typed('2*3', [], [], 'cross')).toBe('2\\times3')
		expect(await typed('(a+b)*c')).toBe('\\left(a+b\\right)\\cdot c')
		// A word before it converts first.
		expect(await typed('2pi*r')).toBe('2\\pi\\cdot r')
		expect(await typed('2*3', [timesConversion])).toBe('2*3')
		expect(await typed('2*3', [timesConversion], [], 'cross')).toBe('2*3')
	})

	test('`*` typed straight on in a power or a subscript leaves it, as the note reads `x^2*3` as (x²)·3', async () => {
		expect(await typed('x^2*3')).toBe('x^2\\cdot3')
		expect(await typed('x_1*y')).toBe('x_1\\cdot y')
		expect(await typed('x^a*b')).toBe('x^{a}\\cdot b')
		expect(await typed('e^x^2*3')).toBe('e^{x^2}\\cdot3')
		// Turned off, it still leaves: the power means the same, only the sign is `*`.
		expect(await typed('x^2*3', [timesConversion])).toBe('x^2*3')
	})

	test('`*` stays as typed where a power keeps the key: its start, a caret put there, a bracket, a bound', async () => {
		// The conjugate, the adjoint: nothing typed into the power yet.
		expect(await typed('z^*')).toBe('z^{*}')
		expect(await typed('A^*')).toBe('A^{*}')
		expect(await typed('A_*')).toBe('A_{*}')
		// In a bracket in the power: `)` closes it, then the power ends.
		expect(await typed('x^(a*b)')).toBe('x^{\\left(a*b\\right)}')
		// The caret put into the power by an arrow key, or a press.
		const arrows = await fieldWith()
		await typeInField(arrows, 'e^x')
		await keyInField(arrows, 'ArrowLeft')
		await keyInField(arrows, 'ArrowRight')
		await typeInField(arrows, '*2')
		expect(arrows.getValue('latex')).toBe('e^{x*2}')
		arrows.remove()
		const pressed = await fieldWith()
		await typeInField(pressed, 'e^x=1')
		// Right after the `x`, in the power.
		pressAt(pressed, 3)
		await typeInField(pressed, '*2')
		expect(pressed.getValue('latex')).toBe('e^{x*2}=1')
		pressed.remove()
		// The bounds of ∑, ∏, ∫ and lim aren't a power of what is before them.
		expect(await typed('sum k*2')).toBe('\\sum_{k*2}^{\\placeholder{}}\\placeholder{}')
		expect(await typed('prod k*2')).toBe('\\prod_{k*2}^{\\placeholder{}}\\placeholder{}')
		expect(await typed('int 0*1')).toMatch(/^\\int_\{0\*1\}/)
		expect(await typed('lim x*2')).toMatch(/^\\lim_\{x\*2\\to/)
		const sum = await fieldWith()
		insertIntoField(sum, paletteGroups.flatMap((group) => group.items).find((item) => item.name === 'Sum')!.latex)
		await typeInField(sum, 'k=1*2')
		expect(sum.getValue('latex')).toMatch(/^\\sum_\{k=1\*2\}/)
		sum.remove()
		// After the power (`=` left it), `*` is the times sign again.
		expect(await typed('z^*=w*v')).toBe('z^{*}=w\\cdot v')
		// Left with →, as the docs tell.
		const field = await fieldWith()
		await typeInField(field, 'x^2')
		await keyInField(field, 'ArrowRight')
		await typeInField(field, '*3')
		expect(field.getValue('latex')).toBe('x^2\\cdot3')
		field.remove()
	})

	test('`<-` is the arrow once a space follows it; typed straight on it stays, as `x<-1` is x < −1', async () => {
		expect(await typed('a <- b')).toBe('a\\leftarrow b')
		expect(await typed('a<- b')).toBe('a\\leftarrow b')
		// What follows straight on makes it a comparison with a negative: a number, a letter, a bracket.
		expect(await typed('x<-1')).toBe('x<-1')
		expect(await typed('x <-1')).toBe('x<-1')
		expect(await typed('x<-y')).toBe('x<-y')
		expect(await typed('x<-(a+b)')).toBe('x<-\\left(a+b\\right)')
		// A space between `<` and `-`: a comparison.
		expect(await typed('x < -1')).toBe('x<-1')
		expect(await typed('x < - 1')).toBe('x<-1')
		// `<-` and then nothing: stays.
		expect(await typed('a<-')).toBe('a<-')
		expect(await typed('a <- b', ['<-'])).toBe('a<-b')
	})

	test('`!=` stays a factorial and `=` when the key typed just before `!` is a digit, a letter or `)`', async () => {
		expect(await typed('5!=3')).toBe('5!=3')
		expect(await typed('n!=k')).toBe('n!=k')
		expect(await typed('(n)!=k')).toBe('\\left(n\\right)!=k')
		expect(await typed('!=')).toBe('\\ne')
		expect(await typed('a+!=')).toBe('a+\\ne')
		// A space leaves no trace in the field, but it was typed.
		expect(await typed('x != 0')).toBe('x\\ne0')
		expect(await typed('x != 0', ['!='])).toBe('x!=0')
	})

	test('`/` takes what is before it as the numerator, a bracketed group whole; `^` keeps the caret up', async () => {
		expect(await typed('a/b')).toBe('\\dfrac{a}{b}')
		// A whole number, a space, then a fraction is a mixed number: the space ends the numerator, which MathLive
		// can't tell, as a space in maths leaves no trace.
		expect(await typed('1 1/2')).toBe('1\\dfrac12')
		expect(await typed('2 13/4')).toBe('2\\dfrac{13}{4}')
		expect(await typed('11/2')).toBe('\\dfrac{11}{2}')
		expect(await typed('1 1/2', [fractionConversion])).toBe('11/2')
		expect(await typed('x+(a+b)/c')).toBe('x+\\dfrac{\\left(a+b\\right)}{c}')
		expect(await typed('x^2+1')).toBe('x^{2+1}')
		expect(await typed('(a+b)^2')).toBe('\\left(a+b\\right)^2')
		expect(await typed('x_1')).toBe('x_1')
	})

	test('`/` makes a full-size fraction, `\\dfrac`, or `\\frac` as the setting chooses; the caret goes on in its denominator', async () => {
		const sizes = [
			['dfrac', '\\dfrac'],
			['frac', '\\frac']
		] as const
		for (const [size, command] of sizes) {
			const made = async (text: string) => [size, text, await typed(text, [], [], undefined, size)]
			expect(await made('1/2')).toEqual([size, '1/2', `${command}12`])
			// What is typed after it goes on in the denominator.
			expect(await made('1/2+x')).toEqual([size, '1/2+x', `${command}{1}{2+x}`])
			expect(await made('(a+b)/c')).toEqual([size, '(a+b)/c', `${command}{\\left(a+b\\right)}{c}`])
			expect(await made('1 1/2')).toEqual([size, '1 1/2', `1${command}12`])
			// Off, `/` is a slash whatever the size.
			expect([size, await typed('a/b', [fractionConversion], [], undefined, size)]).toEqual([size, 'a/b'])
		}
	})

	test('a fraction typed in a power, a subscript or a bound is always `\\frac`, the full size standing as tall as the line', async () => {
		for (const size of ['dfrac', 'frac'] as const) {
			const made = async (text: string) => [size, text, await typed(text, [], [], undefined, size)]
			expect(await made('x^2/3')).toEqual([size, 'x^2/3', 'x^{\\frac23}'])
			expect(await made('x_1/2')).toEqual([size, 'x_1/2', 'x_{\\frac12}'])
			// At any depth; and with nothing before it the caret is in the numerator, as MathLive's own `/` has it.
			expect(await made('x^(1/2')).toEqual([size, 'x^(1/2', 'x^{\\left(\\frac12\\right)}'])
			expect(await made('e^/2')).toEqual([size, 'e^/2', 'e^{\\frac{2}{\\placeholder{}}}'])
			// Left by typing on, the next fraction is the line's again.
			expect(await made('x^2=1/2')).toEqual([size, 'x^2=1/2', `x^2=\\${size}12`])
			// A root's index is set small too; its radicand isn't.
			for (const [box, latex] of [
				[0, '\\sqrt[\\frac12]{\\placeholder{}}'],
				[1, `\\sqrt[\\placeholder{}]{\\${size}12}`]
			] as const) {
				const field = await fieldWith([], [], undefined, size)
				field.value = '\\sqrt[\\placeholder{}]{\\placeholder{}}'
				const boxes = [...Array(field.lastOffset + 1).keys()].filter((at) => at > 0 && field.getValue(at - 1, at, 'latex') === '\\placeholder{}')
				pressAt(field, boxes[box])
				await typeInField(field, '1/2')
				expect([size, box, field.getValue('latex')]).toEqual([size, box, latex])
				field.remove()
			}
		}
	})

	test('a field a line high (a spreadsheet cell’s) makes every fraction `\\frac`, typed or mixed, whatever the setting', async () => {
		for (const size of ['dfrac', 'frac'] as const) {
			for (const [text, latex] of [
				['1/2', '\\frac12'],
				['1 1/2', '1\\frac12'],
				['x^2/3', 'x^{\\frac23}']
			]) {
				const field = runtime.createField(window.document as unknown as Document, { display: false, phone: false })
				configureTyping(field, new Set(), () => new Set(), 'dot', size)
				keepFractionsLineSize(field)
				body().appendChild(field)
				await settle()
				field.focus()
				await typeInField(field, text)
				expect([size, text, field.getValue('latex')]).toEqual([size, text, latex])
				field.remove()
			}
		}
	})

	test('the number pad’s `/` makes the fraction of the size chosen too', async () => {
		for (const size of ['dfrac', 'frac'] as const) {
			const field = await fieldWith([], [], undefined, size)
			await typeInField(field, '1')
			const down = new window.KeyboardEvent('keydown', { key: '/', code: 'NumpadDivide', bubbles: true, composed: true, cancelable: true })
			sinkOf(field).dispatchEvent(down as unknown as Event)
			await typeInField(field, '2')
			expect([size, field.getValue('latex')]).toEqual([size, `\\${size}12`])
			field.remove()
		}
	})

	test('`=`, `<`, `>`, `,` and `)` typed straight on in a power or a subscript leave it first; other keys stay in it', async () => {
		expect(await typed('x^2=4')).toBe('x^2=4')
		expect(await typed('x_1=3')).toBe('x_1=3')
		expect(await typed('a^2<b')).toBe('a^2<b')
		expect(await typed('a^2>b')).toBe('a^2>b')
		// MathLive's combining operators still form after the power: `>=` is ≥.
		expect(await typed('a^2>=b')).toBe('a^2\\ge b')
		expect(await typed('f(x^2,y)')).toBe('f\\left(x^2,y\\right)')
		// `)` closes the bracket the power is in; a bracket opened in the power closes there.
		expect(await typed('solve(x^2=4,x)')).toBe('\\operatorname{SOLVE}\\left(x^2=4,x\\right)')
		expect(await typed('x^(a+b)=2')).toBe('x^{\\left(a+b\\right)}=2')
		// Every power the caret is in, nested ones too; `+` goes on in the power, as before.
		expect(await typed('e^x^2=1')).toBe('e^{x^2}=1')
		expect(await typed('x^n+1=0')).toBe('x^{n+1}=0')
	})

	test('the bounds of ∑, ∏ and ∫ aren’t a power: `=` and `,` stay in them', async () => {
		expect(await typed('sum k=1')).toBe('\\sum_{k=1}^{\\placeholder{}}\\placeholder{}')
		expect(await typed('prod k=1')).toBe('\\prod_{k=1}^{\\placeholder{}}\\placeholder{}')
		// The palette's template, its lower bound typed into.
		const field = await fieldWith()
		insertIntoField(field, paletteGroups.flatMap((group) => group.items).find((item) => item.name === 'Sum')!.latex)
		await typeInField(field, 'k=1')
		expect(field.getValue('latex')).toMatch(/^\\sum_\{k=1\}/)
		field.remove()
	})

	test('a power keeps them when nothing was typed into it yet, or the caret was put there (an arrow key, a press)', async () => {
		expect(await typed('x^=1')).toBe('x^{=1}')
		const arrows = await fieldWith()
		await typeInField(arrows, 'x^2')
		await keyInField(arrows, 'ArrowLeft')
		await keyInField(arrows, 'ArrowRight')
		await typeInField(arrows, '=1')
		expect(arrows.getValue('latex')).toBe('x^{2=1}')
		arrows.remove()
		const pressed = await fieldWith()
		await typeInField(pressed, 'x^2=1')
		// Right after the `2`, in the power.
		pressAt(pressed, 3)
		await typeInField(pressed, ',3')
		expect(pressed.getValue('latex')).toBe('x^{2,3}=1')
		pressed.remove()
	})

	test('a word becomes its symbol or template at a word boundary, only as a whole word', async () => {
		expect(await typed('pi ')).toBe('\\pi')
		expect(await typed('2pi+1')).toBe('2\\pi+1')
		expect(await typed('alpha(x)')).toBe('\\alpha\\left(x\\right)')
		expect(await typed('x elem A')).toBe('x\\in A')
		expect(await typed('inf ')).toBe('\\infty')
		// Part of a longer word: never.
		expect(await typed('pin+')).toBe('pin+')
		expect(await typed('alphabet+')).toBe('alphabet+')
		// Not words that convert: `in` is the unit keyword.
		for (const kept of ['sin', 'min', 'root', 'in', 'oo']) expect(await typed(`${kept}+`)).toBe(`${kept}+`)
	})

	test('a template’s word leaves the caret in its first box: the space that converted it stays there', async () => {
		expect(await typed('sqrt 2')).toBe('\\sqrt2')
		expect(await typed('int 0')).toBe('\\int_0^{\\placeholder{}}\\placeholder{}\\,\\mathrm{d}\\placeholder{}')
		expect(await typed('sum k')).toBe('\\sum_{k}^{\\placeholder{}}\\placeholder{}')
	})

	test('a whole word converts after a short pause, and a word typed on through doesn’t', async () => {
		const field = await fieldWith()
		await typeInField(field, 'x+beta')
		expect(field.getValue('latex')).toBe('x+beta')
		await settle(wordPause + 50)
		expect(field.getValue('latex')).toBe('x+\\beta')
		await typeInField(field, '+pi')
		await typeInField(field, 'n')
		await settle(wordPause + 50)
		expect(field.getValue('latex')).toBe('x+\\beta+pin')
		field.remove()
	})

	test('a word is the letters typed since the last other key: Backspace takes one back, other letters end it', async () => {
		const field = await fieldWith()
		await typeInField(field, 'pix')
		await keyInField(field, 'Backspace')
		await typeInField(field, ' +')
		expect(field.getValue('latex')).toBe('\\pi+')
		field.setValue('')
		await typeInField(field, 'pi')
		// Letters reaching the field another way (the phone's keyboard) aren't typed keys.
		field.executeCommand(['insert', 'x'])
		await typeInField(field, ' ')
		expect(field.getValue('latex')).toBe('pix')
		field.remove()
	})

	test('a word starts at a boundary: digits it starts with are a coefficient, any others are part of it', async () => {
		expect(await typed('2pi ')).toBe('2\\pi')
		expect(await typed('x+22alpha ')).toBe('x+22\\alpha')
		expect(await typed('x2pi ')).toBe('x2pi')
		expect(await typed('pi2 ')).toBe('pi2')
		expect(await typed('22 ')).toBe('22')
	})

	test('Shift and the other modifier keys alone neither end a word nor start one', async () => {
		// `typeInField` sends Shift's own keydown before a capital, as a browser does.
		expect(await typed('Delta+')).toBe('\\Delta+')
		expect(await typed('xDelta+')).toBe('xDelta+')
		const field = await fieldWith()
		await typeInField(field, 'x+be')
		for (const key of ['Shift', 'Control', 'Alt', 'Meta', 'CapsLock']) await keyInField(field, key)
		await typeInField(field, 'ta+')
		expect(field.getValue('latex')).toBe('x+\\beta+')
		field.remove()
	})

	test('a shortcut (Ctrl, Cmd, Alt) ends a word without converting it', async () => {
		const field = await fieldWith()
		await typeInField(field, 'p')
		// Select all, and type a word over it: the word is only what was typed after.
		await keyInField(field, 'a', { ctrlKey: true })
		await typeInField(field, 'pi ')
		expect(field.getValue('latex')).toBe('\\pi')
		field.remove()
	})

	test('a word right after `$` (a `$name`) never converts', async () => {
		expect(await typed('x$sigma+')).toBe('x\\$sigma+')
		expect(await typed('x$sigma+pi ')).toBe('x\\$sigma+\\pi')
		const field = await fieldWith()
		await typeInField(field, '$beta')
		await settle(wordPause + 50)
		expect(field.getValue('latex')).toBe('\\$beta')
		field.remove()
	})

	test('a `$` typed with AltGr (Windows reports Ctrl and Alt for it, as on a Danish keyboard) starts a `$name` too', async () => {
		const field = await fieldWith()
		await typeInField(field, 'x')
		const sink = sinkOf(field)
		const keys = { key: '$', code: 'Digit4', ctrlKey: true, altKey: true, bubbles: true, composed: true, cancelable: true }
		sink.dispatchEvent(new window.KeyboardEvent('keydown', keys) as unknown as Event)
		sink.dispatchEvent(new window.KeyboardEvent('keypress', keys) as unknown as Event)
		sink.textContent = '$'
		sink.dispatchEvent(new window.InputEvent('input', { data: '$', inputType: 'insertText', bubbles: true, composed: true }) as unknown as Event)
		await settle()
		await typeInField(field, 'sigma+')
		const latex = field.getValue('latex')
		expect(latex).toContain('sigma+')
		expect(latex).not.toContain('\\sigma')
		field.remove()
	})

	test('a word after a `$` that Backspace took away converts', async () => {
		const field = await fieldWith()
		await typeInField(field, 'x$')
		await keyInField(field, 'Backspace')
		await typeInField(field, 'sigma ')
		expect(field.getValue('latex')).toBe('x\\sigma')
		field.remove()
	})

	test('AltGr’s characters (Ctrl and Alt on Windows: a Danish `[`) are characters: a bracket ends a word', async () => {
		const field = await fieldWith()
		await typeInField(field, 'pi')
		const sink = sinkOf(field)
		const keys = { key: '[', code: 'Digit8', ctrlKey: true, altKey: true, bubbles: true, composed: true, cancelable: true }
		sink.dispatchEvent(new window.KeyboardEvent('keydown', keys) as unknown as Event)
		sink.dispatchEvent(new window.KeyboardEvent('keypress', keys) as unknown as Event)
		sink.textContent = '['
		sink.dispatchEvent(new window.InputEvent('input', { data: '[', inputType: 'insertText', bubbles: true, composed: true }) as unknown as Event)
		await settle()
		expect(field.getValue('latex')).toStartWith('\\pi')
		field.remove()
	})

	test('a word doesn’t convert in a field that became read-only, or once something is selected', async () => {
		const field = await fieldWith()
		await typeInField(field, 'pi')
		field.readOnly = true
		await typeInField(field, ' ')
		expect(field.getValue('latex')).toBe('pi')
		field.readOnly = false
		await typeInField(field, '+beta')
		field.selection = { ranges: [[3, 7]], direction: 'forward' }
		await settle(wordPause + 50)
		expect(field.getValue('latex')).toBe('pi+beta')
		field.remove()
	})

	test('the pause converts nothing in a field that has lost the focus, or left the page', async () => {
		const blurred = await fieldWith()
		await typeInField(blurred, 'beta')
		// happy-dom moves no focus out of a field's shadow root (`test-dom.ts`): the field says it has none.
		blurred.hasFocus = () => false
		await settle(wordPause + 50)
		expect(blurred.getValue('latex')).toBe('beta')
		blurred.remove()
		const removed = await fieldWith()
		await typeInField(removed, 'beta')
		removed.remove()
		await settle(wordPause + 50)
		expect(removed.getValue('latex')).toBe('beta')
	})

	test('only in maths: not in text, nor while LaTeX is typed', async () => {
		const field = await fieldWith()
		field.setValue('\\text{ab}')
		field.position = 1
		expect(field.mode).toBe('text')
		await typeInField(field, 'pi ')
		expect(field.getValue('latex')).toBe('\\text{api b}')
		field.remove()
		expect(await typed('\\alpha ')).toBe('\\alpha')
	})

	test('a word that is a variable’s name becomes that variable’s box, at a boundary or after the pause', async () => {
		expect(await typed('2budget+', [], ['budget'])).toBe('2\\oxidianName{budget}+')
		const paused = await fieldWith([], ['budget'])
		await typeInField(paused, 'budget')
		await new Promise((resolve) => setTimeout(resolve, wordPause + 50))
		expect(paused.getValue('latex')).toBe('\\oxidianName{budget}')
		paused.remove()
	})

	test('not part of a name, nor a single letter, nor after `$`; a word that converts wins over a name', async () => {
		expect(await typed('bud+', [], ['budget'])).toBe('bud+')
		expect(await typed('budgets+', [], ['budget'])).toBe('budgets+')
		expect(await typed('x+', [], ['x'])).toBe('x+')
		expect(await typed('$budget+', [], ['budget'])).toBe('\\$budget+')
		expect(await typed('pi+', [], ['pi'])).toBe('\\pi+')
	})

	test('two names side by side are two boxes, a thin space between, before or after the one there', async () => {
		expect(await typed('rate budget+', [], ['rate', 'budget'])).toBe('\\oxidianName{rate}\\,\\oxidianName{budget}+')
		// A symbol beside a name, or a name after another further back: no space.
		expect(await typed('rate pi+', [], ['rate'])).toBe('\\oxidianName{rate}\\pi+')
		expect(await typed('rate+budget+', [], ['rate', 'budget'])).toBe('\\oxidianName{rate}+\\oxidianName{budget}+')
		const before = await fieldWith([], ['budget'])
		before.value = '\\oxidianName{rate}'
		before.position = 0
		await typeInField(before, 'budget ')
		expect(before.getValue('latex')).toBe('\\oxidianName{budget}\\,\\oxidianName{rate}')
		before.remove()
	})

	test('what is typed right after a box is plain', async () => {
		expect(await typed('budget(1+1)', [], ['budget'])).toBe('\\oxidianName{budget}\\left(1+1\\right)')
	})

	test('what is typed right after an italic letter is plain, also once the field is put back', async () => {
		const field = await fieldWith()
		field.value = '2\\mathit{x}'
		field.position = field.lastOffset
		await typeInField(field, '(1)')
		expect(field.getValue('latex')).toBe('2\\mathit{x}\\left(1\\right)')
		// Taken out and put back, as CodeMirror redrawing a line does: mounted with MathLive's defaults.
		field.remove()
		body().appendChild(field)
		await settle()
		field.focus()
		// Right after the letter again.
		field.position = 2
		await typeInField(field, 'y')
		expect(field.getValue('latex')).toBe('2\\mathit{x}y\\left(1\\right)')
		field.remove()
	})

	test('a unit’s or bold letters typed on go on in their style, as MathLive has it', async () => {
		for (const [value, key, latex] of [
			['5\\,\\mathrm{k}', 'g', '5\\,\\mathrm{kg}'],
			['\\mathbf{v}', 'w', '\\mathbf{vw}']
		]) {
			const field = await fieldWith()
			field.value = value
			field.position = field.lastOffset
			await typeInField(field, key)
			expect([value, field.getValue('latex')]).toEqual([value, latex])
			field.remove()
		}
	})

	test('the variable after a differential’s d is not upright, in an integral or a derivative', async () => {
		const field = await fieldWith()
		for (const step of ['int ', '0', 'Tab', '1', 'Tab', 'x^2', 'Tab', 'x']) {
			if (step === 'Tab') await keyInField(field, step)
			else await typeInField(field, step)
		}
		expect(field.getValue('latex')).toBe('\\int_0^1x^2\\,\\mathrm{d}x')
		field.value = ''
		field.insert('\\frac{\\mathrm{d}}{\\mathrm{d}{#?}}{#?}', { insertionMode: 'replaceSelection', selectionMode: 'placeholder', format: 'latex' })
		await typeInField(field, 'xy')
		await keyInField(field, 'Tab')
		await typeInField(field, 'x^3')
		expect(field.getValue('latex')).toBe('\\frac{\\mathrm{d}}{\\mathrm{d}xy}x^3')
		field.remove()
	})

	test('a function’s name, in any case, typed and then `(`: the function, its arguments typed as usual', async () => {
		expect(await typed('solve(x^2')).toBe('\\operatorname{SOLVE}\\left(x^2\\right)')
		expect(await typed('Solve(x')).toBe('\\operatorname{SOLVE}\\left(x\\right)')
		expect(await typed('max(1,2')).toBe('\\operatorname{MAX}\\left(1,2\\right)')
		expect(await typed('2+D(x')).toBe('2+\\operatorname{D}\\left(x\\right)')
		// A template whose first box is a bound gives way (`sum(`), one whose box is the bracket's doesn't.
		expect(await typed('sum(1')).toBe('\\operatorname{SUM}\\left(1\\right)')
		expect(await typed('int(2')).toBe('\\operatorname{INT}\\left(2\\right)')
		// A Greek letter stays the letter, which may be the note's variable; its function is typed in capitals.
		expect(await typed('Gamma(5')).toBe('\\Gamma\\left(5\\right)')
		expect(await typed('GAMMA(5')).toBe('\\operatorname{GAMMA}\\left(5\\right)')
		// One taking no arguments too.
		expect(await typed('today()')).toBe('\\operatorname{TODAY}\\left(\\right)')
		expect(await typed('sqrt(2')).toBe('\\sqrt{\\left(2\\right)}')
	})

	test('not a name the calculations read as typed, a one-letter variable, a symbol, or a name not before `(`', async () => {
		expect(await typed('sin(x')).toBe('sin\\left(x\\right)')
		expect(await typed('ln(2')).toBe('ln\\left(2\\right)')
		expect(await typed('d(x')).toBe('d\\left(x\\right)')
		// The sheets' one-letter functions are variables here: `N(t+1)` is N times the bracket.
		expect(await typed('N(t+1')).toBe('N\\left(t+1\\right)')
		expect(await typed('T(2')).toBe('T\\left(2\\right)')
		expect(await typed('pi(x')).toBe('\\pi\\left(x\\right)')
		expect(await typed('solve x+')).toBe('solvex+')
		expect(await typed('max+')).toBe('max+')
	})

	test('a unit after a number or a bracket, ended by a space or an operator; a one-letter unit after a space only', async () => {
		expect(await typed('5 km ')).toBe('5\\,\\mathrm{km}')
		expect(await typed('5km+')).toBe('5\\,\\mathrm{km}+')
		expect(await typed('(2+3) km ')).toBe('\\left(2+3\\right)\\,\\mathrm{km}')
		expect(await typed('2 m ')).toBe('2\\,\\mathrm{m}')
		expect(await typed('2m+')).toBe('2m+')
		// Glued to a bracket, or to a number typed after a space: still no space before the letter itself.
		expect(await typed('(2+3)m+')).toBe('\\left(2+3\\right)m+')
		expect(await typed('1+ 2m+')).toBe('1+2m+')
		// A unit the reader doesn't read as one stays letters: `\mathrm{d}` is its differential, not the day.
		expect(await typed('5 d ')).toBe('5d')
		expect(await typed('5 day ')).toBe('5\\,\\mathrm{day}')
		expect(await typed('x km ')).toBe('xkm')
		expect(await typed('5 km->mi ')).toBe('5\\,\\mathrm{km}\\to\\mathrm{mi}')
	})

	test('`in` or `to` between a quantity and a unit is the keyword, after a plain number `in` is the inch', async () => {
		expect(await typed('5 km in mi ')).toBe('5\\,\\mathrm{km}\\text{ in }\\mathrm{mi}')
		expect(await typed('5 km to mi ')).toBe('5\\,\\mathrm{km}\\text{ to }\\mathrm{mi}')
		expect(await typed('2 in in cm ')).toBe('2\\,\\mathrm{in}\\text{ in }\\mathrm{cm}')
		expect(await typed('2 in ')).toBe('2\\,\\mathrm{in}')
	})

	test('`/` right after a quantity’s unit is a plain slash, and the unit after it is what the first is per', async () => {
		expect(await typed('100 km/h ')).toBe('100\\,\\mathrm{km}/\\mathrm{h}')
		expect(await typed('9.8 m/s^2')).toBe('9.8\\,\\mathrm{m}/\\mathrm{s}^2')
		expect(await typed('3 kg/m^3 ')).toBe('3\\,\\mathrm{kg}/\\mathrm{m}^3')
		// A unit's power typed straight on ends at the slash; any other power keeps its fraction.
		expect(await typed('3 m^2/s ')).toBe('3\\,\\mathrm{m}^2/\\mathrm{s}')
		expect(await typed('x^2/3')).toBe('x^{\\frac23}')
		expect(await typed('1 m/s/s ')).toBe('1\\,\\mathrm{m}/\\mathrm{s}/\\mathrm{s}')
		// The keyword after it, and a unit fraction as the unit converted to.
		expect(await typed('100 km/h to mph ')).toBe('100\\,\\mathrm{km}/\\mathrm{h}\\text{ to }\\mathrm{mph}')
		expect(await typed('100 kmh to m/s ')).toBe('100\\,\\mathrm{kmh}\\text{ to }\\mathrm{m}/\\mathrm{s}')
		// Left by an arrow, the unit ends as any word does.
		const left = await fieldWith()
		await typeInField(left, '100 km/h')
		await keyInField(left, 'ArrowRight')
		expect(left.getValue('latex')).toBe('100\\,\\mathrm{km}/\\mathrm{h}')
		left.remove()
		// After anything but a unit, `/` is MathLive's fraction; after a unit, what isn't one stays letters.
		expect(await typed('1/2')).toBe('\\dfrac12')
		expect(await typed('x/2')).toBe('\\dfrac{x}{2}')
		expect(await typed('5 km/2')).toBe('5\\,\\mathrm{km}/2')
		expect(await typed('5 km/x+')).toBe('5\\,\\mathrm{km}/x+')
	})

	test('a variable assigned above wins over a function, a unit or the keyword of its name', async () => {
		expect(await typed('rate(1+n', [], ['rate'])).toBe('\\oxidianName{rate}\\left(1+n\\right)')
		expect(await typed('5 km+', [], ['km'])).toBe('5\\oxidianName{km}+')
		expect(await typed('rate(1+n')).toBe('\\operatorname{RATE}\\left(1+n\\right)')
	})

	test('a word whose caret was moved without a key (a press) is no word: it converts nothing there', async () => {
		const field = await fieldWith()
		await typeInField(field, '3m+2 m')
		// The caret put right after `3m`, as a press puts it.
		pressAt(field, 2)
		await typeInField(field, '+')
		expect(field.getValue('latex')).toBe('3m++2m')
		field.remove()
		// Typed at the new place, a word is what typing straight on there would make: `5km`, which is 5 km;
		// and a letter there after a space typed elsewhere is no spaced unit (`3`, a press, `m`: 3 times m).
		const moved = await fieldWith()
		await typeInField(moved, '5k+2 k')
		pressAt(moved, 2)
		await typeInField(moved, 'm+')
		expect(moved.getValue('latex')).toBe('5\\,\\mathrm{km}++2k')
		moved.remove()
		const spaced = await fieldWith()
		await typeInField(spaced, '3+2 ')
		pressAt(spaced, 1)
		await typeInField(spaced, 'm+')
		expect(spaced.getValue('latex')).toBe('3m++2')
		spaced.remove()
		// And letters before the place are part of the word: `x`, a press after it, `pi` is `xpi`, as typed straight.
		const glued = await fieldWith()
		await typeInField(glued, 'x+y')
		pressAt(glued, 1)
		await typeInField(glued, 'pi ')
		expect(glued.getValue('latex')).toBe('xpi+y')
		glued.remove()
		const digits = await fieldWith()
		await typeInField(digits, 'x2+y')
		pressAt(digits, 2)
		await typeInField(digits, 'pi ')
		expect(digits.getValue('latex')).toBe('x2pi+y')
		digits.remove()
		// A press outside the field (the maths keyboard), then its arrows: the caret is moved all the same.
		const keyboard = await fieldWith()
		await typeInField(keyboard, '3+2 ')
		window.document.body.dispatchEvent(new window.PointerEvent('pointerdown', { bubbles: true, composed: true }))
		keyboard.executeCommand('moveToPreviousChar')
		keyboard.executeCommand('moveToPreviousChar')
		await typeInField(keyboard, 'm+')
		expect(keyboard.getValue('latex')).toBe('3m++2')
		keyboard.remove()
		// A space typed elsewhere: after a bracket a press put the caret by, `m` is no spaced unit.
		const bracket = await fieldWith()
		await typeInField(bracket, '(2)+3 ')
		pressAt(bracket, [...Array(bracket.lastOffset + 1).keys()].find((at) => bracket.getValue(0, at, 'latex') === '\\left(2\\right)')!)
		await typeInField(bracket, 'm+')
		expect(bracket.getValue('latex')).toBe('\\left(2\\right)m++3')
		bracket.remove()
		// The first key in a field opened on a formula: the letters before the caret begin its word too.
		const opened = await fieldWith()
		opened.value = 'x'
		opened.position = opened.lastOffset
		await typeInField(opened, 'pi ')
		expect(opened.getValue('latex')).toBe('xpi')
		opened.remove()
	})

	test('a field left and entered again elsewhere (an arrow from the note) keeps no space from before', async () => {
		const field = await fieldWith()
		await typeInField(field, '3+2 ')
		field.dispatchEvent(new window.FocusEvent('focusout', { bubbles: true, composed: true }) as unknown as Event)
		field.position = 1
		await typeInField(field, 'm+')
		expect(field.getValue('latex')).toBe('3m++2')
		field.remove()
	})

	test('a field taken off the page stops listening for presses in its window', async () => {
		const doc = window.document as unknown as Document
		const added = spyOn(doc, 'addEventListener')
		const removed = spyOn(doc, 'removeEventListener')
		const field = await fieldWith()
		/** The press listeners (capturing `pointerdown`) a spy saw. */
		const presses = (spy: typeof added) => spy.mock.calls.filter(([type, , capture]) => type === 'pointerdown' && capture === true).map(([, listener]) => listener)
		const ours = presses(added)
		expect(ours.length).toBeGreaterThan(0)
		field.remove()
		await settle()
		// The very listener added, not some other: else every field ever opened stays on the document.
		for (const listener of ours) expect(presses(removed)).toContain(listener)
		added.mockRestore()
		removed.mockRestore()
	})

	test('the last word ends as the caret leaves it: an arrow, Home or End, Escape, or the focus leaving', async () => {
		for (const [text, leave, latex] of [
			['5 km', 'ArrowRight', '5\\,\\mathrm{km}'],
			['2 in in cm', 'ArrowRight', '2\\,\\mathrm{in}\\text{ in }\\mathrm{cm}'],
			['5 km+3 km', 'ArrowLeft', '5\\,\\mathrm{km}+3\\,\\mathrm{km}'],
			['5 km->mi', 'Escape', '5\\,\\mathrm{km}\\to\\mathrm{mi}'],
			['x+pi', 'Home', 'x+\\pi'],
			['5 km to mi', 'focusout', '5\\,\\mathrm{km}\\text{ to }\\mathrm{mi}'],
			// A template's word opens no box as the caret leaves: the box would take the caret.
			['x+sqrt', 'ArrowRight', 'x+sqrt']
		]) {
			const field = await fieldWith()
			await typeInField(field, text)
			if (leave === 'focusout') field.dispatchEvent(new window.FocusEvent('focusout', { bubbles: true, composed: true }) as unknown as Event)
			else await keyInField(field, leave)
			expect([text, leave, field.getValue('latex')]).toEqual([text, leave, latex])
			field.remove()
		}
	})

	test('the focus going and coming back at once (the window, the phone’s system keyboard) ends no word', async () => {
		// The word goes on after it: `pi`, the focus away and back, then `n` is `pin`, no π.
		const away = await fieldWith()
		await typeInField(away, 'x+pi')
		const doc = away.ownerDocument
		const hasFocus = doc.hasFocus
		doc.hasFocus = () => false
		away.dispatchEvent(new window.FocusEvent('focusout', { bubbles: true, composed: true }) as unknown as Event)
		doc.hasFocus = hasFocus
		await typeInField(away, 'n+')
		expect(away.getValue('latex')).toBe('x+pin+')
		away.remove()
		const refocused = await fieldWith()
		await typeInField(refocused, 'x+pi')
		refocusField(refocused, () => refocused.dispatchEvent(new window.FocusEvent('focusout', { bubbles: true, composed: true }) as unknown as Event))
		await typeInField(refocused, 'n+')
		expect(refocused.getValue('latex')).toBe('x+pin+')
		refocused.remove()
	})

	test('a one-letter unit after `in` or `to`, ended by a space, leaves no text after it', async () => {
		expect(await typed('5 km to m ')).toBe('5\\,\\mathrm{km}\\text{ to }\\mathrm{m}')
		expect(await typed('5 km in s ')).toBe('5\\,\\mathrm{km}\\text{ in }\\mathrm{s}')
		expect(await typed('5 km to m+1')).toBe('5\\,\\mathrm{km}\\text{ to }\\mathrm{m}+1')
		// What is typed after that space doesn't join the unit, as after MathLive's own space key.
		expect(await typed('5 km to m x+')).toBe('5\\,\\mathrm{km}\\text{ to }\\mathrm{m}x+')
	})

	test('a space that leaves a box (a power, a fraction, a root) is the space before the next word', async () => {
		// MathLive's space moves the caret out of the box and adds nothing: a key's move, not a press.
		expect(await typed('2^3 m+')).toBe('2^3\\,\\mathrm{m}+')
		expect(await typed('1/2 m+')).toBe('\\dfrac12\\,\\mathrm{m}+')
		expect(await typed('sqrt 4 m+')).toBe('\\sqrt4\\,\\mathrm{m}+')
		expect(await typed('5 km^2 in m^2 ')).toBe('5\\,\\mathrm{km}^2\\text{ in }\\mathrm{m}^2')
	})

	test('a word typed into a box after a press (the caret after the box) converts as one typed straight', async () => {
		for (const [typedThere, latex] of [
			['beta ', '\\frac{\\beta}{2}'],
			['pi ', '\\frac{\\pi}{2}'],
			['solve(x', '\\frac{\\operatorname{SOLVE}\\left(x\\right)}{2}']
		]) {
			const field = await fieldWith()
			field.value = '\\frac{\\placeholder{}}{2}'
			// Where a press on the box puts the caret (MathLive's `getOffsetFromPoint`): right after it.
			const afterBox = [...Array(field.lastOffset + 1).keys()].find((at) => at > 0 && field.getValue(at - 1, at, 'latex') === '\\placeholder{}')!
			pressAt(field, afterBox)
			await typeInField(field, typedThere)
			expect([typedThere, field.getValue('latex')]).toEqual([typedThere, latex])
			field.remove()
		}
		// Backspace in the word takes a letter back from it; after one elsewhere, the word converts nothing.
		const backed = await fieldWith()
		await typeInField(backed, '5 kmx')
		await keyInField(backed, 'Backspace')
		await typeInField(backed, ' ')
		expect(backed.getValue('latex')).toBe('5\\,\\mathrm{km}')
		await typeInField(backed, '+3 km')
		pressAt(backed, 1)
		await keyInField(backed, 'Backspace')
		pressAt(backed, backed.lastOffset)
		await typeInField(backed, '+')
		expect(backed.getValue('latex')).toBe('\\,\\mathrm{km}+3km+')
		backed.remove()
	})

	test('the pause converts no function, unit or keyword, nor `sum` or `int` (`(` may come next), and the key after it still can', async () => {
		for (const [before, paused, after, latex] of [
			['5 km', '5km', ' ', '5\\,\\mathrm{km}'],
			['max', 'max', '(1', '\\operatorname{MAX}\\left(1\\right)'],
			['sum', 'sum', '(1', '\\operatorname{SUM}\\left(1\\right)'],
			['int', 'int', '(1', '\\operatorname{INT}\\left(1\\right)'],
			['sum', 'sum', ' k', '\\sum_{k}^{\\placeholder{}}\\placeholder{}'],
			['int', 'int', ' 0', '\\int_0^{\\placeholder{}}\\placeholder{}\\,\\mathrm{d}\\placeholder{}'],
			['5 km in', '5\\,\\mathrm{km}in', ' mi ', '5\\,\\mathrm{km}\\text{ in }\\mathrm{mi}'],
			['5 d', '5d', 'ay ', '5\\,\\mathrm{day}']
		]) {
			const field = await fieldWith()
			await typeInField(field, before)
			await settle(wordPause + 50)
			const afterPause = field.getValue('latex')
			await typeInField(field, after)
			expect([before, afterPause, field.getValue('latex')]).toEqual([before, paused, latex])
			field.remove()
		}
	}, 20_000)

	test('each conversion can be turned off', async () => {
		expect(await typed('a>=b', ['>='])).toBe('a>=b')
		expect(await typed('a<>b a-+b a <- b a*b', ['<>', '-+', '<-', '*'])).toBe('a<>ba-+ba<-ba*b')
		expect(await typed('pi ', ['pi'])).toBe('pi')
		expect(await typed('a/b', [fractionConversion])).toBe('a/b')
		// The others still convert.
		expect(await typed('a<=b pi ', ['>=', 'alpha'])).toBe('a\\le b\\pi')
	})
})

describe('what the calculations make of the new signs', () => {
	const resolver: Resolver = { variable: (name) => ({ error: `${name} isn't assigned` }), reference: () => ({ error: 'No such' }) }

	test('`2*3` is 6 as `*` was typed before, and as · or × now', async () => {
		const before = await typed('2*3', [timesConversion])
		expect(before).toBe('2*3')
		expect(calculateLatex(before, resolver)).toEqual({ value: 6 })
		for (const times of ['dot', 'cross'] as const) {
			const now = await typed('2*3', [], [], times)
			expect([times, now === before, calculateLatex(now, resolver)]).toEqual([times, false, { value: 6 }])
		}
	})

	test('`<>` is the ≠ `!=` is; `-+` gives both answers as `+-` does, the other way round', async () => {
		expect(calculateLatex(await typed('3<>2'), resolver)).toEqual(calculateLatex(await typed('3 != 2'), resolver))
		expect(calculateLatex(await typed('3<>2'), resolver)).toEqual({ value: true })
		const plusMinus = calculateLatex(await typed('1+-2'), resolver)
		const minusPlus = calculateLatex(await typed('1-+2'), resolver)
		// Both answers, the minus first: 1 − 2 and 1 + 2.
		expect(minusPlus).toEqual({ value: [[-1, 3]] })
		expect(plusMinus).toEqual({ value: [[3, -1]] })
	})

	test('the arrow `<-` makes is refused, as `=>`’s is; `x<-1` stays a comparison', async () => {
		expect(calculateLatex(await typed('2 <- 3'), resolver)).toEqual({ error: "Can't read \\leftarrow here" })
		expect(calculateLatex(await typed('2=>3'), resolver)).toEqual({ error: "Can't read \\Rightarrow here" })
		expect(calculateLatex(await typed('2<-1'), resolver)).toEqual({ value: false })
		expect(calculateLatex(await typed('-2<-1'), resolver)).toEqual({ value: true })
	})
})

describe('a keyboard that names no key (Android’s: `Unidentified`, an IME’s: `Process`)', () => {
	/** Types each character as such a keyboard does: the key unnamed, its character only with the input. */
	async function typedUnnamed(field: Field, text: string, key = 'Unidentified') {
		for (const character of text) {
			await Promise.resolve()
			const sink = sinkOf(field)
			sink.dispatchEvent(new window.KeyboardEvent('keydown', { key, bubbles: true, composed: true, cancelable: true }) as unknown as Event)
			sink.textContent = character
			sink.dispatchEvent(new window.InputEvent('input', { data: character, inputType: 'insertText', bubbles: true, composed: true, cancelable: true }) as unknown as Event)
			sink.dispatchEvent(new window.KeyboardEvent('keyup', { key, bubbles: true, composed: true }) as unknown as Event)
		}
		await settle()
	}

	/** A keyboard typing several characters at once, after one unnamed key. */
	async function typedChunk(field: Field, text: string) {
		const sink = sinkOf(field)
		sink.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Unidentified', bubbles: true, composed: true, cancelable: true }) as unknown as Event)
		sink.textContent = text
		sink.dispatchEvent(new window.InputEvent('input', { data: text, inputType: 'insertText', bubbles: true, composed: true, cancelable: true }) as unknown as Event)
		await settle()
	}

	test('its words convert at a boundary, as typed ones do', async () => {
		for (const key of ['Unidentified', 'Process']) {
			const field = await fieldWith()
			await typedUnnamed(field, '2pi+x', key)
			expect([key, field.getValue('latex')]).toEqual([key, '2\\pi+x'])
			field.remove()
		}
	})

	test('its `/` is the slash MathLive types, in a power too, whatever size typed fractions are', async () => {
		for (const size of ['dfrac', 'frac'] as const) {
			for (const [text, latex] of [
				['1/2', '1/2'],
				['x^2/3', 'x^{2/3}']
			]) {
				const field = await fieldWith([], [], undefined, size)
				await typedUnnamed(field, text)
				expect([size, field.getValue('latex')]).toEqual([size, latex])
				field.remove()
			}
		}
	})

	test('several letters at once (a word the keyboard finished) go on with the word; anything else ends it', async () => {
		const field = await fieldWith()
		await typedUnnamed(field, '2')
		await typedChunk(field, 'pi')
		await typedUnnamed(field, '+')
		expect(field.getValue('latex')).toBe('2\\pi+')
		field.remove()
		// A finished word after a space is spaced, as a typed one is: a unit, and then the keyword.
		const unit = await fieldWith()
		await typedUnnamed(unit, '5 ')
		await typedChunk(unit, 'km')
		await typedUnnamed(unit, ' ')
		await typedChunk(unit, 'in')
		await typedUnnamed(unit, ' ')
		await typedChunk(unit, 'mi')
		await typedUnnamed(unit, ' ')
		expect(unit.getValue('latex')).toBe('5\\,\\mathrm{km}\\text{ in }\\mathrm{mi}')
		unit.remove()
		const ended = await fieldWith()
		await typedChunk(ended, 'p, ')
		await typedUnnamed(ended, 'i ')
		expect(ended.getValue('latex')).toBe('p,i')
		ended.remove()
	})

	test('a template’s space and `!=` too', async () => {
		const field = await fieldWith()
		await typedUnnamed(field, 'sqrt ')
		await typedUnnamed(field, 'x')
		expect(field.getValue('latex')).toBe('\\sqrt{x}')
		field.remove()
		const notEqual = await fieldWith()
		await typedUnnamed(notEqual, 'x !=')
		expect(notEqual.getValue('latex')).toBe('x\\ne')
		notEqual.remove()
	})
})

describe('Enter and Tab', () => {
	test('convert the word typed before them, so leaving or committing never keeps `2pi`', async () => {
		for (const key of ['Enter', 'Tab']) {
			const field = await fieldWith()
			await typeInField(field, '2pi')
			await keyInField(field, key)
			expect([key, field.getValue('latex')]).toEqual([key, '2\\pi'])
			field.remove()
		}
	})
})

describe('in a note', () => {
	let remove: () => void
	beforeAll(() => {
		remove = runtime.configureField((field) => configureTyping(field, new Set()))
	})
	afterAll(() => remove())

	test('Escape that leaves the field (a drawing’s text) ends the last word, and writes it, before the note has the focus', async () => {
		// The focus leaving sends the field its `focusout`, which ends a word and writes the field too; held back
		// here, as when the focus wasn't in the field, so only the key can.
		const doc = window.document as unknown as Document
		const held = (event: Event) => event.stopPropagation()
		doc.addEventListener('focusout', held, true)
		try {
			const view = editor('Area $5$| now', { before: [escapeLeavesField.of(true)] })
			keyInNote(view, 'ArrowLeft')
			const [field] = fieldsOf(view)
			await typeInField(field, ' km')
			// Nothing waited for: the unit is in the note as the cursor lands after the formula.
			pressInField(field, 'Escape')
			expect(shown(view)).toBe('Area $5\\,\\mathrm{km}$| now')
			view.destroy()
		} finally {
			doc.removeEventListener('focusout', held, true)
		}
	})

	test('Backspace right after a word’s conversion gives the letters back, and typing goes on after them', async () => {
		const view = editor('Area $x$| now')
		keyInNote(view, 'ArrowLeft')
		const [field] = fieldsOf(view)
		await typeInField(field, '+pi ')
		expect(view.state.doc.toString()).toBe('Area $x+\\pi$ now')
		await keyInField(field, 'Backspace')
		expect(view.state.doc.toString()).toBe('Area $x+pi$ now')
		await typeInField(field, 'n')
		expect(view.state.doc.toString()).toBe('Area $x+pin$ now')
		view.destroy()
	})

	test('a keyboard that names no key (Android’s, an IME’s): Backspace after its typing deletes one character', async () => {
		for (const key of ['Unidentified', 'Process']) {
			const view = editor('Area $x$| now')
			keyInNote(view, 'ArrowLeft')
			const [field] = fieldsOf(view)
			await typeInField(field, '+')
			// The key arrives unnamed; its characters only with the input.
			const sink = sinkOf(field)
			sink.dispatchEvent(new window.KeyboardEvent('keydown', { key, bubbles: true, composed: true, cancelable: true }) as unknown as Event)
			sink.textContent = 'ab'
			sink.dispatchEvent(new window.InputEvent('input', { data: 'ab', inputType: 'insertText', bubbles: true, composed: true }) as unknown as Event)
			sink.dispatchEvent(new window.KeyboardEvent('keyup', { key, bubbles: true, composed: true }) as unknown as Event)
			await settle()
			expect([key, view.state.doc.toString()]).toEqual([key, 'Area $x+ab$ now'])
			await keyInField(field, 'Backspace')
			expect([key, view.state.doc.toString()]).toEqual([key, 'Area $x+a$ now'])
			view.destroy()
		}
	})

	test('Backspace right after `!=` became ≠ gives `!=` back; after ordinary typing it deletes one character', async () => {
		const view = editor('Area $x$| now')
		keyInNote(view, 'ArrowLeft')
		const [field] = fieldsOf(view)
		await typeInField(field, ' !=')
		expect(view.state.doc.toString()).toBe('Area $x\\ne$ now')
		// Shift alone (on its way to a capital, say) isn't a key after the conversion.
		await keyInField(field, 'Shift')
		await keyInField(field, 'Backspace')
		expect(view.state.doc.toString()).toBe('Area $x!=$ now')
		await typeInField(field, '+ab')
		await keyInField(field, 'Backspace')
		expect(view.state.doc.toString()).toBe('Area $x!=+a$ now')
		view.destroy()
	})

	test('Backspace right after `*`, `<>`, `-+` or `<-` became a sign gives what was typed back, once', async () => {
		const cases: [typed: string, sign: string, back: string][] = [
			['*', '\\cdot', '*'],
			['<>', '\\ne', '<>'],
			['-+', '\\mp', '-+'],
			// The arrow forms at the space after it.
			[' <- ', '\\leftarrow', '<-']
		]
		for (const [keys, sign, back] of cases) {
			const view = editor('Area $x$| now')
			keyInNote(view, 'ArrowLeft')
			const [field] = fieldsOf(view)
			await typeInField(field, keys)
			expect([keys, view.state.doc.toString()]).toEqual([keys, `Area $x${sign}$ now`])
			await keyInField(field, 'Backspace')
			expect([keys, view.state.doc.toString()]).toEqual([keys, `Area $x${back}$ now`])
			// Only right after it: a second Backspace deletes as usual.
			await keyInField(field, 'Backspace')
			expect([keys, view.state.doc.toString()]).toEqual([keys, `Area $x${back.slice(0, -1)}$ now`])
			view.destroy()
		}
	})

	test('Backspace right after a word converted by the pause gives the letters back (no key made it)', async () => {
		const view = editor('Area $x$| now')
		keyInNote(view, 'ArrowLeft')
		const [field] = fieldsOf(view)
		await typeInField(field, '+beta')
		await settle(wordPause + 50)
		expect(view.state.doc.toString()).toBe('Area $x+\\beta$ now')
		await keyInField(field, 'Backspace')
		expect(view.state.doc.toString()).toBe('Area $x+beta$ now')
		view.destroy()
	})

	test('a conversion counts once: the same symbol inserted later another way isn’t one', async () => {
		const view = editor('Area $x$| now')
		keyInNote(view, 'ArrowLeft')
		const [field] = fieldsOf(view)
		await typeInField(field, '+pi ')
		await typeInField(field, '+ab')
		// As the palette inserts it (MathLive makes it one undo step with the letters).
		field.insert('\\pi', { format: 'latex' })
		await settle()
		expect(view.state.doc.toString()).toBe('Area $x+\\pi+ab\\pi$ now')
		await keyInField(field, 'Backspace')
		expect(view.state.doc.toString()).toBe('Area $x+\\pi+ab$ now')
		view.destroy()
	})

	test('a template typed in a note writes its boxes as empty groups, and filling them writes what was typed', async () => {
		const view = editor('Area $x$| now')
		keyInNote(view, 'ArrowLeft')
		const [field] = fieldsOf(view)
		await typeInField(field, '+sqrt 2')
		expect(view.state.doc.toString()).toBe('Area $x+\\sqrt2$ now')
		view.destroy()
	})
})
