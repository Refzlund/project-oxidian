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

	test('a name from the PDF (an outline title) can’t carry line breaks, direction marks or any length', () => {
		// U+202E would show `Intro fdp.exe` reversed in the file explorer; U+0085 is a C1 line break.
		expect(splitPartBase('Paper', 2, 'Intro \u202Efdp.exe\u0085x')).toBe('Paper - Intro fdp.exe x')
		expect(safeFileName('a\nb\r\tc\u0000d\u2066e\u200F')).toBe('a b c de')
		// A 5,000-character title is cut, by characters, and to a size every file system takes.
		const long = splitPartBase('Paper', 2, 'x'.repeat(5000))
		expect([long.startsWith('Paper - xxx'), long.length <= 'Paper - '.length + 120]).toEqual([true, true])
		const wide = safeFileName('😀'.repeat(200))
		expect([new TextEncoder().encode(wide).length <= 200, wide.endsWith('😀')]).toEqual([true, true])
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
