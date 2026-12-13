import { describe, expect, test } from 'bun:test'
import { printCss } from './print'

/*
	How many sheets a print takes can only be seen by printing, which a test can't do: it was measured in
	Obsidian 1.15.1 (print.ts → GOTCHA). These tests pin the rules that measurement found necessary.
*/

/** The declarations of one rule in the print frame's CSS, by its selector. */
function rule(selector: string): string[] {
	const body = new RegExp(`(?:^|\\n)${selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} \\{([^}]*)\\}`).exec(printCss)?.[1] ?? ''
	return body
		.split(';')
		.map((part) => part.trim())
		.filter(Boolean)
}

describe('print frame', () => {
	test('each page picture fills the sheet both ways and keeps its shape, so a tall page never runs onto a second sheet', () => {
		expect(rule('img')).toEqual(expect.arrayContaining(['width: 100vw', 'height: 100vh', 'object-fit: contain']))
		expect(rule('img')).not.toContain('height: auto')
	})

	test('each page starts a sheet of its own, and the last leaves no blank sheet after it', () => {
		expect(rule('img')).toContain('break-after: page')
		expect(rule('img:last-child')).toEqual(['break-after: auto'])
		expect(rule('@page')).toEqual(['margin: 0'])
	})
})
