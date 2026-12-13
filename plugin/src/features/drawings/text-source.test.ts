import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { Component, MarkdownRenderer, type App, type MarkdownPostProcessorContext, type TFile } from 'obsidian'
import type OxidianPlugin from '../../main'
import type { SheetRangeReference } from '../sheets/address'
import { doc, installDomGlobals } from '../../testing/obsidian-dom'
import { shownByMarkdown } from '../../testing/markdown-shown'
import { escapeQuoted } from '../pdf/core/markdown-escape'
import { variablesReadingView } from '../variables/reading-view'
import { VariablesService } from '../variables/service'
import { renderDrawingText } from './text'

/*
	A text box on a PDF's page before its companion note exists: its note's path names no file yet, so Reading
	view's post-processor has no note text to pair the box's `{{…}}` with. Obsidian's static render stands in as
	1.15.1's does it (read in its code, never run): the Markdown drawn into the element given, then every
	post-processor on that element, `getSectionInfo` null and `containerEl` the element.
*/

const budget = { path: 'Budget.md', extension: 'md', basename: 'Budget' }
const app = {
	vault: { getFileByPath: (path: string) => (path === budget.path ? budget : null), cachedRead: async () => '' },
	metadataCache: { getFirstLinkpathDest: (link: string) => (link === 'Budget' ? budget : null), getFileCache: () => ({ frontmatter: {} }) }
} as unknown as App
const service = new VariablesService(app)
// Budget's A6 holds 6.
service.cellReader = (file: TFile, _cells: SheetRangeReference) => (file.path === budget.path ? { value: 6 } : null)
const on = { enabled: true, readingView: true, livePreview: true, typesetAnswers: 'never' }
const plugin = { app, settings: { data: { variables: on, math: on } } } as unknown as OxidianPlugin
const postProcess = variablesReadingView(plugin, service)

const standIn = MarkdownRenderer as unknown as { render?: unknown }
const before = standIn.render
// The test module's `Component` does nothing and has no `load`: given one for this file, taken back after.
const component = Component.prototype as unknown as { load?: () => void; unload?: () => void }
const had = { load: component.load, unload: component.unload }
beforeAll(() => {
	installDomGlobals()
	component.load ??= () => {}
	component.unload ??= () => {}
	standIn.render = async (_app: App, markdown: string, el: HTMLElement, sourcePath: string) => {
		el.createEl('p', { text: shownByMarkdown(markdown) })
		await postProcess(el, { sourcePath, getSectionInfo: () => null, containerEl: el, el } as unknown as MarkdownPostProcessorContext)
	}
})
afterAll(() => {
	standIn.render = before
	if (had.load) component.load = had.load
	else delete component.load
	if (had.unload) component.unload = had.unload
	else delete component.unload
})

describe("a PDF's text box before its companion note exists", () => {
	/** The box holding `text`, drawn with no values yet, its note a companion not created. */
	async function drawn(text: string): Promise<string> {
		const el = doc.createElement('div')
		renderDrawingText(app, plugin, service, el, text, 'a', 'Paper.pdf.annotations.md', null)
		await Bun.sleep(0)
		await Bun.sleep(0)
		return el.querySelector('.oxidian-drawing-md-inner')?.innerHTML ?? ''
	}

	test("a quote's escaped {{…}} (a PDF's words) stays text; one the box writes still shows its value", async () => {
		expect(await drawn(`See ${escapeQuoted('{{Budget:A6}}')}`)).toBe('<p>See \u200c{\u200c{Budget:A6}}</p>')
		expect(await drawn('See {{Budget:A6}}')).toBe('<p>See <span class="oxidian-ref oxidian-ref--property">6</span></p>')
	})

	test("a PDF's {{…}} works out nothing there: a value, a cell, a picture or a calculation", async () => {
		// Inert text shaped as the post-processor reads it (nothing here loads or works anything out).
		for (const words of ['{{$total}}', '{{Budget:A6}}', '{{$total|64}}', '{{=1+1}}']) {
			// The premise: as the box would write them itself, each is worked out (a value, or a note of what's missing).
			expect(await drawn(words)).toContain('oxidian-')
			const shown = await drawn(escapeQuoted(words))
			expect(shown).not.toContain('oxidian-')
			expect(shown.replaceAll('\u200c', '')).toBe(`<p>${words}</p>`)
		}
	})
})
