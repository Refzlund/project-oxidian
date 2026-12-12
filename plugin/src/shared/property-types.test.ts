import { describe, expect, test } from 'bun:test'
import type { App } from 'obsidian'
import { retirePropertyType } from './property-types'

/** An app whose type list (types.json) holds `assigned`, recording each `setType`. */
function appWith(assigned: Record<string, { name: string; widget: string }>) {
	const set: [string, string][] = []
	const app = { metadataTypeManager: { assignedWidgets: assigned, setType: async (name: string, type: string) => void set.push([name, type]) } } as unknown as App
	return { app, set }
}

describe('retiring a property type', () => {
	test('moves only the properties still on it, keeping their own spelling', () => {
		const { app, set } = appWith({
			repeat: { name: 'Repeat', widget: 'oxidian-repeat' },
			'repeat pauses': { name: 'Repeat Pauses', widget: 'oxidian-pauses' },
			// The person chose Text themselves: left alone.
			reminders: { name: 'Reminders', widget: 'text' }
		})
		expect(retirePropertyType(app, 'oxidian-repeat', 'text')).toEqual(['Repeat'])
		expect(retirePropertyType(app, 'oxidian-reminders', 'multitext')).toEqual([])
		expect(set).toEqual([['Repeat', 'text']])
	})

	test("does nothing where Obsidian's type list isn't found", () => {
		expect(retirePropertyType({} as App, 'oxidian-repeat', 'text')).toEqual([])
	})
})
