import { parseSheetRangeReference, type SheetRangeReference } from '../sheets/address'

/** A variable or property name, as used after `$`: letters, digits and underscores, not starting with a digit. */
export const variableNameSource = '[\\p{L}_][\\p{L}\\p{N}_]*'
const variableName = new RegExp(`^${variableNameSource}$`, 'u')

/**
 * What a `{{...}}` reference points at.
 * - `{{$x}}`: variable x in this note
 * - `{{Property}}`: a property of this note
 * - `{{Path/Note$x}}`: variable x in another note
 * - `{{Path/Note:Property}}`: a property of another note
 * - `{{Budget:A6}}`, `{{Budget:A1:C4}}`, `{{Budget:'Sheet 2'!A1}}`: cells, when Budget is a spreadsheet note.
 *   These parse as a property with `cells` set; a note that isn't a spreadsheet reads the property instead.
 *
 * Options follow a `|`, written like an image embed's size (`![[x.png|100]]`): `{{Picture|100}}`,
 * `{{Picture|100x60|circle}}`. Unlike embeds, a single number sets both sides (pictures fill a box). In a table the `|` is escaped (`\|`), also like embeds.
 */
export type ReferenceTarget =
	| { kind: 'variable'; note?: string; name: string; options?: string[] }
	| { kind: 'property'; note?: string; name: string; options?: string[]; cells?: SheetRangeReference }

/** Splits a reference's text at its option separators: `|`, or `\|` in a table. */
const optionSeparator = /\\?\|/

export function parseReference(raw: string): ReferenceTarget | null {
	const [first, ...rest] = raw.split(optionSeparator)
	const target = parseTarget(first)
	if (!target || !rest.length) return target
	return { ...target, options: rest.map((o) => o.trim()).filter(Boolean) }
}

function parseTarget(raw: string): ReferenceTarget | null {
	const text = raw.trim()
	if (!text) return null

	// Note names can't contain `:`, so the first one ends the note's name. Cell shapes come before
	// variables: `{{Budget:$A$1}}` is a cell, `{{Budget:$total}}` a variable.
	const firstColon = text.indexOf(':')
	if (firstColon > 0) {
		const note = text.slice(0, firstColon).trim()
		const rest = text.slice(firstColon + 1).trim().replace(/\\\$/g, '$')
		const cells = parseSheetRangeReference(rest)
		if (note && cells) return { kind: 'property', note, name: rest, cells }
	}

	const dollar = text.lastIndexOf('$')
	if (dollar !== -1) {
		const name = text.slice(dollar + 1).trim()
		// `Note$x`, `Note:$x` and `\$x` (escaped against inline maths) all work.
		const note = text.slice(0, dollar).replace(/\\$/, '').trim().replace(/:$/, '').trim()
		if (!variableName.test(name)) return null
		return note ? { kind: 'variable', note, name } : { kind: 'variable', name }
	}

	const colon = text.indexOf(':')
	if (colon !== -1) {
		const note = text.slice(0, colon).trim()
		const name = text.slice(colon + 1).trim()
		if (!note || !name) return null
		return { kind: 'property', note, name }
	}

	return { kind: 'property', name: text }
}

/**
 * A reference's text as Reading view shows it: Obsidian renders `\$` as `$`,
 * so `{{\$x}}` in the file appears as `{{$x}}` on the page.
 */
export const renderedReferenceText = (raw: string) => raw.replace(/\\([$|])/g, '$1')

export interface ReferenceSize {
	width: number
	height: number
}

const sizeOption = /^(\d{1,4})(?:\s*x\s*(\d{1,4}))?$/i

/** A size option: `100` (100×100) or `100x60` (width × height), in pixels. Null for anything else. */
export function parseSizeOption(option: string): ReferenceSize | null {
	const m = sizeOption.exec(option.trim())
	if (!m) return null
	const width = Number(m[1])
	const height = m[2] === undefined ? width : Number(m[2])
	return width > 0 && height > 0 ? { width, height } : null
}

/**
 * A reference's text with its size option set (replacing any existing one, keeping the other options),
 * as written by dragging a picture's corner. `escaped` writes `\|`, for references inside a table.
 */
export function withSizeOption(raw: string, size: ReferenceSize, escaped: boolean): string {
	const separator = /\\\|/.test(raw) || escaped ? '\\|' : '|'
	const [target, ...rest] = raw.split(optionSeparator)
	const options = rest.map((o) => o.trim()).filter(Boolean)
	const value = size.width === size.height ? `${size.width}` : `${size.width}x${size.height}`
	return [target.trimEnd(), ...options.filter((o) => !parseSizeOption(o)), value].join(separator)
}

/**
 * Reading view only has the rendered text of a section, not source positions. References in the
 * section's source (`remaining`, in order) are matched to the ones found on the page, in order.
 * Returns the matched reference's source position and removes it from `remaining`, or Infinity
 * (end of note) when there's no match.
 */
export function takeReferencePosition(remaining: { raw: string; start: number }[], shownRaw: string): number {
	const shown = renderedReferenceText(shownRaw)
	const index = remaining.findIndex((r) => renderedReferenceText(r.raw) === shown)
	return index === -1 ? Number.POSITIVE_INFINITY : remaining.splice(index, 1)[0].start
}

/** The key a variable is stored under in the `variables` frontmatter object. */
export const variableKey = (name: string) => `$${name}`
