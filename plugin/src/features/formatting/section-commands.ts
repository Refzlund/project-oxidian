/*
	──────────────────────────────
	   The formatting section in Obsidian
	──────────────────────────────
	The Obsidian side of `marks.ts`: marks in Reading view (and embeds, hover previews, PDF export), the
	commands that move older formatting into the section, and removing marks that have no style.

	→ GOTCHA: Reading view re-renders only the sections of a note that changed, so a rule changed at the end
	  of the note restyles nothing by itself. `restyleNote` does it from `metadataCache`'s `changed` event,
	  which carries the note's new text.
*/
import type { EditorView } from '@codemirror/view'
import { Notice, type App, type TFile, type MarkdownPostProcessorContext, type Menu } from 'obsidian'
import type OxidianPlugin from '../../main'
import { whileWorking } from '../../shared/held-work'
import { confirmChoice } from '../sheets/confirm-modal'
import type { TextStyle } from './extended'
import { convertToMarks, findSection, stringLines, type Conversion } from './marks'
import { stopWatchingTables } from './cell-render'
import { allowMarkTags, renderedMarks, styleRenderedMarks, type Purifier } from './reading-view'
import { knownStyles, sectionField } from './section-state'
import { formattingOf } from './spans'
import { ownEdit } from './live-preview'
import { convertEvent, ownRulesEditor } from './format-section'
import { hasDrawingFlag } from '../drawings/format'

/** A note's rules by number, read from its text. */
function rulesOf(text: string): Map<number, TextStyle> {
	const section = findSection(stringLines(text))
	return new Map([...(section?.rules ?? [])].map(([id, rule]) => [id, rule.style]))
}

/** Marks rendered from each note carry its path here, so they can be restyled when its rules change. */
const sourceAttribute = 'data-oxidian-source'
/** Marks styled from the rules of the text they were rendered from (a drawing's text box), not their note's. */
const ownRulesAttribute = 'data-oxidian-own-rules'

/**
 * Styles the marks rendered from `markdown` into `root` by that text's own rules: a drawing's text box keeps
 * its rules at the end of its own Markdown, which the drawing note's rules know nothing of. From then on
 * restyling the note leaves those marks alone.
 */
export function styleMarksByOwnRules(root: HTMLElement, markdown: string) {
	const marks = outsideEmbeds(renderedMarks(root), root)
	if (!marks.length) return
	for (const mark of marks) mark.setAttribute(ownRulesAttribute, '')
	const rules = rulesOf(markdown)
	styleRenderedMarks(marks, (id) => rules.get(id))
}

/**
 * Styles `marks` by their drawing text box's own rules when `el` is inside that box's editor: Obsidian
 * renders a table being edited there as it renders a note's, by the note's rules. Says whether it styled
 * them now; an `el` not in the page yet (as Obsidian renders) is checked again for a few frames, and its
 * marks restyled if it turns out to be in a drawing.
 */
export function whenInDrawing(el: HTMLElement, marks: readonly HTMLElement[], waited = 0): boolean {
	if (!el.isConnected) {
		if (waited < 10) (el.ownerDocument.defaultView ?? window).requestAnimationFrame(() => whenInDrawing(el, marks, waited + 1))
		return false
	}
	const editor = ownRulesEditor(el)
	if (!editor) return false
	// (A note embedded in the box keeps its own note's rules.)
	const embed = el.closest(embedSelector)
	if (embed && editor.dom.contains(embed)) return false
	const own = outsideEmbeds(marks, el)
	for (const mark of own) mark.setAttribute(ownRulesAttribute, '')
	const rules = knownStyles(editor.state)
	styleRenderedMarks(own, (id) => rules.get(id))
	// (Marks inside an embed are styled when the embed is rendered, by its note's rules.)
	return true
}

/** Where Obsidian shows another note inside rendered Markdown (`![[Note]]`): its marks are that note's. */
const embedSelector = '.internal-embed, .markdown-embed'

/** The marks not inside a note embedded within `root`. */
const outsideEmbeds = (marks: readonly HTMLElement[], root: Element) =>
	marks.filter((mark) => {
		const embed = mark.closest(embedSelector)
		return !embed || !root.contains(embed)
	})

/** Where a drawing's text box is rendered when not being edited (`drawings/text.ts`), in the page or not yet. */
const boxRenderSelector = '.oxidian-drawing-md-inner'

/** Whether `path` is a drawing note (whose text boxes keep their tables' rules in their own text). */
function isDrawingNote(app: App, path: string): boolean {
	const file = app.vault.getFileByPath(path)
	return !!file && hasDrawingFlag(app.metadataCache.getFileCache(file)?.frontmatter)
}

/** The marks styled by their note's rules (not by their own text's: see `styleMarksByOwnRules`). */
const byNote = (marks: readonly HTMLElement[]) => marks.filter((mark) => !mark.hasAttribute(ownRulesAttribute))

/**
 * Marks in rendered Markdown: lets `<o-N>` through Obsidian's sanitiser, styles them from their note's
 * section as they're rendered, and restyles them when the note's rules change.
 */
export function registerRenderedMarks(plugin: OxidianPlugin, enabled: () => boolean) {
	const purifier = (window as unknown as { DOMPurify?: Purifier }).DOMPurify
	if (purifier?.addHook) plugin.register(allowMarkTags(purifier))
	else console.error('[Oxidian] Formatting: Obsidian’s HTML sanitiser wasn’t found, so marks (<o-1>) won’t be styled in Reading view.')
	// (Its watchers would otherwise keep putting cells' looks back after the plugin is gone.)
	plugin.register(stopWatchingTables)

	/** Each note's rules, as last read. */
	const rules = new Map<string, Map<number, TextStyle>>()

	plugin.registerMarkdownPostProcessor((el: HTMLElement, ctx: MarkdownPostProcessorContext) => {
		if (!enabled()) return
		const marks = renderedMarks(el)
		if (!marks.length) return
		const path = ctx.sourcePath
		for (const mark of marks) mark.setAttribute(sourceAttribute, path)
		// The note's open editor knows its rules before the file is saved (a table pasted just now renders
		// at once, its rules not yet on disk); otherwise the text the section info carries.
		const live = editorRules(plugin.app, path)
		// (Not from a drawing's text box, in a drawing note or a drawing shown in a note: its section info is the
		// box's text, whose rules aren't the note's.)
		const fromBox = !!el.closest(boxRenderSelector) || isDrawingNote(plugin.app, path)
		const text = live || fromBox ? undefined : ctx.getSectionInfo(el)?.text
		if (live) rules.set(path, new Map(live))
		else if (text !== undefined) rules.set(path, rulesOf(text))
		const known = rules.get(path)
		// (In a drawing text box's editor, its own rules win: see `whenInDrawing`.)
		if (whenInDrawing(el, marks)) return
		if (known) {
			styleRenderedMarks(marks, (id) => known.get(id))
			return
		}
		// (No section info, e.g. an embed: the note is read, and its marks styled once it's in.)
		const file = plugin.app.vault.getFileByPath(path)
		if (!file) return
		void plugin.app.vault.cachedRead(file).then((content) => {
			const read = rulesOf(content)
			rules.set(path, read)
			// (Not marks a drawing has styled by their text box's own rules meanwhile.)
			styleRenderedMarks(byNote(marks), (id) => read.get(id))
		})
	})

	plugin.registerEvent(
		plugin.app.metadataCache.on('changed', (file, data) => {
			if (!rules.has(file.path)) return
			const next = rulesOf(data)
			const old = rules.get(file.path)!
			const same = old.size === next.size && [...next].every(([id, style]) => JSON.stringify(old.get(id)) === JSON.stringify(style))
			rules.set(file.path, next)
			if (!same && enabled()) restyleNote(plugin.app, file.path, next)
		})
	)
	plugin.registerEvent(plugin.app.vault.on('rename', (file, oldPath) => rules.delete(oldPath)))
}

/** The rules of `path` as an open editor of it knows them (saved or not), or null when none has it open. */
function editorRules(app: App, path: string): ReadonlyMap<number, TextStyle> | null {
	for (const leaf of app.workspace.getLeavesOfType('markdown')) {
		const view = leaf.view as { file?: TFile | null; editor?: { cm?: EditorView } }
		const cm = view.file?.path === path ? view.editor?.cm : undefined
		if (cm) return knownStyles(cm.state)
	}
	return null
}

/** Restyles every rendered mark from `path`, in every window. */
function restyleNote(app: App, path: string, rules: Map<number, TextStyle>) {
	const docs = new Set<Document>([document])
	app.workspace.iterateAllLeaves((leaf) => docs.add(leaf.view.containerEl.ownerDocument))
	for (const doc of docs) {
		const marks = [...doc.querySelectorAll<HTMLElement>(`[${sourceAttribute}="${CSS.escape(path)}"]`)]
		styleRenderedMarks(byNote(marks), (id) => rules.get(id))
	}
}

/*
	──────────────────────────────
	   Moving older formatting into the section
	──────────────────────────────
*/

/**
 * Converts the note open in `view`, as one undoable edit of only the lines that change (so the cursor and
 * folds stay where they are). Says how many stretches became marks, and whether the note couldn't be converted
 * because it ends inside an unclosed block.
 */
export function convertOpenNote(view: EditorView): Pick<Conversion, 'converted' | 'unclosedBlock'> {
	const { doc } = view.state
	const text = doc.toString()
	const result = convertToMarks(text)
	if (!result.converted) return { converted: 0, unclosedBlock: result.unclosedBlock }
	const before = stringLines(text)
	const after = stringLines(result.text)
	const section = findSection(before)
	// The body keeps its lines; only the section (or the note's end) is rewritten as a whole.
	const tailLine = section ? doc.lineAt(section.hideFrom).number + 1 : before.lines + 1
	const changes: { from: number; to: number; insert: string }[] = []
	for (let n = 1; n < tailLine && n <= before.lines; n++) {
		const old = before.line(n)
		const next = after.line(n).text
		if (old.text !== next) changes.push({ from: old.from, to: old.from + old.text.length, insert: next })
	}
	const oldTail = tailLine <= before.lines ? before.line(tailLine).from - 1 : text.length
	const newTail = tailLine <= after.lines ? after.line(tailLine).from - 1 : result.text.length
	if (text.slice(oldTail) !== result.text.slice(newTail)) changes.push({ from: oldTail, to: text.length, insert: result.text.slice(newTail) })
	// (Its own event: the hidden section is rewritten on purpose here, which edits a person makes can't do.)
	view.dispatch({ changes, userEvent: convertEvent, scrollIntoView: false })
	return { converted: result.converted }
}

/**
 * Converts notes on disk, after saying how many notes and stretches will change and asking. Notes open in an
 * editor are converted there instead, so the change can be undone and isn't overwritten by the editor.
 */
export async function convertNotes(plugin: OxidianPlugin, files: TFile[], openEditor: (file: TFile) => EditorView | null) {
	const { vault } = plugin.app
	const plan: { file: TFile; count: number }[] = []
	const blocked: TFile[] = []
	for (const file of files) {
		const result = convertToMarks(await vault.cachedRead(file))
		if (result.unclosedBlock) blocked.push(file)
		if (result.converted) plan.push({ file, count: result.converted })
	}
	if (blocked.length) {
		const names = blocked.slice(0, 5).map((f) => `“${f.basename}”`).join(', ') + (blocked.length > 5 ? ` and ${blocked.length - 5} more` : '')
		new Notice(`Left as they are: ${names}. ${blocked.length === 1 ? 'It ends' : 'They end'} inside an unclosed code or maths block; close it, then move the formatting again.`, 10000)
	}
	if (!plan.length) {
		if (blocked.length) return
		new Notice('Nothing to move: no text colours, underlines or highlights written the older way.')
		return
	}
	const stretches = plan.reduce((sum, p) => sum + p.count, 0)
	const notes = plan.length === 1 ? `“${plan[0].file.basename}”` : `${plan.length} notes`
	const ok = await confirmChoice(plugin.app, {
		title: 'Move formatting to the formatting section?',
		message: `${stretches} text colour${stretches === 1 ? '' : 's'}, underline${stretches === 1 ? '' : 's'} or highlight${stretches === 1 ? '' : 's'} in ${notes} will be rewritten as marks (<o-1>…</o-1>), with their looks in a section at the end of each note. Bold, italic and other Markdown stay as they are.`,
		confirm: 'Move formatting'
	})
	if (!ok) return
	let done = 0
	const move = async () => {
		for (const { file } of plan) {
			const editor = openEditor(file)
			if (editor) done += convertOpenNote(editor).converted
			else {
				await vault.process(file, (text) => {
					const result = convertToMarks(text)
					done += result.converted
					return result.text
				})
			}
		}
	}
	await whileWorking('formatting being moved', move)
	new Notice(`Moved ${done} piece${done === 1 ? '' : 's'} of formatting into the formatting section.`)
}

/*
	──────────────────────────────
	   Marks without a style
	──────────────────────────────
*/

/** Marks in the note whose number has no rule in its section (copied from another note, or the rule went). */
export function unstyledMarks(view: EditorView): { from: number; openTo: number; closeFrom: number; to: number }[] {
	const { state } = view
	const section = state.field(sectionField, false)
	const known = knownStyles(state)
	const end = section ? section.hideFrom : state.doc.length
	return formattingOf(state, 0, end).styled.filter((s) => {
		const id = (s as { id?: number }).id
		return id !== undefined && !known.has(id) && s.to <= end
	})
}

/** Removes the tags of marks without a style (their text stays). */
export function removeUnstyledMarks(view: EditorView): number {
	const marks = unstyledMarks(view)
	if (!marks.length) return 0
	const changes = marks.flatMap((m) => [
		{ from: m.from, to: m.openTo },
		{ from: m.closeFrom, to: m.to }
	])
	view.dispatch({ changes, annotations: ownEdit })
	return marks.length
}

/** The note menu's item for marks without a style, when the note has any. */
export function addUnstyledItem(menu: Menu, view: EditorView) {
	const count = unstyledMarks(view).length
	if (!count) return
	menu.addItem((item) =>
		item
			.setSection('action')
			.setTitle(`Remove ${count} mark${count === 1 ? '' : 's'} without a style`)
			.setIcon('eraser')
			.onClick(() => {
				const removed = removeUnstyledMarks(view)
				new Notice(`Removed ${removed} mark${removed === 1 ? '' : 's'} without a style; their text is kept.`)
			})
	)
}
