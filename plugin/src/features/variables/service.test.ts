import { describe, expect, test } from 'bun:test'
import { sameValue } from '../math/compare'
import { exact, quantity } from '../math/value'
import { parseReference } from './reference'
import { VariablesService } from './service'

/** A stand-in for the bits of Obsidian's `App` the service reads: three notes, two with saved variables (one of them with `variables exact`, spelt as a person might). */
function fakeApp() {
	const report = { path: 'Report.md', extension: 'md' }
	const here = { path: 'Here.md', extension: 'md' }
	const exactNote = { path: 'Exact.md', extension: 'md' }
	const frontmatter: Record<string, Record<string, unknown>> = {
		'Report.md': { variables: { $FY2025: 7 }, A6: 'a property' },
		'Exact.md': {
			variables: { $third: 0.333333333333, $dist: 5, $edited: 0.5, $old: '5 km' },
			'Variables Exact': { $third: '1/3', $dist: '5 km', $edited: '1/3' }
		}
	}
	return {
		vault: { getFileByPath: (path: string) => (path === here.path ? here : path === report.path ? report : null) },
		metadataCache: {
			getFirstLinkpathDest: (name: string) => (name === 'Report' ? report : name === 'Exact' ? exactNote : null),
			getFileCache: (file: { path: string }) => ({ frontmatter: frontmatter[file.path] })
		}
	}
}

describe('another note that is not a spreadsheet', () => {
	const service = new VariablesService(fakeApp() as never)
	service.cellReader = () => null
	const external = (raw: string) => service.contextFor('Here.md').external(parseReference(raw)!)

	test('a cell-shaped $name still reads its variable, as it did before cells existed', () => {
		expect(external('Report:$FY2025')).toEqual({ value: 7, from: 'Report.md' })
		expect(external('Report:\\$FY2025')).toEqual({ value: 7, from: 'Report.md' })
	})

	test('a cell-shaped name without $ reads the property', () => {
		expect(external('Report:A6')).toEqual({ value: 'a property', from: 'Report.md', property: 'A6' })
	})
})

describe('another note with `variables exact`', () => {
	const service = new VariablesService(fakeApp() as never)
	const external = (raw: string) => service.contextFor('Here.md').external(parseReference(raw)!)

	test('a variable with an exact entry that matches its plain one reads as the full value', () => {
		const third = external('Exact$third')
		expect(sameValue('value' in third && third.value, exact(1n, 3n))).toBe(true)
		const dist = external('Exact$dist')
		expect(sameValue('value' in dist && dist.value, quantity(5, 'km'))).toBe(true)
	})

	test('a `variables` entry edited by hand wins over its exact entry', () => {
		expect(external('Exact$edited')).toEqual({ value: 0.5, from: 'Exact.md' })
	})

	test('a variable without an exact entry (an old note) reads as before', () => {
		expect(external('Exact$old')).toEqual({ value: '5 km', from: 'Exact.md' })
		expect(external('Report$FY2025')).toEqual({ value: 7, from: 'Report.md' })
	})
})
