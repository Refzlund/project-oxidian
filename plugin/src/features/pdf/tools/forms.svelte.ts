/*
	──────────────────────────────
	   The form tools' fields
	──────────────────────────────
	Each form dialog's fields as live state, with what they read as (`options.ts`) derived from them, so
	a dialog component only binds fields and shows `read.error`. One class per tool; the organise, crop
	and scan screens have their own state modules.
*/

import type { PageNumber } from '../core/types'
import type { Preset } from '../write/compress'
import type { PageChoice, Position, SplitPlan } from '../write/pages'
import { readLanguages } from '../ocr/assets'
import type { InputPdf } from './session.svelte'
import { dpiLimits, parsePages, parseRangeList, readDpi, readNewPassword, readNumberFields, readWatermarkFields, readWhole, type Read } from './options'

/** Which pages a tool applies to, as the page-choice field holds it. */
export class PagesField {
	choice = $state<'all' | 'odd' | 'even' | 'list'>('all')
	list = $state('')

	constructor(private readonly count: () => number) {}

	/** The pages chosen, for writers that take a `PageChoice`. */
	read = $derived.by((): Read<PageChoice> => {
		if (this.choice !== 'list') return { value: this.choice }
		return parsePages(this.list, this.count())
	})
}

/** *Rotate pages*. */
export class RotateForm {
	pages: PagesField
	by = $state<'90' | '180' | '270'>('90')

	constructor(count: () => number) {
		this.pages = new PagesField(count)
	}
}

/** The page choice as a list of pages. */
export function pagesOf(choice: PageChoice, count: number): PageNumber[] {
	const all = Array.from({ length: count }, (_, i) => i + 1)
	if (choice === 'all') return all
	if (choice === 'odd') return all.filter((p) => p % 2 === 1)
	if (choice === 'even') return all.filter((p) => p % 2 === 0)
	return choice
}

/** *Page numbers*. */
export class NumbersForm {
	position = $state<Position>('bottom-center')
	format = $state<'number' | 'page-of' | 'roman'>('number')
	from = $state('1')
	firstNumber = $state('1')
	fontSize = $state('10')
	margin = $state('28')

	constructor(private readonly count: () => number) {}

	read = $derived.by(() => readNumberFields({ from: this.from, firstNumber: this.firstNumber, fontSize: this.fontSize, margin: this.margin, format: this.format }, this.count()))
}

/** *Watermark*. */
export class WatermarkForm {
	kind = $state<'text' | 'image'>('text')
	text = $state('CONFIDENTIAL')
	image = $state<{ name: string; bytes: Uint8Array } | null>(null)
	/** The picture's width on the page, in points. */
	imageWidth = $state('200')
	fontSize = $state('48')
	opacity = $state(30)
	angle = $state('45')
	layout = $state<Position | 'tiled'>('center')
	layer = $state<'over' | 'under'>('over')
	color = $state('#888888')
	pages: PagesField

	constructor(count: () => number) {
		this.pages = new PagesField(count)
	}

	read = $derived.by((): Read<{ text?: string; image?: Uint8Array; fontSize: number; opacity: number; angle: number; width: number; pages: PageChoice }> => {
		const fields = readWatermarkFields({ kind: this.kind, text: this.text, image: this.image?.bytes, fontSize: this.fontSize, opacity: this.opacity, angle: this.angle })
		if (fields.error !== undefined) return fields
		const width = this.kind === 'image' ? readWhole(this.imageWidth, 'The picture’s width', 10, 2000) : { value: 0 }
		if (width.error !== undefined) return width
		const pages = this.pages.read
		if (pages.error !== undefined) return pages
		return { value: { ...fields.value, width: width.value, pages: pages.value } }
	})
}

/** *Password*: add one, or remove the known one. */
export class PasswordForm {
	mode = $state<'add' | 'remove'>('add')
	password = $state('')
	repeat = $state('')
	owner = $state('')
	ownerRepeat = $state('')
	printing = $state(true)
	copying = $state(true)
	modifying = $state(true)
	annotating = $state(true)

	read = $derived.by((): Read<{ userPassword: string; ownerPassword?: string }> => {
		const user = readNewPassword(this.password, this.repeat, true)
		if (user.error !== undefined) return user
		const owner = readNewPassword(this.owner, this.ownerRepeat, false)
		if (owner.error !== undefined) return { error: `Owner password: ${owner.error[0].toLowerCase()}${owner.error.slice(1)}` }
		if (owner.value !== undefined && owner.value === user.value) return { error: 'The owner password must differ from the open password, or the limits mean nothing.' }
		return { value: { userPassword: user.value!, ...(owner.value ? { ownerPassword: owner.value } : {}) } }
	})
}

/** *Compress*. */
export class CompressForm {
	preset = $state<Preset>('ebook')
}

/** *PDF to images*. */
export class ImagesForm {
	format = $state<'png' | 'jpeg'>('png')
	dpi = $state('150')
	pages = $state('')
	annotations = $state(true)

	constructor(private readonly count: () => number) {}

	read = $derived.by((): Read<{ dpi: number; pages: PageNumber[] }> => {
		const dpi = readDpi(this.dpi)
		if (dpi.error !== undefined) return dpi
		const pages = parsePages(this.pages, this.count())
		if (pages.error !== undefined) return pages
		return { value: { dpi: dpi.value, pages: pages.value } }
	})
}

/** The resolutions offered for page pictures, within `dpiLimits`. */
export const dpiChoices = [72, 150, 300, 600].filter((dpi) => dpi >= dpiLimits.min && dpi <= dpiLimits.max)

/** *Split*. */
export class SplitForm {
	kind = $state<'ranges' | 'every' | 'outline'>('every')
	ranges = $state('')
	every = $state('1')
	retire = $state(false)

	constructor(private readonly count: () => number) {}

	read = $derived.by((): Read<SplitPlan> => {
		if (this.kind === 'outline') return { value: { kind: 'outline' } }
		if (this.kind === 'every') {
			const size = readWhole(this.every, 'The number of pages', 1, Math.max(1, this.count()))
			return size.error !== undefined ? size : { value: { kind: 'every', size: size.value } }
		}
		const ranges = parseRangeList(this.ranges, this.count())
		return ranges.error !== undefined ? ranges : { value: { kind: 'ranges', ranges: ranges.value } }
	})
}

/** *PDF to Markdown*. */
export class MarkdownForm {
	pageLinks = $state(true)
	pictures = $state(true)
	highlights = $state(true)
	comments = $state(true)
	/** Read scanned pages' text (OCR) instead of taking each as a picture; offered only when OCR is available. */
	recognise = $state(true)
}

/** *Make searchable*. */
export class SearchableForm {
	pages = $state('')
	/** Tesseract codes, starting from the *Languages* setting. */
	languages = $state('')

	/**
	 * @param count - the PDF's page count
	 * @param languages - the *Languages* setting
	 */
	constructor(
		private readonly count: () => number,
		languages: string
	) {
		this.languages = languages
	}

	read = $derived.by((): Read<{ pages: PageNumber[]; languages: string[] }> => {
		const pages = parsePages(this.pages, this.count())
		if (pages.error !== undefined) return pages
		const languages = readLanguages(this.languages)
		if (languages.error !== undefined) return languages
		return { value: { pages: pages.value, languages: languages.value } }
	})
}

/**
 * Where a page number or a single watermark sits on a preview, as CSS for an absolutely placed label
 * inside the drawn page: the same nine positions the writer uses, `margin` from the shown edges.
 *
 * @param margin - in preview pixels
 */
export function overlayPlacement(position: Position, margin: number): Record<'top' | 'bottom' | 'left' | 'right' | 'transform', string> {
	const [vertical, horizontal] = position === 'center' ? ['middle', 'center'] : position.split('-')
	const css = { top: 'auto', bottom: 'auto', left: 'auto', right: 'auto', transform: '' }
	const shifts: string[] = []
	if (vertical === 'top') css.top = `${margin}px`
	else if (vertical === 'bottom') css.bottom = `${margin}px`
	else (css.top = '50%'), shifts.push('translateY(-50%)')
	if (horizontal === 'left') css.left = `${margin}px`
	else if (horizontal === 'right') css.right = `${margin}px`
	else (css.left = '50%'), shifts.push('translateX(-50%)')
	css.transform = shifts.join(' ')
	return css
}

/** The nine positions, as the position dropdowns list them. */
export const positionOptions: { value: Position; label: string }[] = [
	{ value: 'top-left', label: 'Top left' },
	{ value: 'top-center', label: 'Top centre' },
	{ value: 'top-right', label: 'Top right' },
	{ value: 'middle-left', label: 'Middle left' },
	{ value: 'center', label: 'Centre' },
	{ value: 'middle-right', label: 'Middle right' },
	{ value: 'bottom-left', label: 'Bottom left' },
	{ value: 'bottom-center', label: 'Bottom centre' },
	{ value: 'bottom-right', label: 'Bottom right' }
]

/** The page-choice dropdown's options. */
export const pageChoiceOptions = [
	{ value: 'all', label: 'All pages' },
	{ value: 'odd', label: 'Odd pages' },
	{ value: 'even', label: 'Even pages' },
	{ value: 'list', label: 'These pages…' }
] as const

/** One file in *Merge*, with the pages to take from it (empty: all, in order). */
export class MergeEntry {
	pages = $state('')

	constructor(readonly input: InputPdf) {}

	/** The pages to take, in the order typed (a page may be taken twice). */
	read = $derived.by(() => parsePages(this.pages, this.input.pages, true))
}

/** *Merge*. */
export class MergeForm {
	entries = $state<MergeEntry[]>([])
	name = $state('')
	retire = $state(false)

	/** Adds a file at the end; the merged file is named after the first one until a name is typed. */
	add(input: InputPdf): void {
		if (!this.entries.length && !this.name) this.name = `${input.file.basename} (merged)`
		this.entries = [...this.entries, new MergeEntry(input)]
	}

	remove(index: number): void {
		this.entries = this.entries.filter((_, i) => i !== index)
	}

	/** Moves a file one place up (-1) or down (+1). */
	move(index: number, by: -1 | 1): void {
		const to = index + by
		if (to < 0 || to >= this.entries.length) return
		const next = [...this.entries]
		;[next[index], next[to]] = [next[to], next[index]]
		this.entries = next
	}

	read = $derived.by((): Read<{ name: string; pages: PageNumber[][] }> => {
		if (this.entries.length < 2) return { error: 'Add at least two PDFs to merge.' }
		const name = this.name.trim()
		if (!name) return { error: 'Name the merged PDF.' }
		const pages: PageNumber[][] = []
		for (const entry of this.entries) {
			const read = entry.read
			if (read.error !== undefined) return { error: `${entry.input.file.name}: ${read.error}` }
			pages.push(read.value)
		}
		return { value: { name, pages } }
	})
}
