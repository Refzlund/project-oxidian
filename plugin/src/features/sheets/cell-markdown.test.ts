import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { Component, MarkdownRenderer, type App, type MarkdownPostProcessorContext, type TFile } from 'obsidian'
import type OxidianPlugin from '../../main'
import { installDomGlobals } from '../../testing/obsidian-dom'
import { shownByMarkdown } from '../../testing/markdown-shown'
import { escapeQuoted } from '../pdf/core/markdown-escape'
import { variablesReadingView } from '../variables/reading-view'
import { VariablesService } from '../variables/service'
import type { SheetRangeReference } from './address'
import { renderCellMarkdown } from './cell-markdown'

/*
	A sheet's cell is drawn by Obsidian's `MarkdownRenderer.render`, which runs Reading view's post-processor on
	what it drew with no section. Here that render is stood in for as Obsidian 1.15.1's static render does it
	(read in its code, never run): the Markdown drawn into the element given, then every post-processor on that
	element itself, `getSectionInfo` null and `containerEl` the element. So the cell goes through the real
	post-processor, as in the app.
*/

const trip = { path: 'Trip.md', extension: 'md', basename: 'Trip' }
const budget = { path: 'Budget.md', extension: 'md', basename: 'Budget' }
// The note holds the sheet; its cells are in the block, which the note's scan skips as code.
const note = '---\nLocation: Oslo\n---\n$total = 5\n```oxidian-sheet\n{"sheet":"s1","cell":"B2","input":"Hotel in {{Location}}"}\n```\n'
const app = {
	vault: { getFileByPath: (path: string) => [trip, budget].find((f) => f.path === path) ?? null, cachedRead: async () => note },
	metadataCache: {
		getFirstLinkpathDest: (link: string) => (link === 'Budget' ? budget : null),
		getFileCache: () => ({ frontmatter: { Location: 'Oslo' } })
	}
} as unknown as App
const on = { enabled: true, readingView: true, livePreview: true, typesetAnswers: 'never' }
const plugin = { app, settings: { data: { variables: on, math: on } } } as unknown as OxidianPlugin
const service = new VariablesService(app)
// Budget's A6 holds 6.
service.cellReader = (file: TFile, _cells: SheetRangeReference) => (file.path === budget.path ? { value: 6 } : null)
const postProcess = variablesReadingView(plugin, service)

const standIn = MarkdownRenderer as unknown as { render?: unknown }
const before = standIn.render
beforeAll(() => {
	installDomGlobals()
	standIn.render = async (_app: App, markdown: string, el: HTMLElement, sourcePath: string) => {
		// (A paragraph's text, as Markdown shows it: backslash escapes and character references read.)
		el.createEl('p', { text: shownByMarkdown(markdown) })
		await postProcess(el, { sourcePath, getSectionInfo: () => null, containerEl: el, el } as unknown as MarkdownPostProcessorContext)
	}
})
afterAll(() => {
	standIn.render = before
})

/** The cell holding `text`, once drawn. */
async function drawn(text: string): Promise<HTMLElement> {
	const { el, done } = renderCellMarkdown(app, text, trip.path, new Component())
	await done
	return el
}

describe("a sheet's cell draws its own {{…}} through Reading view's post-processor", () => {
	test("a {{…}} the cell writes shows the note's value; one from a PDF's words (escaped) stays text", async () => {
		const el = await drawn(`Hotel in {{Location}}, not ${escapeQuoted('{{Location}}')}`)
		expect(el.innerHTML).toBe('<p>Hotel in <span class="oxidian-ref oxidian-ref--property">Oslo</span>, not \u200c{\u200c{Location}}</p>')
	})

	test("a PDF's {{…}} in a cell works out nothing: a value, a cell, a picture or a calculation", async () => {
		// Inert text shaped as the post-processor reads it (nothing here loads or works anything out).
		for (const words of ['{{$total}}', '{{Budget:A6}}', '{{$total|64}}', '{{=1+1}}']) {
			// The premise: as the cell would write them itself, the reference ones show a value.
			if (words !== '{{=1+1}}') expect((await drawn(words)).querySelector('.oxidian-ref')).not.toBeNull()
			const el = await drawn(escapeQuoted(words))
			expect(el.querySelector('.oxidian-ref, .oxidian-answer')).toBeNull()
			expect(el.textContent?.replaceAll('\u200c', '')).toBe(words)
		}
	})

	test('a calculation in a cell stays text, as it always did there (its value is the sheet’s to work out)', async () => {
		expect((await drawn('Sum {{=1+1}}')).innerHTML).toBe('<p>Sum {{=1+1}}</p>')
	})
})
