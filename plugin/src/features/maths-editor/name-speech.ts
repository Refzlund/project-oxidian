/*
	──────────────────────────────
	   What a screen reader hears of a name's box
	──────────────────────────────
	MathLive 0.111.4 speaks a macro by its command, looked up in its own default macros and never the
	field's (`atomToSpeakableFragment`), so a name's box (`latex-edit.ts`, `nameBox`) would be heard as
	"oxidianName". MathLive tells each announcement first (a cancellable `announce` event on the field),
	then writes it: into the live region (`[role=status]`) and, for the whole formula, into the keyboard
	sink's `aria-label`. Right after, each "oxidianName" there is replaced by the name it stands for: the
	name alone, as MathLive speaks `\operatorname{budget}`.

	→ GOTCHA: MathLive leaves its speech markup (`<mark name="…"/>`, `<break time="…"/>`) in that text
	  when no markup is asked for: it strips it only when `textToSpeechMarkup` is set
	  (`atomToSpeakableText`). A screen reader would read the tags, so they are taken out here too.
	→ NOTE: which names, in order: for a deletion, those the edit removed (the field's names just before
	  it, at `beforeinput`, less those after); otherwise those just before the caret (MathLive speaks the
	  atom the caret has just passed). One not found is heard as "variable". (MathLive announces a
	  selection only when Tab leaps onto a box to fill or a text, never onto a name.)
	→ NOTE: a formula drawn where no field is open (a note's, a sheet's) is heard the same way, from its
	  label (`spokenLatex`).
*/

import type { MathfieldElement } from 'mathlive'
import { fieldLatex, nameBox, nameBoxNames } from './latex-edit'
import type { MathRuntime } from './mathlive-runtime'

/** The word MathLive speaks for a name's box: its command, without the backslash (a digit may touch it: `2oxidianName`). */
const boxWord = new RegExp(`(?<![A-Za-z])${nameBox}(?![A-Za-z])`, 'g')

/**
 * @description Speech MathLive wrote, made readable: its markup taken out, and each name's box spoken as
 * the name it stands for.
 * @param spoken - MathLive's text for the live region or the label
 * @param names - the names of the boxes it speaks, in order; a box past them is "variable"
 * @example spokenNames('2<mark name="a"/>oxidianName plus 1', ['budget']) // '2 budget plus 1'
 */
export function spokenNames(spoken: string, names: readonly string[]): string {
	let next = 0
	return spoken
		.replace(/<[^>]*>/g, '')
		.replace(boxWord, () => ` ${names[next++] ?? 'variable'} `)
		.replace(/ {2,}/g, ' ')
		.replace(/^ /, '')
}

/**
 * @description What a screen reader hears of a formula drawn where no field is open (a note's, a sheet's,
 * whose drawing is labelled with it): MathLive's speech for it, made readable as a field's is
 * (`spokenNames`: its markup out, a name's box as its name).
 * @param runtime - MathLive, loaded
 * @param latex - the formula, as between its dollars
 * @returns '' for an empty formula
 * @example spokenLatex(runtime, '\\frac12') // "half"
 */
export function spokenLatex(runtime: Pick<MathRuntime, 'mathlive'>, latex: string): string {
	const shown = fieldLatex(latex)
	return spokenNames(runtime.mathlive.convertLatexToSpeakableText(shown), nameBoxNames(shown)).trim()
}

/**
 * @description The names `before` holds that `after` doesn't: what an edit removed, in order.
 * @param before - the names before the edit
 * @param after - the names after it
 */
function removedNames(before: readonly string[], after: readonly string[]): string[] {
	const left = [...after]
	return before.filter((name) => {
		const kept = left.indexOf(name)
		if (kept !== -1) left.splice(kept, 1)
		return kept === -1
	})
}

/**
 * @description The names of the boxes an announcement speaks, in order (see the file note).
 * @param field - the field, as the announcement left it
 * @param command - the announcement (`move`, `delete`, …)
 * @param before - the field's names just before its last edit
 * @param count - how many boxes the announcement speaks
 */
function namesSpoken(field: MathfieldElement, command: string, before: readonly string[], count: number): string[] {
	if (command === 'delete') return removedNames(before, nameBoxNames(field.getValue('latex')))
	return nameBoxNames(field.getValue(0, field.position, 'latex')).slice(-count)
}

/** How many name's boxes a piece of MathLive's speech speaks. */
const boxesIn = (spoken: string): number => spoken.match(boxWord)?.length ?? 0

/**
 * @description Makes what a screen reader hears of a field speak its names' boxes as their names, and
 * without MathLive's speech markup (see the file note). Side effects: listeners on the field; after each
 * announcement, its live region's text and its keyboard sink's label.
 * @param field - a field just made
 */
export function speakNames(field: MathfieldElement) {
	let before: string[] = []
	field.addEventListener('beforeinput', () => {
		before = nameBoxNames(field.getValue('latex'))
	})
	field.addEventListener('announce', (event) => {
		const { command } = (event as CustomEvent<{ command: string }>).detail
		// MathLive writes the announcement once this event is dispatched, in the same task.
		queueMicrotask(() => {
			const live = field.shadowRoot?.querySelector('[role=status]')
			const spoken = live?.textContent
			if (live && spoken) live.textContent = spokenNames(spoken, namesSpoken(field, command, before, boxesIn(spoken)))
			const sink = field.shadowRoot?.querySelector('.ML__keyboard-sink')
			const label = sink?.getAttribute('aria-label')
			if (sink && label) sink.setAttribute('aria-label', spokenNames(label, nameBoxNames(field.getValue('latex'))))
		})
	})
}
