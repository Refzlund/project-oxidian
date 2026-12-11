import { expect, test } from 'bun:test'
import { registerEmbedHandler } from './embeds'

/** A plugin whose app has Obsidian's embed registry, with a markdown creator that records its calls. */
function fakePlugin() {
	const calls: unknown[] = []
	const embedByExtension: Record<string, (ctx: unknown, file: unknown, subpath: string) => unknown> = {
		md: (_ctx, file) => {
			calls.push(file)
			return 'obsidian'
		}
	}
	const plugin = { app: { embedRegistry: { embedByExtension } }, register: () => {} }
	return { plugin, calls, md: () => embedByExtension.md }
}

test('an embed asked for without a file goes to Obsidian, never to our matchers (they read the file)', () => {
	const { plugin, calls, md } = fakePlugin()
	registerEmbedHandler(plugin as never, { matches: (file) => file.extension === 'md', create: () => 'ours' }, 'Test')
	// (Obsidian's drawings code asks this way for its editor class.)
	expect(md()({ containerEl: {} }, null, '')).toBe('obsidian')
	expect(calls).toEqual([null])
	expect(md()({ containerEl: {} }, { extension: 'md' }, '')).toBe('ours')
})
