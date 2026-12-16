/*
	──────────────────────────────
	   Typing conversions
	──────────────────────────────
	What typing does in a maths field, as "Typing maths" in Tasks/Maths editor in notes.md lists it.
	- `/` takes what is before it as the numerator (`(a + b) /` the whole group); `^` and `_` do the same
	  for powers and subscripts. MathLive's own; only `/` can be turned off (`^` and `_` are how a power
	  and a subscript are typed at all). A `/` right after a quantity's unit is the unit's own, a plain
	  slash (`km/h`: `calculation-words.ts`).
	- The fraction `/` makes is full size, `\dfrac`, as the settings choose by default (Arthur, 2026-12-16:
	  a fraction typed out in a line of text was drawn small); off, `\frac`. MathLive's own key makes it
	  (its binding's LaTeX changed on mount), but in a power, a subscript, a bound or a root's index, at any
	  depth, it is always `\frac` (`fractionSizeAt`), made here: a full-size fraction there would stand as
	  tall as the line (`x^{\frac23}`). So is every fraction in a field a line high, a spreadsheet cell's
	  (`keepFractionsLineSize`), which would cut a full-size one off. A palette pick asks the same.
	- `=`, `<`, `>`, `,`, `)` and `*` typed straight on in a power or a subscript leave it first (`scriptEnders`):
	  `x^2=4` is x² = 4, `x^2*3` is x²·3 (as the note's grammar reads it), and `solve(x^2=4,x)` types
	  straight through (`)` then closes the bracket the power is in). A power rarely holds them; to put one there, move the caret into the power (an arrow key, a
	  press) and type it: only typing straight on leaves. A power the caret is at the start of keeps the key
	  (`x^` then `=`), and so do the bounds of ∑, ∏, ∫ and lim (`\sum_{k=1}`), which aren't a power of
	  what is before them. A comma in an index (`a_{i,j}`) is typed the same way (the calculations read no
	  such name anyway).
	- Combining operators become one symbol at once (`>=` → ≥), through MathLive's inline shortcuts. A
	  longer one replaces a shorter one it starts with as its last key is typed (`<=` → ≤, then `>` → ⇔).
	  `!=` is done here instead (`convertNotEqual`): it is ≠ unless the key typed just before `!` was a
	  digit, a letter or `)`, where `!` is a factorial (`5!=` stays). MathLive's own rule reads the field,
	  where a space leaves no trace, so it can't tell `x != 0` (≠) from `x!=`. `<-` is done here too
	  (`convertLeftArrow`): it is ← only once a space is typed after it (`x <- 1`). Typed straight on it
	  stays, as `x<-1` is x < −1 and the arrow would change what the formula says; a key after `<-` is all
	  that tells the two apart, so the arrow waits for that key.
	- `*` becomes a times sign at once, `·` or `×` as the settings choose (`convertTimes`), but in a power or
	  a subscript, at any depth, where it is the conjugate or the adjoint (`z^*`, `A^*`) and stays. Typed
	  straight on in a power with something in it, it leaves the power first (above), so it stays only where
	  the power keeps the key: at its start (`z^*`), with the caret put there, or in a bracket or a bound.
	- Words become symbols and templates only as whole words, when a boundary is typed after them (a
	  space, a bracket, an operator) or after a short pause. A word starts at a boundary, and takes the
	  letters and digits typed since, less any digits it starts with (`2pi ` → 2π, a coefficient); so
	  `x2pi ` and `pin` stay as typed. Typed where the caret was put without a key (a press), a word is
	  what typing straight on there would have made: the letters and digits before the caret begin it.
	  Shift and the other modifier keys alone don't end a word (`Delta`), and a word right after `$` (a
	  `$name`) never converts. A word that converts to nothing but is the name
	  of a variable assigned above the formula becomes that variable's box (`\mathit{budget}` in the note,
	  which the calculations read as one name, not a product of letters: `latex-edit.ts`); a symbol word
	  wins over a name.
	- Words that calculate (`calculation-words.ts`): a function's name typed and then `(` becomes the
	  function (`solve(` → `\operatorname{SOLVE}(`), a unit after a number becomes a unit (`5 km`), and
	  ` in ` or ` to ` after a quantity becomes the conversion keyword. In that order, after the symbol
	  words (a template whose first box is a bound gives way to a function: `sum(`) and a variable's
	  name (`rate(`, after `$rate = 0.05`); never on the pause.
	Every symbol conversion comes from `math/notation-symbols.ts`, and each can be turned off: the
	settings hold the ids (`typed` forms, `*` for the times sign) of those turned off.

	→ GOTCHA: MathLive's own table is replaced, not added to. It converts `in` (the unit keyword in
	  calculations), `oo`, `sin`, `min` and Greek names as soon as they are typed, breaking words
	  (`pin` → p∈), and `~=` to `≅`.
	→ GOTCHA: in MathLive a space in maths moves the caret out of the box it is in ("moveAfterParent").
	  The space that converts a template's word would take the caret out of the template's first box,
	  so it isn't passed on.
	→ NOTE: Backspace right after a conversion undoes it, for these too (`field-widget.ts`): a conversion done
	  here is an undo step of its own after what was typed (`replaceWithSign`).
	→ NOTE: the pause can't know a word goes on: `pi`, a pause, then `n` gives πn (Backspace right after
	  the conversion gives `pi` back).
	→ NOTE: nor can it know `(` comes next, so `sum` and `int`, which `(` makes the functions SUM and INT,
	  never convert on the pause: they wait for the next key (a space gives the ∑ or ∫ template). A longer
	  pause would only make that guess later, and slow every other word.
	→ NOTE: two names' boxes side by side get a thin space between (`\,`): a product, and drawn apart in
	  the note (`\mathit{rate}\mathit{budget}` reads as one word).
	→ GOTCHA: MathLive gives a typed atom the style of the one before it, so what is typed right after an
	  italic letter that is no box (`\mathit{x}`: one letter) would be written `\mathnormal{…}`, and the
	  variable typed into an integral's or a derivative's box right after its upright `\mathrm{d}` would
	  join it (`\mathrm{dx}`). The calculations read neither, so typing takes neither style
	  (`withoutLeakedStyle`). A unit's other letters still go on upright (`\mathrm{k}` and `g`: `kg`).
	→ NOTE: the conversion keyword is text (`\text{ in }`): the field goes back to maths after it, so the
	  unit typed next is maths. The space that ends that unit isn't passed on: MathLive types a space as
	  text when the atom two before the caret is text, which a one-letter unit behind the keyword leaves it
	  (`to m ` was written `\text{ to }\mathrm{m}\text{  }`).
*/

import type { InlineShortcutDefinition, InsertStyleHook, MathfieldElement } from 'mathlive'
import { combiningOperators, symbolWords, timesSigns, type FractionSize, type TypedTimesSign } from '../math/notation-symbols'
import { functionLatex, keywordLatex, unitLatex, unitSlash, type TypedWord } from './calculation-words'
import { isModifierKey, isRefocusing, isShortcut, markConversion } from './field-widget'
import { nameBox, nameBoxOf } from './latex-edit'

/** No variables' names: a field whose formula has none above it, or no note. */
const noNames: ReadonlySet<string> = new Set()

/** A name's box at the end of a piece of a field's LaTeX. */
const endsInNameBox = new RegExp(`\\\\${nameBox}\\{[^{}]*\\}$`)

/**
 * @description Whether a name's box ends right at `offset` in a field. (Its last letter's own offset
 * reads as nothing: the box is the LaTeX up to there.)
 * @param field - the field
 * @param offset - a position in the field
 */
const boxEndsAt = (field: MathfieldElement, offset: number): boolean => endsInNameBox.test(field.getValue(0, offset, 'latex'))

/**
 * @description Whether a name's box starts right at `offset` in a field.
 * @param field - the field
 * @param offset - a position in the field
 */
const boxStartsAt = (field: MathfieldElement, offset: number): boolean =>
	field.getValue(offset, field.lastOffset, 'latex').startsWith(`\\${nameBox}{`)

/**
 * @description MathLive's style for what is typed next, less the styles that mustn't pass on (see the
 * file note): an italic letter's italic (what follows `\mathit{x}` isn't `\mathnormal{…}`), and the
 * differential's upright (what follows `\mathrm{d}` isn't `\mathrm{dx}`). Other styles go on as MathLive's
 * own hook has them (a unit's `\mathrm{kg}`, bold, colour).
 * @param field - the field the hook is for
 * @param own - MathLive's hook
 */
function withoutLeakedStyle(field: MathfieldElement, own: InsertStyleHook): InsertStyleHook {
	return (sender, at, info) => {
		const style = own(sender, at, info)
		// (`info.before` is the offset of the atom before the caret: -1 at the start of a box.)
		const afterDifferential = style?.variantStyle === 'up' && info.before > 0 && field.getValue(info.before - 1, info.before, 'latex') === '\\mathrm{d}'
		if (style?.variantStyle !== 'italic' && !afterDifferential) return style
		const { variantStyle: _leaked, ...plain } = style
		return plain
	}
}

/** The id of the fraction conversion (`/` takes what is before it as the numerator). */
export const fractionConversion = '/'

/** The id of the times conversion (`*` becomes `·` or `×`, as the settings choose). */
export const timesConversion = '*'

/** The id of the not-equal conversion, which is done here, not by MathLive (see the file note). */
const notEqualConversion = '!='

/** The id of the left arrow's conversion, which is done here, not by MathLive (see the file note). */
const leftArrowConversion = '<-'

/** The combining operators the keys decide (see the file note), which MathLive's shortcuts leave out. */
const decidedByKeys: ReadonlySet<string> = new Set([notEqualConversion, leftArrowConversion])

/**
 * @description The LaTeX of a combining operator that is on.
 * @param off - the ids of the conversions turned off
 * @param typed - the operator's id
 * @returns its LaTeX, or null when it is off
 */
const operatorLatex = (off: ReadonlySet<string>, typed: string): string | null =>
	off.has(typed) ? null : (combiningOperators.find((symbol) => symbol.typed === typed)?.latex ?? null)

/** How long the caret must rest after a whole word before it converts without a boundary, in ms. */
export const wordPause = 600

/** A key typed just before `!` that makes it a factorial: a digit, a letter or a closing bracket. */
const operandKey = /^[0-9A-Za-z)]$/

/** MathLive's shortcuts that are kept: they type a character that LaTeX would otherwise read as syntax. */
const escapes: Record<string, string> = { '&': '\\&', '%': '\\%', $: '\\$' }

/** A conversion as the settings list it. */
export interface ConversionChoice {
	/** What the settings store while it is off. */
	id: string
	/** What is typed. */
	typed: string
	/** What it becomes. */
	becomes: string
}

/** Every conversion that can be turned off, in the order the settings list them (`*` as it is by default). */
export const conversionChoices: readonly ConversionChoice[] = [
	{ id: fractionConversion, typed: 'a /', becomes: 'a fraction, a on top' },
	{ id: timesConversion, typed: timesConversion, becomes: timesSigns.dot.symbol },
	...[...combiningOperators, ...symbolWords].map(({ typed, symbol }) => ({ id: typed, typed, becomes: symbol }))
]

/**
 * @description The conversions as the settings list them, `*` becoming the times sign chosen.
 * @param times - the times sign the settings choose
 */
export const conversionsListed = (times: TypedTimesSign): readonly ConversionChoice[] =>
	conversionChoices.map((choice) => (choice.id === timesConversion ? { ...choice, becomes: timesSigns[times].symbol } : choice))

/**
 * @description The conversions turned off after turning one on or off.
 * @param off - the ids turned off now
 * @param id - the conversion switched
 * @param on - whether it is now on
 * @returns a new list (the settings' own isn't changed in place)
 */
export function switchConversion(off: readonly string[], id: string, on: boolean): string[] {
	const others = off.filter((other) => other !== id)
	return on ? others : [...others, id]
}

/**
 * @description MathLive's inline shortcuts for a field: the combining operators that are on, and the
 * escapes it needs. Words (`convertWord`), `*` (`convertTimes`), `!=` (`convertNotEqual`) and `<-`
 * (`convertLeftArrow`) aren't among them.
 * @param off - the ids of the conversions turned off
 */
export function inlineShortcuts(off: ReadonlySet<string>): Record<string, InlineShortcutDefinition> {
	const shortcuts: Record<string, InlineShortcutDefinition> = { ...escapes }
	for (const { typed, latex } of combiningOperators) {
		if (!off.has(typed) && !decidedByKeys.has(typed)) shortcuts[typed] = latex
	}
	return shortcuts
}

/**
 * @description Replaces a word just typed (the letters right before the caret) with its symbol or
 * template, when it is a word that converts. Side effects: the field's value (one undo step of MathLive's
 * own, so Backspace can take it back) and its selection (a template's first box, or after the symbol).
 * @param field - a focused field, its selection collapsed
 * @param typed - the word typed (`wordOf`), what ended it and whether a space came before it
 * @param words - the words that convert, to their LaTeX
 * @param names - the variables' names a word may be (more than one letter: a single letter is a variable already)
 * @returns the LaTeX written, or null when nothing converted (not a word that converts, not in maths,
 *   or the letters before the caret aren't those any more)
 */
function convertWord(field: MathfieldElement, typed: Omit<TypedWord, 'before'>, words: ReadonlyMap<string, string>, names: () => ReadonlySet<string>): string | null {
	if (field.mode !== 'math' || field.readOnly || !field.selectionIsCollapsed) return null
	const end = field.position
	const start = end - typed.word.length
	// Still one letter per atom, right before the caret, as typed.
	if (start < 0 || field.getValue(start, end, 'latex') !== typed.word) return null
	const written = wordLatex(field, { ...typed, before: () => field.getValue(0, start, 'latex') }, start, end, words, names)
	if (!written) return null
	// Its own step: undoing the conversion mustn't take the letters (and digits) typed before it along.
	endUndoStep(field)
	field.selection = { ranges: [[start, end]], direction: 'forward' }
	// Counted as a conversion though no key may have made it (the pause): `field-widget.ts`.
	markConversion(field, written)
	field.insert(written, { insertionMode: 'replaceSelection', selectionMode: 'placeholder', format: 'latex' })
	// After the conversion keyword (text), what is typed next is maths again (see the file note).
	if (written.startsWith('\\text{')) field.executeCommand(['switchMode', 'math'])
	return written
}

/** A template whose first box is a lower bound (`\sum_{#?}`, `\int_{#?}`). */
const boundFirst = /^\\[a-zA-Z]+_\{#\?\}/

/**
 * Whether a symbol word gives way to the function of its name before `(`: a template whose first box is a
 * bound does, as the bracket would land there (`sum(` is SUM, not a Σ with `(` as its lower bound). A plain
 * symbol doesn't: a Greek letter may be the note's variable (`$γ = 2`, then `gamma(1+3)` is 8, not
 * GAMMA(4)), so the function is typed in capitals (`GAMMA(`). Nor does a template whose box is the
 * bracket's (`sqrt(`: the root of the bracket).
 */
const givesWayToFunction = (symbol: string) => boundFirst.test(symbol)

/**
 * The keys that take the caret off a word without typing (the arrows, Home and End, Escape), and the focus
 * leaving the field (`leave`): the word ends there as at any other boundary, or a formula left with → after
 * `2 in in cm` would keep `cm` as letters. They open no template, whose box would take the caret leaving.
 */
const leavingBoundaries: ReadonlySet<string> = new Set(['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'Escape', 'leave'])

/**
 * @description What a word just typed becomes (see the file note): a symbol word; a variable's name; a
 * function, before `(`; the conversion keyword or a unit, where a quantity is. Undefined for a word
 * that stays as typed.
 * @param field - the field, its caret right after the word
 * @param typed - the word, what ended it, and the LaTeX before it
 * @param start - where the word starts in the field
 * @param end - where it ends (the caret)
 * @param words - the symbol words, to their LaTeX
 * @param names - the variables' names a word may be
 */
function wordLatex(field: MathfieldElement, typed: TypedWord, start: number, end: number, words: ReadonlyMap<string, string>, names: () => ReadonlySet<string>): string | undefined {
	const { word, boundary } = typed
	const symbol = words.get(word)
	const call = boundary === '(' ? functionLatex(word) : null
	if (symbol && !(call && givesWayToFunction(symbol))) {
		// The pause can't know whether `(` comes next: a word it would make a function (`sum`, `int`) waits
		// for its key (see the file note).
		if (boundary === null && givesWayToFunction(symbol) && functionLatex(word) !== null) return undefined
		return boundary !== null && leavingBoundaries.has(boundary) && symbol.includes('#?') ? undefined : symbol
	}
	// A variable assigned above means what the note says, over a function, a unit or the keyword of its name
	// (`rate(1+n)` after `$rate = 0.05`).
	if (word.length >= 2 && names().has(word)) {
		// A name right beside another's box, before or after: a thin space between (see the file note).
		return `${boxEndsAt(field, start) ? '\\,' : ''}${nameBoxOf(word)}${boxStartsAt(field, end) ? '\\,' : ''}`
	}
	return call ?? keywordLatex(typed) ?? unitLatex(typed) ?? undefined
}

/**
 * @description Types `=` after the `!` before the caret, then replaces both with the not-equal sign: two
 * undo steps, so Backspace right after gives `!=` back, as after MathLive's own conversions. Side
 * effects: the field's value and its selection (after the sign).
 * @param field - a focused field, its selection collapsed, its `=` key not passed on to MathLive
 * @param latex - the sign's LaTeX (`\ne`)
 * @returns whether it converted (not when the `!` isn't right before the caret any more, or not in maths)
 */
function convertNotEqual(field: MathfieldElement, latex: string): boolean {
	const end = field.position
	if (field.mode !== 'math' || field.readOnly || !field.selectionIsCollapsed) return false
	if (end < 1 || field.getValue(end - 1, end, 'latex') !== '!') return false
	field.insert('=', { insertionMode: 'replaceSelection', format: 'latex' })
	replaceWithSign(field, 2, latex)
	return true
}

/**
 * @description Replaces the `<-` before the caret with the left arrow, as a space is typed after it (see the
 * file note): an undo step of its own, so Backspace right after gives `<-` back. The space itself goes on to
 * MathLive, as after any other symbol. Side effects: the field's value and its selection (after the arrow).
 * @param field - a focused field, its selection collapsed
 * @param latex - the arrow's LaTeX (`\leftarrow`)
 * @returns whether it converted (not when `<-` isn't right before the caret any more, or not in maths)
 */
function convertLeftArrow(field: MathfieldElement, latex: string): boolean {
	const end = field.position
	if (field.mode !== 'math' || field.readOnly || !field.selectionIsCollapsed) return false
	if (end < 2 || field.getValue(end - 2, end, 'latex') !== leftArrowConversion) return false
	replaceWithSign(field, 2, latex)
	return true
}

/**
 * @description Types `*` as the times sign (see the file note): `*` first, then the sign over it, so
 * Backspace right after gives `*` back. Not in a power or a subscript, where `*` stays. Side effects: the
 * field's value and its selection (after the sign).
 * @param field - a focused field, its `*` key not passed on to MathLive
 * @param latex - the sign's LaTeX (`\cdot`, `\times`)
 * @returns whether it converted (the key is then taken)
 */
function convertTimes(field: MathfieldElement, latex: string): boolean {
	if (field.mode !== 'math' || field.readOnly || !field.selectionIsCollapsed || inScript(caretAtom(field))) return false
	field.insert('*', { insertionMode: 'replaceSelection', format: 'latex' })
	replaceWithSign(field, 1, latex)
	return true
}

/**
 * @description Replaces the `length` atoms right before the caret, just typed, with a sign: an undo step of
 * its own, so one step back (Backspace right after it, `field-widget.ts`) gives the typed characters back,
 * as after MathLive's own conversions. Side effects: the field's value and its selection (after the sign).
 * → GOTCHA: marked as a conversion (`markConversion`), not left to the key down: MathLive reports the
 *   insertion later, and by then the key may be up and forgotten. The arrow's space was (Backspace after
 *   `x <- ` deleted the arrow rather than give `<-` back).
 * @param field - a field in maths, its selection collapsed
 * @param length - how many atoms the typed form is
 * @param latex - the sign's LaTeX
 */
function replaceWithSign(field: MathfieldElement, length: number, latex: string) {
	const end = field.position
	endUndoStep(field)
	field.selection = { ranges: [[end - length, end]], direction: 'forward' }
	markConversion(field, latex)
	field.insert(latex, { insertionMode: 'replaceSelection', selectionMode: 'after', format: 'latex' })
}

/**
 * The keys that end a power or a subscript typed into, before they are typed (`x^2=4`: the `=` after the
 * power, see the file note). A power rarely holds them, and `)` closes a bracket opened before the power.
 * `*` too: the note's grammar reads `x^2*3` as (x²)·3, so it is drawn so. A big operator's bounds keep them
 * (`\sum_{k=1}`: `inLeavableScript`).
 */
const scriptEnders: ReadonlySet<string> = new Set(['=', '<', '>', ',', ')', '*'])

/**
 * An atom of MathLive's model: its kind (`first` for a branch's start), which branch of its parent it is in,
 * and that parent (`subsup`: the power or subscript `^` and `_` write on what is before them).
 */
interface ModelAtom {
	readonly type: string
	readonly parentBranch?: unknown
	readonly parent?: ModelAtom
}

/**
 * @description The atom right before a field's caret, from MathLive's model.
 * → GOTCHA: the model isn't public (`_mathfield`): MathLive tells no branch the caret is in, which a power's
 *   end needs. Read defensively: without it, nothing leaves a power, and typing is MathLive's as before.
 * @param field - the field
 * @returns the atom, or undefined when the model can't be read
 */
function caretAtom(field: MathfieldElement): ModelAtom | undefined {
	const model = (field as unknown as { _mathfield?: { model?: { at?: (offset: number) => ModelAtom | undefined } } })._mathfield?.model
	return typeof model?.at === 'function' ? model.at(field.position) : undefined
}

/**
 * @description Whether the caret is typing in a power or a subscript it may leave: one `^` or `_` wrote on
 * what is before it (MathLive's `subsup`), with something typed into it. Not a big operator's bounds
 * (`\sum_{k=1}`, `\int_0`, `\lim_{x\to0}`), whose `=` and `,` are theirs; nor a power the caret is at the
 * start of: nothing was typed into it yet (`x^` then `=`), or the caret was put there.
 * @param atom - the atom before the caret (`caretAtom`)
 */
const inLeavableScript = (atom: ModelAtom | undefined): boolean =>
	!!atom && atom.type !== 'first' && atom.parent?.type === 'subsup' && (atom.parentBranch === 'superscript' || atom.parentBranch === 'subscript')

/**
 * @description Whether the caret is anywhere in a power or a subscript, however deep (`z^*`, `x^{(a*b)}`), a
 * big operator's bounds among them (`\sum_{k}`). False when the model can't be read (`caretAtom`).
 * @param atom - the atom before the caret (`caretAtom`)
 */
function inScript(atom: ModelAtom | undefined): boolean {
	for (let at = atom; at; at = at.parent) {
		if (at.parentBranch === 'superscript' || at.parentBranch === 'subscript') return true
	}
	return false
}

/**
 * @description Takes the caret out of the powers and subscripts it is typing in, to after them (`x^{y^2}`:
 * both; see `inLeavableScript`). Side effect: the field's caret (MathLive's `moveAfterParent`).
 * @param field - a field in maths, its selection collapsed
 */
function leaveScripts(field: MathfieldElement) {
	if (field.mode !== 'math' || !field.selectionIsCollapsed) return
	while (inLeavableScript(caretAtom(field))) {
		const at = field.position
		field.executeCommand('moveAfterParent')
		if (field.position === at) return
	}
}

/**
 * @description Types `/` as a unit's own slash, a plain one, when it comes right after a quantity's unit
 * (`100 km/h`, see `calculation-words.ts`), where MathLive would start a fraction. A unit's power typed
 * straight on ends there (`3 m^2/s`: `\mathrm{m}^2/\mathrm{s}`); any other power keeps its fraction
 * (`x^2/3` is x to the ⅔). Side effects: the field's value, and its caret, put back where it was when
 * the slash isn't the unit's.
 * @param field - a field, its `/` key not yet passed on to MathLive
 * @param typedOn - whether the caret is where the last key typed (see `keyTyped`), so a power may end
 * @returns whether the slash was typed here (the key is then taken)
 */
function typeUnitSlash(field: MathfieldElement, typedOn: boolean): boolean {
	if (field.mode !== 'math' || field.readOnly || !field.selectionIsCollapsed) return false
	const at = field.position
	// (Read after the power: the text before a caret inside one has lost the power's braces.)
	if (typedOn) leaveScripts(field)
	if (!unitSlash(field.getValue(0, field.position, 'latex'))) {
		if (field.position !== at) field.position = at
		return false
	}
	field.insert('/', { insertionMode: 'replaceSelection', format: 'latex' })
	return true
}

/**
 * @description Starts a fraction whose numerator is only the digits typed since a space, when a whole number stands
 * before them: `1 1/2` is one and a half, `1\dfrac{1}{2}`, where MathLive's `/` would take every digit before it
 * (`\dfrac{11}{2}`, as a space in maths leaves no trace). Side effects: the field's value, and the caret in the
 * denominator's box.
 * @param field - a field, its `/` key not yet passed on to MathLive
 * @param digits - the digits typed straight on since a space, or '' when what was typed is otherwise
 * @param size - the fraction's command (`fractionSizeAt`)
 * @returns whether the fraction was started here (the key is then taken)
 */
function typeMixedFraction(field: MathfieldElement, digits: string, size: FractionSize): boolean {
	if (field.mode !== 'math' || field.readOnly || !field.selectionIsCollapsed || !/^\d+$/.test(digits)) return false
	const end = field.position
	const start = end - digits.length
	const wholeBefore = start > 0 && /^\d$/.test(field.getValue(start - 1, start, 'latex'))
	if (!wholeBefore || field.getValue(start, end, 'latex') !== digits) return false
	field.selection = { ranges: [[start, end]], direction: 'forward' }
	field.insert(`\\${size}{${digits}}{#?}`, { insertionMode: 'replaceSelection', selectionMode: 'placeholder', format: 'latex' })
	return true
}

/** The fraction MathLive's `/` makes, with what is before the caret as its numerator and the caret in its denominator. */
const fractionTemplate = (size: FractionSize) => `\\${size}{#@}{#?}`

/** The fields a line high (a spreadsheet cell's, `keepFractionsLineSize`), whose fractions are always `\frac`. */
const lineHighFields = new WeakSet<MathfieldElement>()

/**
 * @description Makes every fraction made in a field `\frac`, whatever size the settings choose: the field is a
 * line high (a spreadsheet cell's and its formula bar's, `sheets/cell-text-editor.ts`), and a full-size fraction
 * would be cut off at its top. Side effect: how `/` and a palette pick make a fraction there, from its next mount.
 * @param field - a field just made, not yet mounted
 */
export function keepFractionsLineSize(field: MathfieldElement) {
	lineHighFields.add(field)
}

/**
 * @description Whether the caret is where maths is set small, at any depth: a power or a subscript (a big
 * operator's bounds among them), or a root's index (MathLive's `above` of a `surd`, `\sqrt[3]{x}`).
 * @param atom - the atom before the caret (`caretAtom`)
 */
function inSmallMaths(atom: ModelAtom | undefined): boolean {
	for (let at = atom; at; at = at.parent) {
		if (at.parentBranch === 'above' && at.parent?.type === 'surd') return true
	}
	return inScript(atom)
}

/**
 * @description The size of a fraction a field's own fractions are made at, before the caret's place is asked:
 * the settings' (`size`), but `\frac` in a field a line high (`keepFractionsLineSize`).
 * @param field - the field
 * @param size - the size the settings choose for typed fractions
 */
export const fieldFractionSize = (field: MathfieldElement, size: FractionSize): FractionSize => (lineHighFields.has(field) ? 'frac' : size)

/**
 * @description The size of a fraction made at a field's caret, by `/` or a palette pick (see the file note): the
 * settings' (`size`), but always `\frac` in a field a line high, and in a power, a subscript, a bound or a root's
 * index, where a full-size fraction would stand as tall as the line.
 * @param field - the field
 * @param size - the size the settings choose for typed fractions
 * @example fractionSizeAt(field, 'dfrac') // 'frac' with the caret in `x^{2}`, 'dfrac' after it
 */
export const fractionSizeAt = (field: MathfieldElement, size: FractionSize): FractionSize =>
	inSmallMaths(caretAtom(field)) ? 'frac' : fieldFractionSize(field, size)

/**
 * @description Starts a fraction of another size than the one MathLive's `/` key is bound to make (a power's:
 * `fractionSizeAt`), as that key would: what is before the caret its numerator, the caret in its denominator.
 * Side effects: the field's value and its caret.
 * @param field - a field, its `/` key not yet passed on to MathLive
 * @param size - the fraction's command
 * @returns whether it was started here (the key is then taken): not outside maths, nor in a read-only field
 */
function typeFraction(field: MathfieldElement, size: FractionSize): boolean {
	if (field.mode !== 'math' || field.readOnly) return false
	field.executeCommand(['insert', fractionTemplate(size)])
	return true
}

/**
 * @description Makes the next edit of a field an undo step of its own. MathLive joins consecutive edits
 * that insert the same kind of atom into one step (typed letters and a symbol after them are all
 * letters to it), so undoing a conversion would take the letters and digits typed before it along.
 * → NOTE: MathLive has no command for this. A command that changes only the selection ends the step
 *   (mathlive.mjs, `perform`: `stopCoalescingUndo`), and `nextSuggestion` is one that moves nothing in
 *   maths (in LaTeX entry it would cycle the suggestions: the conversions never run there).
 * @param field - a field in maths
 */
const endUndoStep = (field: MathfieldElement) => field.executeCommand('nextSuggestion')

/**
 * @description Whether what was typed since the last boundary comes right after a `$` in the field (a
 * `$name`, which never converts). Read from the field, not the keys: a Backspace may have taken the `$` away.
 * @param field - the field
 * @param run - the letters and digits typed since the last boundary, just before the caret
 */
function afterDollar(field: MathfieldElement, run: string): boolean {
	const start = field.position - run.length
	return start > 0 && field.getValue(start - 1, start, 'latex') === '\\$'
}

/** Whether a key ends a word: a space or any character but a letter or a digit. */
const isBoundary = (key: string) => key.length === 1 && !/[a-zA-Z0-9]/.test(key)

/**
 * @description The word in what was typed since the last boundary: without the digits it starts with
 * (`2pi` → `pi`, a coefficient), unless it is all digits.
 * @param run - the letters and digits typed since the last boundary
 */
export const wordOf = (run: string): string => run.replace(/^\d+/, '')

/**
 * @description Sets up how typing converts in a new field (see the file note). Side effects: the field's
 * options (the style of what is typed among them) and its `/` key binding (a plain slash when the fraction
 * conversion is off, a full-size fraction when that is the size) on every mount, and its listeners for words,
 * `*`, `!=`, `<-` and `/`.
 * @param field - a field just made, not yet mounted
 * @param off - the ids of the conversions turned off, read now
 * @param names - the names of the variables assigned above the field's formula, asked when a word ends
 * @param timesSign - what `*` becomes (when its conversion is on), read now
 * @param fraction - the size of the fraction `/` makes (when its conversion is on), read now: `dfrac` full
 *   size, the settings' default, or `frac`; in a power `frac` either way
 */
export function configureTyping(
	field: MathfieldElement,
	off: ReadonlySet<string>,
	names: () => ReadonlySet<string> = () => noNames,
	timesSign: TypedTimesSign = 'dot',
	fraction: FractionSize = 'dfrac'
) {
	const shortcuts = inlineShortcuts(off)
	const words = new Map(symbolWords.filter((word) => !off.has(word.typed)).map((word) => [word.typed, word.latex]))
	const notEqual = operatorLatex(off, notEqualConversion)
	const leftArrow = operatorLatex(off, leftArrowConversion)
	const times = off.has(timesConversion) ? null : timesSigns[timesSign].latex
	const fractions = !off.has(fractionConversion)
	/**
	 * What MathLive's `/` key does in this field: a plain slash, or a fraction of the field's size; null for its own
	 * `\frac`. Asked at mount: a field a line high is marked as such once made (`keepFractionsLineSize`).
	 */
	const slash = (): string | null => {
		if (!fractions) return '/'
		const size = fieldFractionSize(field, fraction)
		return size === 'frac' ? null : fractionTemplate(size)
	}

	// These can only be set while the field is mounted, and are MathLive's own again after every mount
	// (CodeMirror redrawing a line takes the field out and puts it back: `mathlive-runtime.ts`).
	let insertStyle: InsertStyleHook | null = null
	field.addEventListener('mount', () => {
		// `x^2` keeps the caret up in the power, as on paper (MathLive's "smart superscript" leaves after a digit).
		field.smartSuperscript = false
		field.inlineShortcuts = shortcuts
		const own = field.onInsertStyle
		if (own && own !== insertStyle) field.onInsertStyle = insertStyle = withoutLeakedStyle(field, own)
		const command = slash()
		if (command === null) return
		field.keybindings = field.keybindings.map((binding) =>
			/^(\/|\[NumpadDivide\])$/.test(binding.key) ? { ...binding, command: ['insert', command] } : binding
		)
	})

	// What was typed, from the keys: in maths a space leaves no trace, so only the keys tell `x elem` (a
	// word after a space) from `xelem`, and `x != 0` from `x!=`.
	/** The letters and digits typed since the last boundary. */
	let run = ''
	/** Whether a space was typed right before `run` began (`5 km`: a unit may be one letter, `5 m`). */
	let runSpaced = false
	/**
	 * Where the last key left the caret: taken as the key is seen here, and again at each change of the
	 * selection that is still the key's own (`keyActing`; MathLive reports every key's, on the key's own call:
	 * a letter typed after a box taking its place, and its space leaving a box, `moveAfterParent`, which adds
	 * nothing). A caret anywhere else was moved without a key, and what was typed belongs to another place.
	 */
	let lastKey: number | null = null
	/**
	 * Whether the selection's changes are still the last key's own: no press since (in the field, on the
	 * maths keyboard, on the palette), nor the field left.
	 */
	let keyActing = false
	/** Whether the caret was moved since the last key without one. */
	const moved = () => lastKey === null || field.position !== lastKey
	/** A press, or the field left: what moves the selection next is no key's. */
	const pressed = () => {
		keyActing = false
	}
	field.addEventListener('selection-change', () => {
		if (keyActing) lastKey = field.position
	})
	field.addEventListener('focusout', () => {
		// The formula left (a click elsewhere, a palette's search): its last word ends, as at a key after it. Not
		// the window losing the focus, nor the phone's switch to its system keyboard, which blurs the field to
		// focus it again (`refocusField`): the field isn't left.
		if (field.ownerDocument.hasFocus() && !isRefocusing(field)) {
			clearTimeout(pause)
			convert('leave')
		}
		pressed()
	})
	// A press anywhere in the window, the maths keyboard's keys among them (they are no keys of the field's),
	// heard in the document the field was put in, and let go of there.
	let pressesIn: Document | null = null
	field.addEventListener('mount', () => {
		pressesIn?.removeEventListener('pointerdown', pressed, true)
		pressesIn = field.ownerDocument
		pressesIn.addEventListener('pointerdown', pressed, true)
	})
	field.addEventListener('unmount', () => {
		pressesIn?.removeEventListener('pointerdown', pressed, true)
		pressesIn = null
	})
	/** The plain letters and digits right before the caret: how a word typed straight on from there began. */
	const lettersBefore = () => {
		let letters = ''
		for (let at = field.position; at > 0 && letters.length < 32; at--) {
			const atom = field.getValue(at - 1, at, 'latex')
			if (!/^[a-zA-Z0-9]$/.test(atom)) break
			letters = atom + letters
		}
		return letters
	}
	/** The last key and the one before it, for `!=`. */
	let previous = ''
	let beforePrevious = ''
	let pause: ReturnType<typeof setTimeout> | undefined
	/**
	 * Converts the word typed, ended by `boundary` (null: the pause).
	 * @param boundary - the key that ended it
	 */
	const convert = (boundary: string | null) => {
		if (moved()) run = ''
		const word = wordOf(run)
		// (Digits glued before the word, `5km`, take its space away.)
		const typedWord = { word, boundary, spaced: runSpaced && word === run }
		const latex = afterDollar(field, run) ? null : convertWord(field, typedWord, words, names)
		// A word the pause left as typed goes on: the key after it may still convert it (`5 km`, a pause, then
		// a space; `max`, a pause, then `(`), and letters typed on are the same word.
		if (latex !== null || boundary !== null) run = ''
		return latex
	}
	/**
	 * Letters and digits typed at the caret: the word goes on, or starts with them.
	 * @param chars - what was typed
	 * @param last - the key typed before them
	 */
	const goOn = (chars: string, last: string) => {
		if (moved()) {
			// Typed where the caret was put: the word is what typing straight on there would have made (`x`, a
			// press after it, then `pi`, is `xpi`), and no space typed elsewhere was before it.
			run = lettersBefore()
			runSpaced = false
		} else if (run === '') runSpaced = last === ' '
		run += chars
	}
	/**
	 * What a typed character or key does to the word: letters and digits go on with it, a boundary converts
	 * it, Enter and Tab too (so a commit never writes `$2pi$`), anything else ends it.
	 * @param named - whether it came as a named key, which MathLive's key bindings act on (not as the character
	 *   an unnamed key's input brought, which MathLive types as it is: a `/` from Android's keyboard is a slash)
	 * @returns whether the key is taken here (`*`, `!=`, or the space after a template's word): not passed on
	 */
	const typed = (key: string, shortcut: boolean, named = true): boolean => {
		const taken = keyTyped(key, shortcut, named)
		lastKey = field.position
		keyActing = true
		return taken
	}
	/**
	 * What a key does to the word, before MathLive acts on it (see `typed`).
	 * @returns whether the key is taken here
	 */
	const keyTyped = (key: string, shortcut: boolean, named: boolean): boolean => {
		clearTimeout(pause)
		const last = previous
		const afterBang = previous === '!' ? beforePrevious : null
		const beforeLast = beforePrevious
		beforePrevious = previous
		previous = key
		if (shortcut) {
			run = ''
			return false
		}
		if (/^[a-zA-Z0-9]$/.test(key)) {
			goOn(key, last)
			// Not once the field has been left (a field taken off the page has no focus either).
			pause = setTimeout(() => {
				if (field.hasFocus()) convert(null)
			}, wordPause)
			return false
		}
		if (key === 'Backspace') {
			run = run.slice(0, -1)
			return false
		}
		if (key === 'Enter' || key === 'Tab') {
			convert(key)
			return false
		}
		if (leavingBoundaries.has(key)) {
			convert(key)
			return false
		}
		if (!isBoundary(key)) {
			run = ''
			return false
		}
		const notEqualTyped = key === '=' && notEqual !== null && afterBang !== null && !operandKey.test(afterBang)
		if (notEqualTyped && convertNotEqual(field, notEqual)) {
			run = ''
			return true
		}
		// Typed straight on: the caret is where the last key typed, not put there by a press or an arrow key.
		const typedOn = !moved() && !leavingBoundaries.has(last)
		// A space typed straight after `<-` (its `-` the last key, no space before that: `x < - 1` is x < −1)
		// makes it the arrow; the space goes on as after any symbol (see the file note).
		const leftArrowTyped = key === ' ' && leftArrow !== null && typedOn && last === '-' && beforeLast !== ' '
		if (leftArrowTyped) convertLeftArrow(field, leftArrow)
		const numerator = typedOn && runSpaced ? run : ''
		const latex = convert(key)
		// Before `*` becomes the times sign: out of the power, it is one (`x^2*3`).
		if (typedOn && scriptEnders.has(key)) leaveScripts(field)
		if (key === timesConversion && times !== null && convertTimes(field, times)) return true
		if (key === '/' && typeUnitSlash(field, typedOn)) return true
		if (key === '/' && fractions) {
			const size = fractionSizeAt(field, fraction)
			if (typeMixedFraction(field, numerator, size)) return true
			// Another size than the key's (a power's), made here as the key makes its own; a slash where no key would make one.
			if (size !== fieldFractionSize(field, fraction) && named && typeFraction(field, size)) return true
		}
		// The space after a template's word, after the keyword (its own spaces are in it), and after the unit
		// behind the keyword, an arrow or a unit's slash (see the file note), isn't typed.
		return key === ' ' && !!latex && (latex.includes('#?') || latex.startsWith('\\text{') || latex.startsWith('\\mathrm{'))
	}

	/** An input method's key, which names no character (`Unidentified`, `Process`: Android's keyboards): its character comes with the input. */
	let unnamedKey = false
	// Before MathLive's own listener (on its keyboard element, inside the field), so a word converts before
	// the boundary key is typed after it; and before the note's Escape that leaves (`field-widget.ts`,
	// `bindField`, added to the field once it is made), so the last word ends at that Escape too.
	field.addEventListener(
		'keydown',
		(event) => {
			// Shift before a capital (`Delta`), and the like: the word goes on, and so does its pause.
			if (isModifierKey(event.key)) return
			unnamedKey = event.key === 'Unidentified' || event.key === 'Process'
			if (unnamedKey) return
			if (!typed(event.key, isShortcut(event))) return
			event.preventDefault()
			event.stopPropagation()
		},
		{ capture: true }
	)
	// After an unnamed key, the character it typed, before MathLive's own listener on the keyboard sink
	// inserts it: what the key would have said. (The field's own `input`, which MathLive sends once it has
	// changed, comes from the field itself, not from inside it.)
	field.addEventListener(
		'input',
		(event) => {
			if (!unnamedKey || event.composedPath()[0] === field) return
			unnamedKey = false
			const data = (event as InputEvent).data ?? ''
			// (Several characters at once, a word the keyboard finished: the word typed so far ends there.)
			if ([...data].length !== 1) {
				if (/^[a-zA-Z0-9]+$/.test(data)) goOn(data, previous)
				else run = ''
				beforePrevious = previous
				previous = data.slice(-1)
				return
			}
			const taken = typed(data, false, false)
			// MathLive's own space key stops letters typed next taking the style of what is before them (its
			// `styleBias`); a space from an input method doesn't, so `in` after `5 km` joined the unit, as
			// `\mathrm{kmin}`. Setting no style does what the key does.
			if (data === ' ' && !taken && field.mode === 'math' && field.selectionIsCollapsed) field.applyStyle({})
			if (!taken) return
			event.preventDefault()
			event.stopPropagation()
			// (MathLive empties its sink after each character; this one never reached it.)
			;(event.composedPath()[0] as HTMLElement).textContent = ''
		},
		{ capture: true }
	)
}
