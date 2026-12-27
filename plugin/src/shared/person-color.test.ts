import { expect, test } from 'bun:test'
import { colorFromId, personColor } from './person-color'

test('a chosen colour is a person’s; without one, or with something that is none, theirs is worked out from their id', () => {
	expect(personColor('#123abc', 'p1')).toBe('#123abc')
	for (const none of ['', 'red', '#12']) expect(personColor(none, 'p1')).toBe(colorFromId('p1'))
	expect(personColor('', 'p1')).not.toBe(personColor('', 'p2'))
})
