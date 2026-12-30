import { Component, FuzzySuggestModal, MarkdownRenderer, Modal, Notice, Setting, SuggestModal, TFile, type App, type FuzzyMatch } from 'obsidian'
import { isHeldEnter } from '../../shared/held-enter'
import { isWebAddress } from './web-embed'
import { withBlockId } from './embed'
import { holdsWhileOpen } from '../../shared/held-work'

/*
	──────────────────────────────
	   Asking what to put on it
	──────────────────────────────
	Obsidian's side of the canvas's embeds and inserts: drawing a vault embed, and asking for a note (or
	one of its headings or blocks) to embed, a web address, and Mermaid code to turn into shapes. Each
	question resolves to what was given, or null when dismissed.

	→ NOTE: picking a paragraph or list item that has no block id gives it one (` ^a1b2c3` at its end), as
	  Obsidian does when a block is linked; that is the only change these make to a note.
*/

/**
 * Draws a vault embed (`![[link]]`) into `el` as Obsidian draws it in a note: a note, a heading or block of
 * one, or a spreadsheet note's grid (Oxidian's own embed for sheets). Returns a function that removes it.
 * @param link - what goes inside `[[…]]`
 * @param sourcePath - the drawing's note, which the link is read from
 */
export function renderVaultEmbed(app: App, el: HTMLElement, link: string, sourcePath: string): () => void {
	const component = new Component()
	component.load()
	const target = el.createDiv({ cls: 'oxidian-drawing-embed-content markdown-rendered' })
	void MarkdownRenderer.render(app, `![[${link}]]`, target, sourcePath, component)
	return () => {
		component.unload()
		target.remove()
	}
}

/** Resolves once a modal has closed, with what it chose (Obsidian closes a picker before telling it what was chosen). */
function closing<T>(resolve: (value: T | null) => void, chosen: () => T | null): () => void {
	return () => window.setTimeout(() => resolve(chosen()))
}

/** A part of a note to embed: the whole note, a heading, or a block (with its id, or a place to add one). */
interface NotePart {
	/** What the list shows. */
	label: string
	/** What it is, shown dimmed. */
	kind: string
	/** The link's `#…` part ('' for the whole note). */
	subpath: string
	/** For a block without an id: the offset its id is written at, and how (`' ^id'` at a line's end, or on a line of its own). */
	addId?: { at: number; ownLine: boolean }
}

/** A random block id, as Obsidian makes them. */
const blockId = () => Math.random().toString(36).slice(2, 8)

/** The note's parts worth embedding, in reading order, after "the whole note". */
async function partsOf(app: App, file: TFile): Promise<NotePart[]> {
	const cache = app.metadataCache.getFileCache(file)
	const text = await app.vault.cachedRead(file)
	const parts: NotePart[] = [{ label: file.basename, kind: 'The whole note', subpath: '' }]
	const ids = new Map(Object.values(cache?.blocks ?? {}).map((b) => [b.position.start.line, b.id]))
	const ownLine = new Set(['table', 'code', 'callout', 'blockquote', 'math'])
	const shorten = (s: string) => (s.length > 90 ? `${s.slice(0, 88)}…` : s)

	for (const section of cache?.sections ?? []) {
		const { start, end } = section.position
		if (section.type === 'heading') {
			const heading = cache?.headings?.find((h) => h.position.start.line === start.line)
			if (heading) parts.push({ label: `${'#'.repeat(heading.level)} ${heading.heading}`, kind: 'Heading', subpath: `#${heading.heading}` })
			continue
		}
		if (section.type === 'list') {
			for (const item of cache?.listItems ?? []) {
				if (item.position.start.line < start.line || item.position.end.line > end.line) continue
				const line = text.slice(item.position.start.offset, item.position.end.offset)
				const id = ids.get(item.position.start.line) ?? /\s\^([\w-]+)\s*$/.exec(line)?.[1]
				const label = shorten(line.replace(/\s\^[\w-]+\s*$/, '').trim())
				parts.push(id ? { label, kind: 'List item', subpath: `#^${id}` } : { label, kind: 'List item', subpath: '', addId: { at: item.position.end.offset, ownLine: false } })
			}
			continue
		}
		if (section.type !== 'paragraph' && !ownLine.has(section.type)) continue
		const body = text.slice(start.offset, end.offset)
		const id = section.id ?? ids.get(start.line) ?? ids.get(end.line)
		const label = shorten(body.split('\n').find((l) => l.trim()) ?? '').replace(/\s\^[\w-]+\s*$/, '').trim()
		const kind = section.type === 'paragraph' ? 'Paragraph' : section.type[0].toUpperCase() + section.type.slice(1)
		parts.push(id ? { label, kind, subpath: `#^${id}` } : { label, kind, subpath: '', addId: { at: end.offset, ownLine: ownLine.has(section.type) } })
	}
	return parts
}

/** Gives a block its id in the note (unless the note changed under that place), returning the link's `#^id`. */
async function addBlockId(app: App, file: TFile, at: number, ownLine: boolean, expected: string): Promise<string | null> {
	const id = blockId()
	let written = false
	await app.vault.process(file, (text) => {
		// (Changed at all since it was read: the place may be wrong now, so nothing is written.)
		if (text !== expected) return text
		written = true
		return withBlockId(text, at, ownLine, id)
	})
	return written ? `#^${id}` : null
}

/**
 * Asks for a note, then which part of it to embed (the whole note, a heading or a block). What goes inside
 * `[[…]]`, written as this vault writes links from `sourcePath`; null when dismissed. A held Enter chooses nothing in either.
 */
export function pickEmbedTarget(app: App, sourcePath: string): Promise<string | null> {
	return new Promise((resolve) => {
		let file: TFile | null = null
		class NotePicker extends FuzzySuggestModal<TFile> {
			getItems() {
				return app.vault.getMarkdownFiles().filter((f) => f.path !== sourcePath)
			}
			getItemText(f: TFile) {
				return f.path
			}
			// (A held Enter chooses nothing: it may still be the one that opened this.)
			selectSuggestion(value: FuzzyMatch<TFile>, evt: MouseEvent | KeyboardEvent) {
				if (!isHeldEnter(evt)) super.selectSuggestion(value, evt)
			}
			onChooseItem(f: TFile) {
				file = f
			}
			onClose() {
				super.onClose()
				window.setTimeout(() => (file ? void pickPart(file) : resolve(null)))
			}
		}

		const pickPart = async (note: TFile) => {
			let parts: NotePart[]
			try {
				parts = await partsOf(app, note)
			} catch (error) {
				// (Reported, and the whole note offered by itself: it can still be embedded.)
				console.error(`[Oxidian] Drawings: could not read the parts of "${note.path}".`, error)
				parts = [{ label: note.basename, kind: 'The whole note', subpath: '' }]
			}
			let read: string
			try {
				read = await app.vault.cachedRead(note)
			} catch (error) {
				// (Reported; nothing is shown rather than the picker never answering.)
				console.error(`[Oxidian] Drawings: could not read "${note.path}".`, error)
				new Notice(`Couldn't read "${note.basename}".`)
				return resolve(null)
			}
			const link = app.metadataCache.fileToLinktext(note, sourcePath, true)
			let chosen: NotePart | null = null
			class PartPicker extends SuggestModal<NotePart> {
				getSuggestions(query: string) {
					const q = query.toLowerCase()
					return parts.filter((p) => !q || p.label.toLowerCase().includes(q) || p.kind.toLowerCase().includes(q))
				}
				renderSuggestion(part: NotePart, el: HTMLElement) {
					el.createDiv({ text: part.label })
					el.createEl('small', { text: part.kind, cls: 'suggestion-note' })
				}
				// (Nor here: it may still be the Enter that chose the note.)
				selectSuggestion(value: NotePart, evt: MouseEvent | KeyboardEvent) {
					if (!isHeldEnter(evt)) super.selectSuggestion(value, evt)
				}
				onChooseSuggestion(part: NotePart) {
					chosen = part
				}
				onClose() {
					super.onClose()
					window.setTimeout(async () => {
						if (!chosen) return resolve(null)
						if (!chosen.addId) return resolve(link + chosen.subpath)
						const subpath = await addBlockId(app, note, chosen.addId.at, chosen.addId.ownLine, read)
						if (!subpath) new Notice('The note changed while choosing; the whole note is shown instead.')
						resolve(link + (subpath ?? ''))
					})
				}
			}
			const picker = new PartPicker(app)
			picker.setPlaceholder(`What of “${note.basename}” to show: the whole note, a heading or a block`)
			picker.open()
		}

		const picker = new NotePicker(app)
		picker.setPlaceholder('Pick a note or spreadsheet to show on the drawing')
		picker.open()
	})
}

/**
 * Asks for a web address to show on the drawing; null when dismissed. Only http(s) addresses are taken.
 * @param initial - the address shown now, when changing an embed's (the dialog then says so)
 */
export function askWebAddress(app: App, initial = ''): Promise<string | null> {
	return new Promise((resolve) => {
		let chosen: string | null = null
		const modal = new Modal(app)
		modal.setTitle(initial ? 'Change the website or video' : 'Add a website or video')
		modal.contentEl.createEl('p', { text: 'Paste its address. YouTube, Vimeo, Pinterest pins, Spotify, Figma and other well-known sites show as their own players; other sites show if they allow it.', cls: 'setting-item-description' })
		let value = initial
		let input: HTMLInputElement | null = null
		const submit = () => {
			const url = value.trim().replace(/^<|>$/g, '')
			if (!isWebAddress(url)) {
				new Notice('That isn’t a web address (it should start with https://).')
				input?.focus()
				return
			}
			chosen = url
			modal.close()
		}
		new Setting(modal.contentEl).setName('Address').addText((text) => {
			input = text.inputEl
			text.setPlaceholder('https://www.youtube.com/watch?v=…').setValue(initial).onChange((v) => (value = v))
			text.inputEl.style.width = '100%'
			text.inputEl.addEventListener('keydown', (e) => {
				if (e.key === 'Enter' && !e.isComposing) {
					e.preventDefault()
					// (A held one doesn't answer: it may still be the Enter that opened this.)
					if (!e.repeat) submit()
				}
			})
		})
		new Setting(modal.contentEl).addButton((b) => b.setButtonText(initial ? 'Change' : 'Add').setCta().onClick(submit))
		modal.onClose = closing(resolve, () => chosen)
		holdsWhileOpen(modal, 'a web address being typed')
		modal.open()
		window.setTimeout(() => input?.select())
	})
}

/** Asks for Mermaid code to turn into shapes; null when dismissed. */
export function askMermaid(app: App, initial = ''): Promise<string | null> {
	return new Promise((resolve) => {
		let chosen: string | null = null
		const modal = new Modal(app)
		modal.setTitle('Add a Mermaid diagram')
		modal.contentEl.createEl('p', { text: 'Paste Mermaid code: a flowchart, sequence, class, state or ER diagram, a fishbone (Ishikawa), mind map, timeline, Gantt chart and more. It becomes shapes and arrows you can move and change.', cls: 'setting-item-description' })
		const area = modal.contentEl.createEl('textarea', { cls: 'oxidian-drawing-mermaid-input' })
		area.value = initial
		area.placeholder = 'flowchart TD\n  A[Start] --> B{Is it working?}\n  B -->|Yes| C[Good]\n  B -->|No| D[Fix it]'
		area.rows = 12
		area.spellcheck = false
		const submit = () => {
			if (!area.value.trim()) return
			chosen = area.value
			modal.close()
		}
		area.addEventListener('keydown', (e) => {
			// (Enter is a new line here; Ctrl/Cmd+Enter adds.)
			if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
				e.preventDefault()
				submit()
			}
		})
		new Setting(modal.contentEl).setDesc('Ctrl/Cmd + Enter adds it.').addButton((b) => b.setButtonText('Add').setCta().onClick(submit))
		modal.onClose = closing(resolve, () => chosen)
		holdsWhileOpen(modal, 'a diagram being written')
		modal.open()
		window.setTimeout(() => area.focus())
	})
}

/** How `askName` asks: its field's label, and whether an empty answer is one (removing what's named). */
export interface AskNameOptions {
	/** The field's label; "Name" when missing. */
	label?: string
	/** Whether a blank answer is taken (as ''), rather than ignored. */
	allowEmpty?: boolean
}

/**
 * Asks for a short name (a new brush's, an embed's caption), with `initial` filled in and selected; the
 * trimmed answer, or null when dismissed.
 */
export function askName(app: App, title: string, initial: string, options: AskNameOptions = {}): Promise<string | null> {
	return new Promise((resolve) => {
		let chosen: string | null = null
		const modal = new Modal(app)
		modal.setTitle(title)
		let value = initial
		let input: HTMLInputElement | null = null
		const submit = () => {
			if (!value.trim() && !options.allowEmpty) return
			chosen = value.trim()
			modal.close()
		}
		new Setting(modal.contentEl).setName(options.label ?? 'Name').addText((text) => {
			input = text.inputEl
			text.setValue(initial).onChange((v) => (value = v))
			text.inputEl.addEventListener('keydown', (e) => {
				if (e.key === 'Enter' && !e.isComposing) {
					e.preventDefault()
					// (A held one doesn't answer: it may still be the Enter that opened this.)
					if (!e.repeat) submit()
				}
			})
		})
		new Setting(modal.contentEl).addButton((b) => b.setButtonText('Save').setCta().onClick(submit))
		modal.onClose = closing(resolve, () => chosen)
		holdsWhileOpen(modal, 'a name being typed')
		modal.open()
		window.setTimeout(() => input?.select())
	})
}
