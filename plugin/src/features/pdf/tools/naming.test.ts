import { describe, expect, test } from 'bun:test'
import { availablePath, derivedBase, extractBase, pageImageBase, pathParts, safeFileName, splitPartBase } from './naming'

describe('output names', () => {
	test('a tool’s output is named after its input and the tool, numbered as Obsidian numbers copies when taken', () => {
		const taken = new Set(['Papers/Paper (compressed).pdf', 'Papers/Paper (compressed) 1.pdf'])
		const exists = (path: string) => taken.has(path)
		expect(availablePath('Papers', derivedBase('Paper', 'compressed'), 'pdf', () => false)).toBe('Papers/Paper (compressed).pdf')
		expect(availablePath('Papers', derivedBase('Paper', 'compressed'), 'pdf', exists)).toBe('Papers/Paper (compressed) 2.pdf')
		expect(availablePath('', 'Paper', 'pdf', (path) => path === 'Paper.pdf')).toBe('Paper 1.pdf')
	})

	test('a folder name has no extension', () => {
		expect(availablePath('Papers', 'Paper (pages)', '', (path) => path === 'Papers/Paper (pages)')).toBe('Papers/Paper (pages) 1')
	})

	test('characters Obsidian refuses become dashes, and an empty name stays usable', () => {
		expect(safeFileName('Chapter 1: Methods / Results?')).toBe('Chapter 1- Methods - Results-')
		expect(safeFileName('  ..hidden. ')).toBe('hidden')
		expect(safeFileName('[[#^]]')).toBe('------')
		expect(safeFileName('\u0001')).toBe('Untitled')
	})

	test('page pictures sort in page order (numbers padded to the page count)', () => {
		expect(pageImageBase('Paper', 3, 9)).toBe('Paper p3')
		expect(pageImageBase('Paper', 3, 120)).toBe('Paper p003')
	})

	test('split parts are named by their heading, else their number', () => {
		expect(splitPartBase('Book', 2)).toBe('Book (part 2)')
		expect(splitPartBase('Book', 2, ' Methods: part 1 ')).toBe('Book - Methods- part 1')
		expect(splitPartBase('Book', 3, '   ')).toBe('Book (part 3)')
	})

	test('a path splits into folder, base and extension', () => {
		expect(pathParts('Papers/Sub/Paper.v2.pdf')).toEqual({ folder: 'Papers/Sub', base: 'Paper.v2', extension: 'pdf' })
		expect(pathParts('Paper')).toEqual({ folder: '', base: 'Paper', extension: '' })
		expect(pathParts('.hidden')).toEqual({ folder: '', base: '.hidden', extension: '' })
	})

	test('extracted pages are named by the pages they hold', () => {
		expect(extractBase('Paper', [3])).toBe('Paper (page 3)')
		expect(extractBase('Paper', [2, 3, 4, 5, 9])).toBe('Paper (pages 2–5 and 9)')
	})
})
