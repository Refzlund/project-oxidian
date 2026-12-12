import { describe, expect, test } from 'bun:test'
import { dropIndex, moveItem } from './reorder'

describe('moveItem', () => {
	test('moves an entry down and up', () => {
		expect(moveItem(['a', 'b', 'c', 'd'], 0, 2)).toEqual(['b', 'c', 'a', 'd'])
		expect(moveItem(['a', 'b', 'c', 'd'], 3, 0)).toEqual(['d', 'a', 'b', 'c'])
	})

	test('clamps the target and ignores a missing entry', () => {
		expect(moveItem(['a', 'b'], 0, 9)).toEqual(['b', 'a'])
		expect(moveItem(['a', 'b'], 5, 0)).toEqual(['a', 'b'])
	})

	test('leaves the old list alone', () => {
		const list = ['a', 'b']
		moveItem(list, 0, 1)
		expect(list).toEqual(['a', 'b'])
	})
})

describe('dropIndex', () => {
	const drop = (list: string[], from: number, over: number, lower: boolean) => moveItem(list, from, dropIndex(from, over, lower))

	test('upper half drops before the row, lower half after it', () => {
		expect(drop(['a', 'b', 'c', 'd'], 0, 2, false)).toEqual(['b', 'a', 'c', 'd'])
		expect(drop(['a', 'b', 'c', 'd'], 0, 2, true)).toEqual(['b', 'c', 'a', 'd'])
		expect(drop(['a', 'b', 'c', 'd'], 3, 1, false)).toEqual(['a', 'd', 'b', 'c'])
		expect(drop(['a', 'b', 'c', 'd'], 3, 1, true)).toEqual(['a', 'b', 'd', 'c'])
	})

	test('dropping next to itself changes nothing', () => {
		expect(drop(['a', 'b', 'c'], 1, 1, false)).toEqual(['a', 'b', 'c'])
		expect(drop(['a', 'b', 'c'], 1, 1, true)).toEqual(['a', 'b', 'c'])
		expect(drop(['a', 'b', 'c'], 1, 0, true)).toEqual(['a', 'b', 'c'])
		expect(drop(['a', 'b', 'c'], 1, 2, false)).toEqual(['a', 'b', 'c'])
	})
})
