import { expect, test } from 'bun:test'
import { linkText } from '../core/link'
import { pagesName, pagesTarget } from './pages-target'

test('one page links to it; pages next to each other make a range; others a list', () => {
	expect(linkText('Paper.pdf', pagesTarget([3]))).toBe('[[Paper.pdf#page=3]]')
	expect(linkText('Paper.pdf', pagesTarget([5, 3, 4]), undefined, { embed: true })).toBe('![[Paper.pdf#page=3-5]]')
	expect(linkText('Paper.pdf', pagesTarget([9, 3, 11, 5, 10]), undefined, { embed: true })).toBe('![[Paper.pdf#page=3,5,9-11]]')
	expect(pagesName([3])).toBe('page 3')
	expect(pagesName([4, 3, 5])).toBe('pages 3–5')
	expect(pagesName([3, 5])).toBe('2 pages')
})
