import { expect, test } from 'bun:test'
import { registerShortcuts } from '../../drawings/session.svelte'
import { clashingKeys, tools } from '../../drawings/tools'
import { pdfKeys } from './keys'

/** The Ctrl/Cmd keys `registerShortcuts` gives the editor, as `modifiers+key`. */
function shortcutKeys(): string[] {
	const taken: string[] = []
	const scope = { register: (modifiers: string[], key: string) => void taken.push(`${[...modifiers].sort().join('+')}+${key.toLowerCase()}`) }
	registerShortcuts(scope as never, { handleShortcut: null } as never)
	return taken
}

test("the editor's keys are where the test looks for them", () => {
	// Lists read wrongly would make the checks below pass on nothing.
	expect(tools.map((t) => t.key)).toContain('v')
	expect(shortcutKeys()).toContain('Mod+z')
	expect(clashingKeys([{ id: 'probe', icon: '', label: 'Probe', key: 'p' }])).toEqual(['p'])
})

test("no bare PDF key picks one of the drawing editor's tools", () => {
	const bare = pdfKeys.filter((k) => !k.modifiers.length).map((k) => ({ id: k.does, icon: '', label: k.does, key: k.key }))
	expect(bare.length).toBeGreaterThan(0)
	expect(clashingKeys(bare)).toEqual([])
})

test("no Ctrl/Cmd PDF key takes one of the editor's shortcuts", () => {
	const shortcuts = new Set(shortcutKeys())
	for (const { modifiers, key, does } of pdfKeys.filter((k) => k.modifiers.length)) {
		expect({ does, clash: shortcuts.has(`${[...modifiers].sort().join('+')}+${key}`) }).toEqual({ does, clash: false })
	}
})
