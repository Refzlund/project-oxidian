import { describe, expect, test } from 'bun:test'
import { parseReference } from './reference'
import { VariablesService } from './service'

/** A stand-in for the bits of Obsidian's `App` the service reads: two notes, one with saved variables. */
function fakeApp() {
	const report = { path: 'Report.md', extension: 'md' }
	const here = { path: 'Here.md', extension: 'md' }
	const frontmatter: Record<string, Record<string, unknown>> = {
		'Report.md': { variables: { $FY2025: 7 }, A6: 'a property' }
	}
	return {
		vault: { getFileByPath: (path: string) => (path === here.path ? here : path === report.path ? report : null) },
		metadataCache: {
			getFirstLinkpathDest: (name: string) => (name === 'Report' ? report : null),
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
