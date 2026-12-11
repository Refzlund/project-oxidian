import { describe, expect, test } from 'bun:test'
import { readLiteral } from './engine/input'
import { readSeriesForm, type SeriesForm } from './series-modal'

const form = (over: Partial<SeriesForm>): SeriesForm => ({ along: 'down', type: 'linear', unit: 'day', step: '1', stop: '', ...over })

describe('the Fill series dialog’s fields', () => {
	test('a step, and a stop when given', () => {
		expect(readSeriesForm(form({ step: '2', stop: '10' }))).toEqual({ along: 'down', type: 'linear', step: 2, stop: 10 })
		expect(readSeriesForm(form({ type: 'growth', step: '3' }))).toEqual({ along: 'down', type: 'growth', step: 3 })
	})

	test('dates: the unit, and a stop read as a cell reads a typed date', () => {
		const read = readSeriesForm(form({ type: 'date', unit: 'month', stop: '2026-12-31' }))
		expect(read).toEqual({ along: 'down', type: 'date', unit: 'month', step: 1, stop: readLiteral('2026-12-31').value as number })
	})

	test('a step or stop that isn’t one is refused with the reason', () => {
		expect(readSeriesForm(form({ step: 'two' }))).toEqual({ error: 'The step must be a number.' })
		expect(readSeriesForm(form({ stop: 'end' }))).toEqual({ error: 'The stop value must be a number.' })
		expect(readSeriesForm(form({ type: 'date', stop: '12' }))).toEqual({ error: 'The stop value must be a date (2026-12-31).' })
	})
})
