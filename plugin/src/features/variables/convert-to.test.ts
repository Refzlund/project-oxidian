import { describe, expect, test } from 'bun:test'
import { quantity } from '../math/value'
import { conversionUnits, unitName } from './convert-to'

/* "Convert to…" (`convert-to.ts`): the units a quantity is offered in. */

describe('the units offered', () => {
	test('those of its kind, not its own, everyday prefixed ones among them', () => {
		const units = conversionUnits(quantity(5, 'km'))
		expect(units).toEqual(expect.arrayContaining(['m', 'cm', 'mi', 'ft', 'in']))
		expect(units).not.toContain('km')
		expect(units).not.toContain('kg')
		expect(conversionUnits(quantity(1, 'km/h'))).toEqual(expect.arrayContaining(['mph', 'm/s', 'kn']))
		expect(conversionUnits(quantity(1, 'GB'))).toEqual(expect.arrayContaining(['MB', 'GiB']))
		expect(conversionUnits(quantity(1, 'USD'))).toEqual(expect.arrayContaining(['EUR', 'DKK']))
	})

	test('a temperature keeps its kind: a reading converts to readings, a difference to differences', () => {
		const readings = conversionUnits(quantity(20, '°C'))
		expect(readings).toEqual(expect.arrayContaining(['°F', 'K']))
		expect(readings).not.toContain('Δ°F')
		const differences = conversionUnits(quantity(5, 'Δ°C'))
		expect(differences).toContain('Δ°F')
		expect(differences).not.toContain('°F')
	})

	test('nothing for a plain number, text or a dimensionless amount', () => {
		expect(conversionUnits(5)).toEqual([])
		expect(conversionUnits('5 km')).toEqual([])
		expect(conversionUnits(quantity(5, ''))).toEqual([])
	})

	test('a unit’s full name, for the search', () => {
		expect(unitName('mi')).toBe('mile')
		expect(unitName('km')).toBe('kilometre')
		expect(unitName('km/h')).toBeNull()
	})
})
