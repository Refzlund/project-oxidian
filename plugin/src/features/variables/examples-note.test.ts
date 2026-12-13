import { describe, expect, test } from 'bun:test'
import { mathsExamples } from './examples-content'
import { defaultExamplesPath, examplesPath } from './examples-note'
import { scan } from './scan'

/* "Open maths examples" (`examples-note.ts`): where the note goes, and what it holds. */

describe('the place the examples go', () => {
	test('the vault’s root by default; a typed place gets `.md` and forward slashes', () => {
		expect(examplesPath(defaultExamplesPath)).toBe('Maths examples.md')
		expect(examplesPath(' Maths/Examples ')).toBe('Maths/Examples.md')
		expect(examplesPath('Maths\\Examples.MD')).toBe('Maths/Examples.MD')
		expect(examplesPath('/Examples')).toBe('Examples.md')
	})

	test('a place that names no note is refused', () => {
		expect(examplesPath('')).toBeNull()
		expect(examplesPath('Maths/')).toBeNull()
		expect(examplesPath('.md')).toBeNull()
	})
})

describe('the note', () => {
	test('is the showcase without its saved variables: no frontmatter, every section, live calculations', () => {
		expect(mathsExamples.startsWith('# Maths examples\n')).toBe(true)
		expect(mathsExamples).not.toContain('variables exact:')
		expect(mathsExamples).toContain('## 18. The maths editor')
		expect(mathsExamples).not.toContain('[[Math]]')
		const { queries, equations } = scan(mathsExamples)
		expect(queries.length).toBeGreaterThan(100)
		expect(equations.length).toBeGreaterThan(3)
	})
})
