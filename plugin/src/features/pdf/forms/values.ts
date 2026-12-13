import type { Annotation, Companion, FieldAnnotation } from '../core/types'

/*
	──────────────────────────────
	   Form fields and their values
	──────────────────────────────
	The PDF's own form fields are filled in place (design → The PDF's own links, forms and annotations): PDF.js
	draws each field as an HTML control, and what's typed is kept in the companion note as a `field` annotation
	per field name, never in the PDF (*Save a copy* writes it, `write/annotations.ts`). This file is the pure
	part: which widgets are fields, and how a stored value becomes what PDF.js shows and back.

	→ KEY: PDF.js keeps one entry per WIDGET (`annotationStorage`, by widget id); the companion keeps one value
	  per FIELD (by its full name). A radio group is several widgets, each storing only whether it's the one
	  checked; the field's value is the checked widget's `buttonValue`, which is what *Save a copy* selects.
	→ KEY: a check box keeps its STATE NAME (its `exportValue`, or `Off`), as a radio keeps its button's: check
	  boxes sharing one name may differ only in their on state (`married`: `/1` Yes, `/2` No), so a boolean
	  can't say which one is ticked. `true` (kept before 2026-12) still means "on", for every box of the field.
	→ NOTE: a field without a stored value shows the PDF's own (PDF.js's `fieldValue`).
*/

/** A value as the companion keeps it. */
export type FieldValue = FieldAnnotation['value']

/** What this reads of one widget annotation from PDF.js's `getAnnotations()`. */
export interface WidgetData {
	/** The widget's id (its object reference, `12R`), the key of PDF.js's storage. */
	id: string
	/** The annotation's kind: only `Widget`s are form fields. */
	subtype: string
	/** `Tx` text, `Btn` buttons, `Ch` choices, `Sig` signatures. */
	fieldType?: string
	/** The field's full name (`applicant.name`). */
	fieldName?: string
	/** The PDF's own value: text, a checkbox's or radio's state name, a choice's export value(s). */
	fieldValue?: unknown
	/** A `Btn` that is a check box. */
	checkBox?: boolean
	/** A `Btn` that is one button of a radio group (the group's widgets share its `fieldName`). */
	radioButton?: boolean
	/** A `Btn` that only does something when pressed: not filled in place. */
	pushButton?: boolean
	/** A checkbox's "on" state name. */
	exportValue?: string
	/** A radio button's own state name: the group's value when it's the one checked. */
	buttonValue?: string
	/** A `Ch` list that allows several options at once (its value is a list). */
	multiSelect?: boolean
	/** The PDF says the field can't be changed. */
	readOnly?: boolean
	/** The widget's rectangle in user space. */
	rect: number[]
}

/** The kinds of field filled in place. */
export type FieldKind = 'text' | 'checkbox' | 'radio' | 'choice'

/** A widget's kind of field, or null for anything not filled in place (push buttons, signatures, other annotations). */
export function fieldKind(widget: WidgetData): FieldKind | null {
	if (widget.subtype !== 'Widget' || !widget.fieldName) return null
	if (widget.fieldType === 'Tx') return 'text'
	if (widget.fieldType === 'Ch') return 'choice'
	if (widget.fieldType !== 'Btn' || widget.pushButton) return null
	if (widget.radioButton) return 'radio'
	return widget.checkBox ? 'checkbox' : null
}

/** The widgets of a page's annotations that are fields filled in place. */
export function formWidgets(annotations: readonly WidgetData[]): WidgetData[] {
	return annotations.filter((a) => fieldKind(a) !== null)
}

/**
 * The entry PDF.js's storage holds for a widget, showing a stored field value.
 *
 * → GOTCHA: a text field out of focus shows its `formattedValue`, else the text the PDF drew it with
 *   (`textContent`), not `value`: a stored text sets both, or the PDF's own text shows until it's clicked.
 */
export function storedFor(widget: WidgetData, value: FieldValue): { value: string | boolean | string[] | null; formattedValue?: string } {
	switch (fieldKind(widget)) {
		case 'checkbox':
			return { value: value === true || value === 'true' || (typeof value === 'string' && value === widget.exportValue) }
		case 'radio':
			return { value: String(value) === widget.buttonValue }
		case 'choice':
			if (widget.multiSelect) return { value: Array.isArray(value) ? value : [String(value)] }
			return { value: Array.isArray(value) ? (value[0] ?? null) : String(value) }
		default: {
			const text = Array.isArray(value) ? value.join(', ') : String(value)
			return { value: text, formattedValue: text }
		}
	}
}

/**
 * The field value a widget's storage entry means, after the person changed it.
 * @returns undefined when this widget doesn't say the field's value (a radio button that isn't the checked one)
 */
export function valueFrom(widget: WidgetData, stored: { value?: unknown } | null | undefined): FieldValue | undefined {
	const value = stored?.value
	switch (fieldKind(widget)) {
		case 'checkbox':
			// (PDF.js turns off the field's boxes with another on state itself; only this one's state is kept.)
			return value === true ? (widget.exportValue ?? true) : 'Off'
		case 'radio':
			return value === true ? (widget.buttonValue ?? undefined) : undefined
		case 'choice':
			if (widget.multiSelect) return Array.isArray(value) ? value.map(String) : value == null ? [] : [String(value)]
			return Array.isArray(value) ? String(value[0] ?? '') : value == null ? '' : String(value)
		case 'text':
			return value == null ? '' : String(value)
		default:
			return undefined
	}
}

/** Whether two field values are the same (lists by their items). */
export function sameValue(a: FieldValue | undefined, b: FieldValue | undefined): boolean {
	if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((v, i) => v === b[i])
	return a === b
}

/** The stored value of each field, by name (the last one wins if a name was stored twice). */
export function storedFields(annotations: readonly Annotation[]): Map<string, FieldAnnotation> {
	const byName = new Map<string, FieldAnnotation>()
	for (const a of annotations) if (a.type === 'field') byName.set((a as FieldAnnotation).name, a as FieldAnnotation)
	return byName
}

/** Whether two sets of stored fields hold the same value for each name (their ids and pages aside). */
export function sameFields(a: ReadonlyMap<string, FieldAnnotation>, b: ReadonlyMap<string, FieldAnnotation>): boolean {
	if (a.size !== b.size) return false
	for (const [name, field] of a) if (!b.has(name) || !sameValue(field.value, b.get(name)!.value)) return false
	return true
}

/** What keeping a value changes in the companion: a new field annotation, a changed one, or nothing. */
export type FieldChange = { kind: 'add'; field: FieldAnnotation } | { kind: 'update'; id: string; value: FieldValue } | { kind: 'none' }

/**
 * How to keep a field's new value in the companion.
 * @param page - the page of the widget that was changed (a new field annotation belongs to it)
 * @param newId - makes the id of a new field annotation
 */
export function fieldChange(companion: Companion, name: string, value: FieldValue, page: number, newId: () => string): FieldChange {
	const stored = storedFields(companion.annotations).get(name)
	if (stored) return sameValue(stored.value, value) ? { kind: 'none' } : { kind: 'update', id: stored.id, value }
	return { kind: 'add', field: { id: newId(), type: 'field', page, map: companion.header.pageMap, name, value } }
}
