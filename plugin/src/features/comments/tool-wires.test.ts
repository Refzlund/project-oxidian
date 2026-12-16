import { expect, test } from 'bun:test'

/*
	The comments' wires inside the drawing and sheet editors, read from their sources: those components are
	too big to mount here, and what each wire calls is graded where it lives (`bareKey` in
	`drawings/tools.test.ts`, the button in `components/comment-button.test.ts`, the hosts' `openPanel` in
	their own tests). These only catch a wire cut or crossed: a weak check, but a mount has no other.
*/

const source = (path: string) => Bun.file(new URL(path, import.meta.url)).text()
/** `text` with every run of whitespace as one space, so line breaks and indents don't matter. */
const flat = (text: string) => text.replace(/\s+/g, ' ')

test('a drawing hands Shift to `bareKey` and hides or shows comments on its answer: Shift+C never picks the Comment tool', async () => {
	const drawing = flat(await source('../drawings/Drawing.svelte'))
	expect(drawing).toContain('const action = bareKey(key, e.shiftKey, shownHostTools, hiddenTools, commenting)')
	expect(drawing).toContain("if (action?.kind === 'toggle-comments') host.comments?.toggle() else if (action) pickTool(action.tool)")
})

test("a drawing's tool bar has the \"Add comment\" button where comments are offered: it picks the Comment tool, and its right-click opens the panel", async () => {
	const drawing = flat(await source('../drawings/Drawing.svelte'))
	const button = drawing.match(/\{#if commenting && !readOnly\}(?:(?!\{\/if\}).)*?<CommentButton (.*?)\/>/)?.[1] ?? ''
	expect(button).toContain("onadd={() => pickTool(tool === 'comment' ? 'select' : 'comment')}")
	expect(button).toContain('onpanel={() => host.comments?.openPanel()}')
})

test('a sheet\'s comments bar has the "Add comment" button: it picks the Comment tool, and its right-click opens the panel', async () => {
	const sheet = flat(await source('../sheets/Sheet.svelte'))
	const button = sheet.match(/\{#if session\.commenting\}.*?<CommentButton (.*?)\/>/)?.[1] ?? ''
	expect(button).toContain('onadd={() => (session.commentTool ? input.cancelComment() : (session.commentTool = true))}')
	expect(button).toContain('onpanel={() => comments.openPanel()}')
})
