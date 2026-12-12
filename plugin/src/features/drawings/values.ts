import type { Answer, Evaluation } from '../variables/evaluate'
import { evaluate, formatValue, parseExpression, toNumber, type Resolver, type Result } from '../variables/expression'
import { withVolatile, type VolatilePlaces } from '../variables/volatile'
import type { DrawingScan, Scan } from '../variables/scan'
import { isColor } from '../../shared/colors'
import { bindableKeys, type BindableKey, type DrawingElement } from './model'

/** What a drawing needs from the note's evaluation. */
export interface DrawingValues {
	/** Each text's scan, placed in the note (by element id). */
	texts: Map<string, Scan>
	/** Answers to each text's `... =` calculations. */
	answers: Map<string, Answer[]>
	/** Values for shape settings: as at the end of the drawing. */
	at: number
	evaluation: Evaluation
	/**
	 * What RAND and NOW read in shape settings, by place: the note's (`VariablesService.volatileAt`), so the
	 * redraw each arriving answer causes reads the same ones. Absent: the real ones.
	 */
	volatileAt?: VolatilePlaces
}

/** @param volatileAt - what RAND and NOW read in shape settings (see `DrawingValues`) */
export function drawingValues(drawing: DrawingScan, evaluation: Evaluation, volatileAt?: VolatilePlaces): DrawingValues {
	const texts = new Map<string, Scan>()
	const answers = new Map<string, Answer[]>()
	for (const { id, scan } of drawing.texts) {
		texts.set(id, scan)
		answers.set(
			id,
			// The note's own answer logic, so `=SUM(…)` formulas and calculations answer exactly as in notes.
			scan.queries.map((query) => ({ query, result: evaluation.answer(query) }))
		)
	}
	return { texts, answers, at: drawing.to, evaluation, ...(volatileAt && { volatileAt }) }
}

/**
 * Works out one shape setting's expression, as seen at the end of the drawing.
 * @param element - the shape's id: two shapes with the same expression read RAND apart
 */
export function bindingResult(expression: string, values: Pick<DrawingValues, 'at' | 'evaluation' | 'volatileAt'>, element = ''): Result {
	const resolver: Resolver = {
		variable: (name) => values.evaluation.valueAt(name, values.at),
		reference: (target) => values.evaluation.resolve(target, values.at),
		// `{{=…}}` and `{{$x = …}}` in a setting: worked out as the note works them out at that place.
		calculation: (target) => values.evaluation.resolve(target, values.at)
	}
	return withVolatile(values.volatileAt?.(`${element} ${expression}`), () => evaluate(parseExpression(expression), resolver))
}

/** Settings driven by a value can't be changed by dragging: they keep their saved value. */
export function keepBound<T extends DrawingElement>(original: DrawingElement, next: T): T {
	if (!original.bind) return next
	const out: Record<string, unknown> = { ...next }
	for (const key of bindableKeys) if (original.bind[key]?.trim()) out[key] = original[key]
	return out as T
}

export interface Bound {
	element: DrawingElement
	/** Settings whose expression couldn't be worked out, with the reason. They keep their saved value. */
	errors: Partial<Record<BindableKey, string>>
}

/**
 * The element as shown: each bound setting replaced by its expression's value. A setting that doesn't
 * work out keeps the saved value (the last good one, since the editor saves what it showed).
 */
export function applyBindings(element: DrawingElement, result: (expression: string) => Result): Bound {
	const bind = element.bind
	if (!bind) return { element, errors: {} }
	const shown: Record<string, unknown> = { ...element }
	const errors: Bound['errors'] = {}
	for (const key of bindableKeys) {
		const expression = bind[key]
		if (typeof expression !== 'string' || !expression.trim()) continue
		const r = result(expression)
		if ('error' in r) {
			errors[key] = r.error
			continue
		}
		if (key === 'stroke' || key === 'fill') {
			const color = typeof r.value === 'string' ? r.value.trim() : formatValue(r.value)
			if (isColor(color)) shown[key] = color
			else errors[key] = `"${color}" is not a colour`
			continue
		}
		const n = toNumber(r.value)
		if (n === null || !Number.isFinite(n)) {
			errors[key] = `${formatValue(r.value)} is not a number`
			continue
		}
		shown[key] = (key === 'w' || key === 'h') && n < 0 ? 0 : n
	}
	return { element: shown as DrawingElement, errors }
}
