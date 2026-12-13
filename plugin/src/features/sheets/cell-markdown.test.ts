import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { Component, MarkdownRenderer, type App, type MarkdownPostProcessorContext } from 'obsidian'
import type OxidianPlugin from '../../main'
import { installDomGlobals } from '../../testing/obsidian-dom'
import { variablesReadingView } from '../variables/reading-view'
import { VariablesService } from '../variables/service'
import { renderCellMarkdown } from './cell-markdown'

/*
	A sheet's cell is drawn by Obsidian's `MarkdownRenderer.render`, which runs Reading view's post-processor on
	what it drew with no section and no text. Here that render is stood in for as Obsidian 1.15.1's static render
	does it (read in its code, never run): the Markdown drawn into the element given, then every post-processor
	on that element itself, `getSectionInfo` null and `containerEl` the element. So the cell goes through the
	real post-processor, as in the app.
*/

const trip = { path: 'Trip.md', extension: 'md', basename: 'Trip' }
// The note holds the sheet; its cells are in the block, which the note's scan skips as code.
const note = '---\nLocation: Oslo\n---\n```oxidian-sheet\n{"sheet":"s1","cell":"B2","input":"Hotel in {{Location}}"}\n```\n'
const app = {
	vault: { getFileByPath: (path: string) => (path === trip.path ? trip : null), cachedRead: async () => note },
	metadataCache: { getFirstLinkpathDest: () => null, getFileCache: () => ({ frontmatter: { Location: 'Oslo' } }) }
} as unknown as App
const on = { enabled: true, readingView: true, livePreview: true }
const plugin = { app, settings: { data: { variables: on, math: on } } } as unknown as OxidianPlugin
const postProcess = variablesReadingView(plugin, new VariablesService(app))

const standIn = MarkdownRenderer as unknown as { render?: unknown }
const before = standIn.render
beforeAll(() => {
	installDomGlobals()
	standIn.render = async (_app: App, markdown: string, el: HTMLElement, sourcePath: string) => {
		// (A paragraph's text, as Markdown shows it: a backslash before punctuation dropped.)
		el.createEl('p', { text: markdown.replace(/\\([!-/:-@[-`{-~])/g, '$1') })
		await postProcess(el, { sourcePath, getSectionInfo: () => null, containerEl: el, el } as unknown as MarkdownPostProcessorContext)
	}
})
afterAll(() => {
	standIn.render = before
})

describe("a sheet's cell draws its own {{…}} through Reading view's post-processor", () => {
	test("a {{…}} the cell writes shows the note's value; one it writes escaped (a PDF's words) stays text", async () => {
		const { el, done } = renderCellMarkdown(app, 'Hotel in {{Location}}, not \\{\\{Location}}', trip.path, new Component())
		await done
		expect(el.innerHTML).toBe('<p>Hotel in <span class="oxidian-ref oxidian-ref--property">Oslo</span>, not {{Location}}</p>')
	})

	test('a calculation in a cell stays text, as it always did there (its value is the sheet’s to work out)', async () => {
		const { el, done } = renderCellMarkdown(app, 'Sum {{=1+1}}', trip.path, new Component())
		await done
		expect(el.innerHTML).toBe('<p>Sum {{=1+1}}</p>')
	})
})
