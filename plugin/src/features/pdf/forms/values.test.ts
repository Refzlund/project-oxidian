import { describe, expect, test } from 'bun:test'
import type { Annotation, Companion } from '../core/types'
import { fieldChange, fieldKind, formWidgets, sameValue, storedFields, storedFor, valueFrom, type FieldValue, type WidgetData } from './values'

/** A widget of PDF.js's `getAnnotations()`, the rest filler. */
const widget = (extra: Partial<WidgetData>): WidgetData => ({ id: '1R', subtype: 'Widget', fieldName: 'f', rect: [0, 0, 10, 10], ...extra })

const text = widget({ fieldType: 'Tx' })
const checkbox = widget({ fieldType: 'Btn', checkBox: true, exportValue: 'Yes' })
const small = widget({ id: '2R', fieldType: 'Btn', radioButton: true, buttonValue: 'small' })
const large = widget({ id: '3R', fieldType: 'Btn', radioButton: true, buttonValue: 'large' })
const combo = widget({ fieldType: 'Ch' })
const list = widget({ fieldType: 'Ch', multiSelect: true })

describe('fieldKind', () => {
	test('text, check boxes, radio buttons and choices are filled in place', () => {
		expect([text, checkbox, small, combo].map(fieldKind)).toEqual(['text', 'checkbox', 'radio', 'choice'])
	})

	test('push buttons, signatures, other annotations and nameless widgets are not', () => {
		const others = [widget({ fieldType: 'Btn', pushButton: true }), widget({ fieldType: 'Sig' }), widget({ subtype: 'Link', fieldType: 'Tx' }), widget({ fieldType: 'Tx', fieldName: '' })]
		expect(others.map(fieldKind)).toEqual([null, null, null, null])
		expect(formWidgets([text, ...others, small])).toEqual([text, small])
	})
})

describe('a kept value shown by PDF.js', () => {
	test('text shows as typed, out of focus too (formattedValue); lists joined', () => {
		expect(storedFor(text, 'Grace')).toEqual({ value: 'Grace', formattedValue: 'Grace' })
		expect(storedFor(text, ['a', 'b']).value).toBe('a, b')
	})

	test('a check box is on for true, and for its own on state written as text', () => {
		expect([true, false, 'true', 'Yes', 'Off'].map((v) => storedFor(checkbox, v).value)).toEqual([true, false, true, true, false])
	})

	test('a radio button is on when the group’s value is its own', () => {
		expect([storedFor(small, 'small').value, storedFor(large, 'small').value]).toEqual([true, false])
	})

	test('a choice holds one option; a list that allows several holds a list', () => {
		expect(storedFor(combo, 'Norway').value).toBe('Norway')
		expect(storedFor(combo, ['Norway', 'Sweden']).value).toBe('Norway')
		expect(storedFor(list, 'Norway').value).toEqual(['Norway'])
		expect(storedFor(list, ['a', 'b']).value).toEqual(['a', 'b'])
	})
})

describe('what a changed control means for its field', () => {
	test('text and check boxes', () => {
		expect(valueFrom(text, { value: 'Ada' })).toBe('Ada')
		expect(valueFrom(text, {})).toBe('')
		// A check box keeps its state name: its own on state, or Off.
		expect([valueFrom(checkbox, { value: true }), valueFrom(checkbox, { value: false })]).toEqual(['Yes', 'Off'])
	})

	test('check boxes of one field with different on states: only the one ticked shows ticked', () => {
		const yes = widget({ id: '4R', fieldName: 'married', fieldType: 'Btn', checkBox: true, exportValue: '1' })
		const no = widget({ id: '5R', fieldName: 'married', fieldType: 'Btn', checkBox: true, exportValue: '2' })
		const kept = valueFrom(no, { value: true })
		expect(kept).toBe('2')
		expect([storedFor(yes, kept!).value, storedFor(no, kept!).value]).toEqual([false, true])
	})

	test('only the radio button that is on says the group’s value', () => {
		expect(valueFrom(small, { value: true })).toBe('small')
		expect(valueFrom(large, { value: false })).toBeUndefined()
	})

	test('choices: one, or a list for lists that allow several', () => {
		expect([valueFrom(combo, { value: 'Norway' }), valueFrom(combo, { value: null })]).toEqual(['Norway', ''])
		expect([valueFrom(list, { value: ['a', 'b'] }), valueFrom(list, { value: 'a' }), valueFrom(list, {})]).toEqual([['a', 'b'], ['a'], []])
	})

	test('round trip: what’s kept shows as the same value', () => {
		const cases: [WidgetData, FieldValue][] = [[text, 'x'], [checkbox, 'Yes'], [checkbox, 'Off'], [small, 'small'], [combo, 'Norway'], [list, ['a', 'b']]]
		for (const [w, v] of cases) expect(valueFrom(w, storedFor(w, v))).toEqual(v)
	})
})

describe('keeping a value in the companion', () => {
	const companion = (annotations: Annotation[]): Companion => ({ header: { pageMap: 3 }, annotations, unplaced: [] }) as unknown as Companion
	const kept = { id: 'k', type: 'field', page: 2, map: 3, name: 'country', value: 'Sweden' } as Annotation

	test('a field never kept is added on the page it was filled on, in the current numbering', () => {
		expect(fieldChange(companion([]), 'country', 'Norway', 2, () => 'new')).toEqual({ kind: 'add', field: { id: 'new', type: 'field', page: 2, map: 3, name: 'country', value: 'Norway' } })
	})

	test('a field kept before is changed, by its name; the same value changes nothing', () => {
		expect(fieldChange(companion([kept]), 'country', 'Norway', 2, () => 'new')).toEqual({ kind: 'update', id: 'k', value: 'Norway' })
		expect(fieldChange(companion([kept]), 'country', 'Sweden', 2, () => 'new')).toEqual({ kind: 'none' })
	})

	test('fields by name; values compared by their items', () => {
		expect([...storedFields([kept, { id: 's', type: 'stroke' } as Annotation]).keys()]).toEqual(['country'])
		expect([sameValue(['a'], ['a']), sameValue(['a'], ['b']), sameValue('a', ['a'])]).toEqual([true, false, false])
	})
})
