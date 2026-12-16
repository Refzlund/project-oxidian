import { afterEach, describe, expect, test } from 'bun:test'
import type { EditorView } from '@codemirror/view'
import { mathJobsFixture } from '../math/jobs-fixture'
import type { JobRef } from '../math/jobs'
import { doc } from '../../testing/obsidian-dom'
import { editorState } from '../formatting/test-editor'
import type { Answer } from './evaluate'
import { pendingAnswerDecorations } from './live-preview'
import { shownPending, tryAgainButton } from './render'
import type { Query } from './scan'

/*
	How an answer still being worked out is shown: which ones show at all, Live Preview's widget, and the
	Try again button every place shares (notes, drawing texts, spreadsheet cells).
*/

const working: JobRef = { key: 'k', state: 'working' }
const query = (overrides: Partial<Query> = {}): Query => ({ expression: 'MATHJS.EVALUATE("x")', start: 0, end: 22, answerAt: 22, needsSpace: true, ...overrides }) as Query
const pending = (job: JobRef, overrides: Partial<Query> = {}): Answer => ({ query: query(overrides), result: { error: 'Working on the answer…', job } })

let engine: ReturnType<typeof mathJobsFixture> | null = null
afterEach(() => {
	engine?.dispose()
	engine = null
})

describe('which pending answers show', () => {
	test('one working past its quiet moments, and one that gave up; not a quiet one, nor one already written in', () => {
		expect(shownPending(pending(working))).toBe(working)
		expect(shownPending(pending({ key: 'k', state: 'gave-up' }))?.state).toBe('gave-up')
		expect(shownPending(pending({ ...working, quiet: true }))).toBeNull()
		expect(shownPending(pending(working, { written: true }))).toBeNull()
		expect(shownPending({ query: query(), result: { value: 4 } })).toBeNull()
	})
})

describe('Live Preview', () => {
	/** Enough of a view for the decorations: the whole note is visible. */
	const viewOf = (text: string) => {
		const state = editorState(text, [], true)
		const whole = { from: 0, to: state.doc.length }
		return { state, viewport: whole, visibleRanges: [whole] } as unknown as EditorView
	}

	test('puts "working…" where the answer goes, spaced as the answer would be; nothing for a quiet one', () => {
		const text = 'MATHJS.EVALUATE("x") ='
		const [decoration] = pendingAnswerDecorations(viewOf(text), [pending(working), pending({ ...working, quiet: true })])
		expect(decoration.from).toBe(22)
		const widget = decoration.value.spec.widget as { toDOM(view: EditorView): HTMLElement; ignoreEvent(): boolean }
		const el = widget.toDOM(viewOf(text))
		expect(el.outerHTML).toBe('<span class="oxidian-answer oxidian-answer--pending" aria-label="Working on the answer…"> working…</span>')
		expect(widget.ignoreEvent()).toBe(true)
		// A press on it neither moves the cursor nor inserts anything.
		const press = new (doc.defaultView as unknown as typeof window).MouseEvent('mousedown', { cancelable: true })
		el.dispatchEvent(press)
		expect(press.defaultPrevented).toBe(true)
	})
})

describe('the Try again button', () => {
	test('runs the job again with double the time on a click (Enter and Space click a button too)', async () => {
		engine = mathJobsFixture()
		const answer = engine.jobs.result('mathjs.evaluate', ['slow'])
		engine.start()
		engine.advance(10_000)
		await Bun.sleep(0)
		const button = tryAgainButton({ key: 'job' in answer ? answer.job.key : '', state: 'gave-up' })
		expect(button.outerHTML).toBe('<button class="oxidian-try-again" type="button">Try again</button>')
		button.click()
		engine.start()
		expect(engine.sent()).toHaveLength(2)
		engine.advance(15_000)
		await Bun.sleep(0)
		expect(engine.jobs.result('mathjs.evaluate', ['slow']).state).toBe('working')
	})

	test('keeps its presses from what it sits in: an editor, a drawing capturing the pointer, a grid selecting or editing a cell', () => {
		const around = doc.createElement('div')
		const reached: string[] = []
		for (const kind of ['pointerdown', 'mousedown', 'dblclick', 'click']) around.addEventListener(kind, () => reached.push(kind))
		const button = around.appendChild(tryAgainButton(working))
		const events = doc.defaultView as unknown as typeof window
		for (const kind of ['pointerdown', 'mousedown', 'dblclick', 'click']) button.dispatchEvent(new events.MouseEvent(kind, { bubbles: true, cancelable: true }))
		expect(reached).toEqual([])
	})
})
