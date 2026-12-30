import emojiKeywords from 'emojilib'
import { type App, getIcon, getIconIds, Modal, setIcon } from 'obsidian'
import { emojiEntries, iconEntries, type IconEntry, type IconTab, isEmoji, recentFrom, searchIcons, withRecent } from './icon-search'
import { holdsWhileOpen } from '../../shared/held-work'

/*
	The icon picker of the Icon tool, as Notebook Navigator's: a search over emojis and Obsidian's icons,
	with tabs for one kind, and the recently used ones while nothing is typed. Recents are kept per vault,
	on this device (Obsidian's local storage), as Notebook Navigator keeps its own.
*/

const recentKey = 'oxidian-drawing-recent-icons'

const tabs: { tab: IconTab; label: string }[] = [
	{ tab: 'all', label: 'All' },
	{ tab: 'emoji', label: 'Emoji' },
	{ tab: 'icon', label: 'Icons' }
]

/** The emojis, built the first time the picker opens. */
let emojis: IconEntry[] | null = null
/**
 * Every icon. Obsidian's are listed again each time the picker opens: plugins add and remove theirs while
 * Obsidian runs (some load late, by Lazy Plugins), and there are only about 1,500.
 */
const catalogue = () => [...(emojis ??= emojiEntries(emojiKeywords)), ...iconEntries(getIconIds())]

/**
 * Draws an icon (an emoji or an Obsidian icon) into `el`. An icon no longer there (from a plugin since
 * turned off) shows as a question mark, so it can still be found and changed.
 */
export function drawIcon(el: HTMLElement, value: string) {
	el.empty()
	el.toggleClass('is-missing', false)
	// (An icon id first: they can look like anything.)
	const svg = getIcon(value)
	if (svg) {
		svg.addClass('svg-icon')
		el.appendChild(svg)
	} else if (isEmoji(value)) el.setText(value)
	else {
		el.toggleClass('is-missing', true)
		setIcon(el, 'lucide-circle-help')
	}
}

/** Asks for an icon or emoji; what's saved for it (see `icon-search.ts`), or null when dismissed. */
export function pickIcon(app: App): Promise<string | null> {
	return new Promise((resolve) => {
		let picked: string | null = null
		let tab: IconTab = 'all'
		let query = ''
		const recent = () => recentFrom(app.loadLocalStorage(recentKey))

		class IconPicker extends Modal {
			#grid!: HTMLElement
			#tabButtons: HTMLElement[] = []

			#entries: IconEntry[] = []

			onOpen() {
				holdsWhileOpen(this, 'an icon being picked')
				this.#entries = catalogue()
				this.modalEl.addClass('oxidian-icon-picker')
				this.setTitle('Add an icon')
				const tabRow = this.contentEl.createDiv({ cls: 'oxidian-icon-picker-tabs' })
				for (const t of tabs) {
					const button = tabRow.createEl('button', { text: t.label })
					button.addEventListener('click', () => {
						tab = t.tab
						this.#show()
						search.focus()
					})
					this.#tabButtons.push(button)
				}
				const search = this.contentEl.createEl('input', { type: 'search', cls: 'oxidian-icon-picker-search', attr: { placeholder: 'Search icons and emojis…', 'aria-label': 'Search icons and emojis' } })
				search.addEventListener('input', () => {
					query = search.value
					this.#show()
				})
				search.addEventListener('keydown', (e) => {
					// Enter takes the first one; Down goes into the list.
					const first = this.#grid.querySelector<HTMLElement>('.oxidian-icon-picker-item')
					if (e.isComposing) return
					if (e.key === 'Enter' && first) {
						e.preventDefault()
						// (A held one takes none: it may still be the Enter that opened this, or that chose a tab.)
						if (!e.repeat) first.click()
					} else if (e.key === 'ArrowDown' && first) {
						e.preventDefault()
						first.focus()
					}
				})
				this.#grid = this.contentEl.createDiv({ cls: 'oxidian-icon-picker-results' })
				this.#grid.addEventListener('keydown', (e) => this.#move(e, search))
				this.#show()
				window.setTimeout(() => search.focus())
			}

			/** Lists what matches, or the recent ones with nothing typed. */
			#show() {
				this.#tabButtons.forEach((b, i) => b.toggleClass('is-active', tabs[i].tab === tab))
				this.#grid.empty()
				if (!query.trim()) {
					const known = new Map(this.#entries.map((e) => [e.value, e]))
					const used = recent()
						.map((v) => known.get(v))
						.filter((e): e is IconEntry => !!e && (tab === 'all' || e.kind === tab))
					if (used.length) {
						this.#grid.createDiv({ cls: 'oxidian-icon-picker-heading', text: 'Recently used' })
						this.#items(used)
					}
					this.#grid.createDiv({ cls: 'oxidian-icon-picker-empty', text: 'Type to search icons and emojis' })
					return
				}
				const found = searchIcons(this.#entries, query, tab)
				if (found.length) this.#items(found)
				else this.#grid.createDiv({ cls: 'oxidian-icon-picker-empty', text: 'No icons found' })
			}

			#items(list: IconEntry[]) {
				const grid = this.#grid.createDiv({ cls: 'oxidian-icon-picker-grid', attr: { role: 'listbox', 'aria-label': 'Icons' } })
				for (const entry of list) {
					const item = grid.createEl('button', { cls: ['oxidian-icon-picker-item', `is-${entry.kind}`], attr: { 'aria-label': entry.name, role: 'option' } })
					drawIcon(item, entry.value)
					item.addEventListener('click', () => {
						picked = entry.value
						app.saveLocalStorage(recentKey, withRecent(recent(), entry.value))
						this.close()
					})
				}
			}

			/** Arrow keys move through the grid, row by row; Up from the first row goes back to the search. */
			#move(e: KeyboardEvent, search: HTMLInputElement) {
				const items = [...this.#grid.querySelectorAll<HTMLElement>('.oxidian-icon-picker-item')]
				const i = items.indexOf(e.target as HTMLElement)
				if (i < 0) return
				// (Counted on the first row: the last may be short.)
				const perRow = Math.max(1, items.filter((it) => it.offsetTop === items[0].offsetTop).length)
				const step = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -perRow, ArrowDown: perRow }[e.key]
				if (step === undefined) return
				e.preventDefault()
				const next = i + step
				if (next < 0) search.focus()
				else items[Math.min(next, items.length - 1)].focus()
			}

			onClose() {
				this.contentEl.empty()
				resolve(picked)
			}
		}
		new IconPicker(app).open()
	})
}
