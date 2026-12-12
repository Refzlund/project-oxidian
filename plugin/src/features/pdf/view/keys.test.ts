import { expect, test } from 'bun:test'
import { registerShortcuts } from '../../drawings/session.svelte'
import { pdfKeys } from './keys'

/** The drawing editor's tool keys, read from its `tools` list. */
async function toolKeys(): Promise<string[]> {
	const source = await Bun.file(new URL('../../drawings/Drawing.svelte', import.meta.url)).text()
	const list = /const tools: [^=]*= \[([\s\S]*?)\n\t\]/.exec(source)?.[1] ?? ''
	return [...list.matchAll(/key: '([^']+)'/g)].map((m) => m[1].toLowerCase())
}

/** The Ctrl/Cmd keys `registerShortcuts` gives the editor, as `modifiers+key`. */
function shortcutKeys(): string[] {
	const taken: string[] = []
	const scope = { register: (modifiers: string[], key: string) => void taken.push(`${[...modifiers].sort().join('+')}+${key.toLowerCase()}`) }
	registerShortcuts(scope as never, { handleShortcut: null } as never)
	return taken
}

test("the editor's keys are where the test looks for them", async () => {
	// A list read wrongly would make the checks below pass on nothing.
	const tools = await toolKeys()
	expect(tools).toContain('v')
	expect(tools).toContain('p')
	expect(tools.length).toBeGreaterThan(10)
	expect(shortcutKeys()).toContain('Mod+z')
})

test("no PDF key takes one of the drawing editor's", async () => {
	const tools = new Set(await toolKeys())
	const shortcuts = new Set(shortcutKeys())
	for (const { modifiers, key, does } of pdfKeys) {
		const combo = `${[...modifiers].sort().join('+')}+${key}`
		expect({ does, clash: modifiers.length ? shortcuts.has(combo) : tools.has(key) }).toEqual({ does, clash: false })
	}
})
