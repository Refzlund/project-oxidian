import { describe, expect, mock, test } from 'bun:test'
import { DEFAULT_NAMES, expand, readEvent, splitOff } from '@oxidian/calendar'
import { Window } from 'happy-dom'
import { fakeVault, obsidianStandIns } from './fake-vault'

/** Notices shown, by text; `hidden` counts the ones hidden. */
const shown: string[] = []
let hidden = 0
/** The Undo buttons the notices carried, latest last. */
const buttons: Array<() => void> = []

mock.module('obsidian', () => ({
	...obsidianStandIns,
	Platform: { isMacOS: false },
	Notice: class {
		constructor(message: unknown) {
			shown.push(typeof message === 'string' ? message : String((message as { text?: string }).text ?? ''))
		}
		hide() {
			hidden++
		}
	}
}))
// A notice fragment: enough of Obsidian's DOM helpers for `record`.
;(globalThis as Record<string, unknown>).createFragment = () => {
	const fragment = { text: '', createSpan: ({ text }: { text: string }) => (fragment.text += text), createEl: () => ({ addEventListener: (_: string, fn: (e: { stopPropagation(): void }) => void) => buttons.push(() => fn({ stopPropagation() {} })) }) }
	return fragment
}

const { CalendarHistory, calendarActive, calendarHistory, historyKey, historyKeys, registerCalendarHistory, registerHistoryKeys } = await import('./history')
const { applyEdit, createEventNote, patchNote, renameNote, trashNote, undoAll, undoCreate } = await import('./apply')
import type { Outcome, Refusal, Undo } from './apply'

/** A value written and taken back: each undo hands back its redo, which hands back the undo. */
function toggle(state: { value: string }, before: string, after: string): Undo {
	const set = (to: string, back: string): Undo => ({
		check: async () => null,
		run: async () => {
			state.value = to
			return { kind: 'done', redo: set(back, to) }
		}
	})
	state.value = after
	return set(before, after)
}

/** An undo that refuses every time it runs, and changes nothing. */
const refusing = (refusal: Refusal): Undo => ({ check: async () => refusal, run: async (): Promise<Outcome> => ({ kind: 'refused', refusal }) })

/** Notices shown from now on. */
function noticesFrom() {
	const start = shown.length
	return () => shown.slice(start)
}

/** Waits for every undo and redo queued so far (an empty redo is a no-op that queues behind them). */
const settled = (history: InstanceType<typeof CalendarHistory>) => history.redo()

describe('the calendar history', () => {
	test('undo takes back the latest write, redo does it again, in order', async () => {
		const history = new CalendarHistory()
		const a = { value: '' }
		const b = { value: '' }
		history.record('Moved A.', toggle(a, 'a0', 'a1'))
		history.record('Moved B.', toggle(b, 'b0', 'b1'))
		await history.undo()
		expect([a.value, b.value]).toEqual(['a1', 'b0'])
		await history.undo()
		expect([a.value, b.value]).toEqual(['a0', 'b0'])
		expect(history.canUndo).toBe(false)
		await history.redo()
		expect([a.value, b.value]).toEqual(['a1', 'b0'])
		await history.redo()
		expect([a.value, b.value]).toEqual(['a1', 'b1'])
		expect(history.canRedo).toBe(false)
		// Redone writes can be undone again.
		await history.undo()
		expect(b.value).toBe('b0')
		expect(shown).toContain('Undone: Moved B')
		expect(shown).toContain('Redone: Moved B')
	})

	test('a new write clears what could be redone', async () => {
		const history = new CalendarHistory()
		const a = { value: '' }
		history.record('Moved A.', toggle(a, 'a0', 'a1'))
		await history.undo()
		history.record('Added C.', toggle({ value: '' }, 'gone', 'there'))
		expect(history.canRedo).toBe(false)
		await history.redo()
		expect(a.value).toBe('a0')
	})

	test("the notice's Undo takes back its own write, even when it is not the latest, and hides the notice", async () => {
		const history = new CalendarHistory()
		const a = { value: '' }
		const b = { value: '' }
		history.record('Moved A.', toggle(a, 'a0', 'a1'))
		const aButton = buttons.at(-1)!
		history.record('Moved B.', toggle(b, 'b0', 'b1'))
		const before = hidden
		aButton()
		await history.undo()
		expect([a.value, b.value]).toEqual(['a0', 'b0'])
		expect(hidden).toBe(before + 2)
		// Pressing it again after Ctrl+Z took it back does nothing.
		aButton()
		await history.redo()
		expect(a.value).toBe('a0')
	})

	test("the notice's Undo shows no second notice when it is done: the button was the feedback", async () => {
		const history = new CalendarHistory()
		const a = { value: '' }
		history.record('Moved A.', toggle(a, 'a0', 'a1'))
		const notices = noticesFrom()
		buttons.at(-1)!()
		// Queued behind the button's undo, with nothing left to undo by then: it only waits for it.
		await history.undo()
		expect([a.value, notices()]).toEqual(['a0', []])
	})

	test('rapid presses run one after another, never interleaved', async () => {
		const history = new CalendarHistory()
		const log: string[] = []
		const slow = (name: string): Undo => ({
			check: async () => null,
			run: async () => {
				log.push(`${name} start`)
				await Bun.sleep(5)
				log.push(`${name} end`)
				return { kind: 'done', redo: slow(name) }
			}
		})
		history.record('One.', slow('one'))
		history.record('Two.', slow('two'))
		void history.undo()
		await history.undo()
		expect(log).toEqual(['two start', 'two end', 'one start', 'one end'])
	})

	test('a write recorded while an undo runs leaves no redo of that undo above it', async () => {
		const history = new CalendarHistory()
		const a = { value: '' }
		const slowA: Undo = {
			check: async () => null,
			run: async () => {
				await Bun.sleep(5)
				a.value = 'a0'
				return { kind: 'done', redo: toggle(a, 'a0', 'a0') }
			}
		}
		a.value = 'a1'
		history.record('Moved A.', slowA)
		const undoing = history.undo()
		// The person drags another event while the undo is writing (it has started, and sleeps 5 ms).
		await Bun.sleep(1)
		history.record('Moved B.', toggle({ value: '' }, 'b0', 'b1'))
		await undoing
		expect(a.value).toBe('a0')
		expect(history.canRedo).toBe(false)
	})

	test('a failed undo says so, once, and keeps the step for another try', async () => {
		const history = new CalendarHistory()
		const errors = console.error
		console.error = () => {}
		const notices = noticesFrom()
		history.record('Broke.', {
			check: async () => null,
			run: async () => {
				throw new Error('disk full')
			}
		})
		await history.undo()
		console.error = errors
		expect(notices().slice(1)).toEqual(['Could not undo Broke: disk full'])
		expect(history.canUndo).toBe(true)
		expect(history.canRedo).toBe(false)
	})

	test('a redo that fails says so once, not twice', async () => {
		const history = new CalendarHistory()
		const errors = console.error
		console.error = () => {}
		const broken: Undo = {
			check: async () => null,
			run: async () => ({
				kind: 'done',
				redo: {
					check: async () => null,
					run: async () => {
						throw new Error('disk full')
					}
				}
			})
		}
		history.record('Moved A.', broken)
		await history.undo()
		const notices = noticesFrom()
		await history.redo()
		console.error = errors
		expect(notices()).toEqual(['Could not redo Moved A: disk full'])
	})
})

describe('a refused undo is shown as refused, never as done', () => {
	const changed: Refusal = { reason: 'A changed since, so it was left as it is.', retry: false }
	const taken: Refusal = { reason: 'a note named A is there now. Move or rename it, then try again.', retry: true }

	test('from Ctrl+Z: the reason is shown, and a step no retry can mend is dropped', async () => {
		const history = new CalendarHistory()
		const notices = noticesFrom()
		history.record('Moved A.', refusing(changed))
		await history.undo()
		expect(notices().slice(1)).toEqual(['Could not undo Moved A: A changed since, so it was left as it is.'])
		expect([history.canUndo, history.canRedo]).toEqual([false, false])
	})

	test("from the notice's button: the refusal is shown too", async () => {
		const history = new CalendarHistory()
		const notices = noticesFrom()
		history.record('Moved A.', refusing(changed))
		buttons.at(-1)!()
		await settled(history)
		expect(notices().slice(1)).toEqual(['Could not undo Moved A: A changed since, so it was left as it is.'])
	})

	test('a refusal the person can clear keeps the step (and its notice), and the next Ctrl+Z tries it again', async () => {
		const history = new CalendarHistory()
		const a = { value: '' }
		let inTheWay = true
		const undo = toggle(a, 'a0', 'a1')
		history.record('Deleted A.', { check: async () => (inTheWay ? taken : null), run: async () => (inTheWay ? { kind: 'refused', refusal: taken } : undo.run()) })
		const before = hidden
		await history.undo()
		expect(shown.at(-1)).toBe('Could not undo Deleted A: a note named A is there now. Move or rename it, then try again.')
		expect([history.canUndo, hidden]).toEqual([true, before])
		inTheWay = false
		await history.undo()
		expect(a.value).toBe('a0')
		expect(shown.at(-1)).toBe('Undone: Deleted A')
	})

	test('a combined undo that cannot put back a part it ran leaves, says what is still undone, and Redo does it again', async () => {
		const history = new CalendarHistory()
		const a = { value: 'a1' }
		let blocked = false
		/** Sets A; its reversal sets it back, refusing while something is in the way. */
		const set = (to: string, back: string): Undo => ({
			check: async () => (blocked ? taken : null),
			run: async () => {
				if (blocked) return { kind: 'refused', refusal: taken }
				a.value = to
				return { kind: 'done', redo: set(back, to) }
			}
		})
		// Written first, so run last: it stops the undo, and a note then stands in the way of putting A back.
		const stopper: Undo = {
			check: async () => null,
			run: async () => {
				blocked = true
				return { kind: 'refused', refusal: changed }
			}
		}
		history.record('Saved A.', undoAll([stopper, set('a0', 'a1')]))
		const errors = console.error
		console.error = () => {}
		const notices = noticesFrom()
		await history.undo()
		console.error = errors
		expect(a.value).toBe('a0')
		expect(notices()).toEqual(['Could not undo Saved A: only part of it was undone. Still undone: a note named A is there now. Move or rename it, then try again. Redo does that part again.'])
		// It can no longer be undone whole; what was undone can be done again.
		expect([history.canUndo, history.canRedo]).toEqual([false, true])
		blocked = false
		await history.redo()
		expect([a.value, history.canUndo]).toEqual(['a1', true])
	})

	test('a combined undo stopped half way is reported as not done', async () => {
		const history = new CalendarHistory()
		const a = { value: '' }
		const stopsWhenRun: Undo = { check: async () => null, run: async () => ({ kind: 'refused', refusal: changed }) }
		history.record('Saved A.', undoAll([stopsWhenRun, toggle(a, 'a0', 'a1')]))
		const notices = noticesFrom()
		await history.undo()
		expect(notices()).toEqual(['Could not undo Saved A: A changed since, so it was left as it is.'])
		expect(a.value).toBe('a1')
	})
})

describe('undo chains on a vault, with the real writes', () => {
	test('add, delete, Ctrl+Z, Ctrl+Z: the event is gone, and both steps said so (P1)', async () => {
		const vault = fakeVault()
		const history = new CalendarHistory()
		const made = await createEventNote(vault.app, '', 'Dentist', { Start: '2027-02-03T14:30' }, '')
		history.record('Added Dentist.', await undoCreate(vault.app, made.file))
		history.record('Deleted Dentist.', await trashNote(vault.app, made.file))
		const notices = noticesFrom()
		await history.undo()
		expect(vault.files.has('Dentist.md')).toBe(true)
		await history.undo()
		expect(notices()).toEqual(['Undone: Deleted Dentist', 'Undone: Added Dentist'])
		expect(vault.files.has('Dentist.md')).toBe(false)
	})

	test('a delete whose path a synced note took is refused and kept, with the only copy of its text, until the way is clear (P2)', async () => {
		const vault = fakeVault()
		const history = new CalendarHistory()
		const file = vault.add('Gym.md', { Start: '2027-02-03' }, 'my notes\n')
		const text = vault.text('Gym.md')
		history.record('Deleted Gym.', await trashNote(vault.app, file as never))
		vault.add('Gym.md', { Start: '2027-05-01' }, 'someone else\n')
		const notices = noticesFrom()
		await history.undo()
		expect(notices()).toEqual(['Could not undo Deleted Gym: a note named Gym is there now. Move or rename it, then try again.'])
		expect([history.canUndo, history.canRedo]).toEqual([true, false])
		vault.remove('Gym.md')
		await history.undo()
		expect(vault.text('Gym.md')).toBe(text)
	})

	test('R2: a title edit whose note changed since, with a new note at the old name, is refused as changed and dropped', async () => {
		const vault = fakeVault()
		const history = new CalendarHistory()
		const file = vault.add('Gym.md', { Start: '2026-12-15T18:00', End: '2026-12-15T19:00', Repeat: 'Every week on Tue and Thu' })
		// As the editor saves a new title: the Title property, then the note renamed to it.
		const undoTitle = await patchNote(vault.app, file as never, { set: { Title: 'Gym class' }, remove: [], add: {}, drop: {} }, DEFAULT_NAMES)
		history.record('Saved Gym class.', undoAll([undoTitle, await renameNote(vault.app, file as never, 'Gym class.md')]))
		// The phone retitles it again, and a new note named Gym appears.
		vault.files.get('Gym class.md')!.frontmatter!.Title = 'Gym evening class'
		vault.add('Gym.md', {}, 'unrelated\n')
		const notices = noticesFrom()
		await history.undo()
		// Not "move the note named Gym", which would only meet this refusal once the person had.
		expect(notices()).toEqual(['Could not undo Saved Gym class: Gym class changed since, so it was left as it is.'])
		expect(history.canUndo).toBe(false)
		expect(vault.text('Gym.md')).toBe('---\n{}\n---\nunrelated\n')
	})

	test('split off, delete the split, Ctrl+Z, Ctrl+Z: the day shows once (P3)', async () => {
		const vault = fakeVault()
		const history = new CalendarHistory()
		vault.addFolder('Calendar')
		const gym = { Start: '2026-12-15T18:00', End: '2026-12-15T19:00', Repeat: 'Every week on Tue and Thu' }
		const file = vault.add('Calendar/Gym.md', structuredClone(gym))
		const event = readEvent(gym, 'Gym')!
		const occurrence = expand(event, '2026-12-17', '2026-12-17', 'UTC')[0]
		const applied = await applyEdit(vault.app, file as never, splitOff(event, gym, 'Gym', occurrence), DEFAULT_NAMES)
		history.record('Made Gym on 2026-12-17 its own note.', applied.undo)
		history.record('Deleted Gym.', await trashNote(vault.app, applied.created!))
		const notices = noticesFrom()
		await history.undo()
		await history.undo()
		const series = readEvent(vault.files.get('Calendar/Gym.md')!.frontmatter!, 'Gym')!
		expect(vault.files.has(applied.created!.path)).toBe(false)
		expect(expand(series, '2026-12-17', '2026-12-17', 'UTC')).toHaveLength(1)
		expect(notices()).toEqual(['Undone: Deleted Gym', 'Undone: Made Gym on 2026-12-17 its own note'])
		expect(history.canRedo).toBe(true)
	})
})

describe('the keys', () => {
	const key = (k: string, mods: Partial<Record<'ctrlKey' | 'metaKey' | 'shiftKey' | 'altKey', boolean>> = {}) => ({ key: k, ctrlKey: false, metaKey: false, shiftKey: false, altKey: false, ...mods })

	test('Ctrl+Z undoes; Ctrl+Y and Ctrl+Shift+Z redo; Cmd on a Mac, and no other modifier with it', () => {
		expect(historyKey(key('z', { ctrlKey: true }), false)).toBe('undo')
		expect(historyKey(key('Z', { ctrlKey: true, shiftKey: true }), false)).toBe('redo')
		expect(historyKey(key('y', { ctrlKey: true }), false)).toBe('redo')
		expect(historyKey(key('z', { metaKey: true }), true)).toBe('undo')
		expect(historyKey(key('z', { metaKey: true, shiftKey: true }), true)).toBe('redo')
		expect(historyKey(key('z', { ctrlKey: true }), true)).toBeNull()
		expect(historyKey(key('z', { metaKey: true, ctrlKey: true }), true)).toBeNull()
		expect(historyKey(key('z', { ctrlKey: true, metaKey: true }), false)).toBeNull()
		expect(historyKey(key('z'), false)).toBeNull()
		expect(historyKey(key('z', { ctrlKey: true, altKey: true }), false)).toBeNull()
		expect(historyKey(key('x', { ctrlKey: true }), false)).toBeNull()
	})

	/** The active tab is a Bases tab showing a calendar, with the text fields a view (or a note in it) can hold. */
	const calendarTab = `
		<div class="workspace-leaf mod-active"><div class="workspace-leaf-content" data-type="bases"><div class="view-content">
			<div class="oxc-root">
				<input id="search"><textarea id="notes"></textarea>
				<div id="editor" contenteditable="true"><span id="in-editor">text</span></div>
				<div id="plain-editor" contenteditable="plaintext-only"></div>
			</div>
		</div></div></div>`

	/**
	 * A window whose keydowns reach the handler as the plugin attaches it (the document, capture phase),
	 * keeping what the handler hands back so a press can wait for the step it started.
	 */
	function calendarWindow(history: InstanceType<typeof CalendarHistory>, body = calendarTab) {
		const window = new Window()
		const doc = window.document as unknown as Document
		doc.body.innerHTML = body
		const onKey = historyKeys(history, calendarActive, false)
		let pending: Promise<void> | undefined
		doc.addEventListener('keydown', (event) => (pending = onKey(event)), { capture: true })
		/** Presses a key on an element; resolves, with the event, once any step it started is written. */
		const press = async (init: { key: string; ctrlKey?: boolean; shiftKey?: boolean; repeat?: boolean }, on = '.oxc-root') => {
			pending = undefined
			const event = new window.KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }) as unknown as KeyboardEvent
			doc.querySelector(on)!.dispatchEvent(event)
			await pending
			return event
		}
		return { window, doc, press }
	}

	test('on a calendar, Ctrl+Z undoes and Ctrl+Y / Ctrl+Shift+Z redo, from the key alone', async () => {
		const history = new CalendarHistory()
		const a = { value: '' }
		history.record('Moved A.', toggle(a, 'a0', 'a1'))
		const { press } = calendarWindow(history)
		const undo = await press({ key: 'z', ctrlKey: true })
		expect([a.value, undo.defaultPrevented]).toEqual(['a0', true])
		await press({ key: 'y', ctrlKey: true })
		expect(a.value).toBe('a1')
		await press({ key: 'z', ctrlKey: true })
		await press({ key: 'Z', ctrlKey: true, shiftKey: true })
		expect(a.value).toBe('a1')
	})

	test('in a text field, the key is left to it: inputs, and any editable element (CodeMirror is one)', async () => {
		const history = new CalendarHistory()
		const a = { value: '' }
		history.record('Moved A.', toggle(a, 'a0', 'a1'))
		const { press } = calendarWindow(history)
		for (const field of ['#search', '#notes', '#editor', '#in-editor', '#plain-editor']) {
			const event = await press({ key: 'z', ctrlKey: true }, field)
			expect([field, event.defaultPrevented]).toEqual([field, false])
		}
		expect(a.value).toBe('a1')
	})

	test('a key something earlier already took (defaultPrevented) is left alone', async () => {
		const history = new CalendarHistory()
		const a = { value: '' }
		history.record('Moved A.', toggle(a, 'a0', 'a1'))
		const { window, press } = calendarWindow(history)
		window.addEventListener('keydown', (event) => event.preventDefault(), { capture: true })
		await press({ key: 'z', ctrlKey: true })
		expect(a.value).toBe('a1')
	})

	test('under a modal, or with another tab active, the key is left alone', async () => {
		const history = new CalendarHistory()
		const a = { value: '' }
		history.record('Moved A.', toggle(a, 'a0', 'a1'))
		const modal = calendarWindow(history, `${calendarTab}<div class="modal-container"></div>`)
		expect((await modal.press({ key: 'z', ctrlKey: true })).defaultPrevented).toBe(false)
		const elsewhere = calendarWindow(history, calendarTab.replace('mod-active', ''))
		expect((await elsewhere.press({ key: 'z', ctrlKey: true })).defaultPrevented).toBe(false)
		expect(a.value).toBe('a1')
	})

	test('as the plugin wires them (registerCalendarHistory): a calendar tab steps the shared history, a note tab does not', async () => {
		const window = new Window()
		const doc = window.document as unknown as Document
		let pending: unknown
		// The plugin's `registerDomEvent`, keeping what the handler hands back so a press can wait for its step.
		const host = {
			registerDomEvent: (target: Document, type: 'keydown', handler: (event: KeyboardEvent) => unknown, options: AddEventListenerOptions) =>
				target.addEventListener(type, (event) => (pending = handler(event)), options),
			registerEvent: () => {},
			app: { workspace: { onLayoutReady: () => {}, iterateAllLeaves: () => {}, on: () => ({}) } }
		}
		registerCalendarHistory(host as never, doc, false)
		const a = { value: '' }
		calendarHistory.record('Moved A.', toggle(a, 'a0', 'a1'))
		const press = async () => {
			pending = undefined
			const event = new window.KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true, cancelable: true }) as unknown as KeyboardEvent
			doc.body.firstElementChild!.dispatchEvent(event)
			await pending
			return event
		}

		doc.body.innerHTML = '<div class="workspace-leaf mod-active"><div class="workspace-leaf-content" data-type="markdown"><div class="internal-embed bases-embed"><div class="oxc-root"></div></div></div></div>'
		expect([(await press()).defaultPrevented, a.value]).toEqual([false, 'a1'])
		doc.body.innerHTML = calendarTab
		expect([(await press()).defaultPrevented, a.value]).toEqual([true, 'a0'])
	})

	test('held down, the repeats are taken but undo nothing: one press, one step', async () => {
		const history = new CalendarHistory()
		const a = { value: '' }
		const b = { value: '' }
		history.record('Moved A.', toggle(a, 'a0', 'a1'))
		history.record('Moved B.', toggle(b, 'b0', 'b1'))
		const { press } = calendarWindow(history)
		await press({ key: 'z', ctrlKey: true })
		const repeat = await press({ key: 'z', ctrlKey: true, repeat: true })
		expect([a.value, b.value, repeat.defaultPrevented]).toEqual(['a1', 'b0', true])
	})
})

describe('which tab is a calendar', () => {
	/** A document holding the given workspace markup. */
	const page = (html: string) => {
		const doc = new Window().document as unknown as Document
		doc.body.innerHTML = html
		return doc
	}

	test('the active tab is a Bases tab showing a calendar view', () => {
		expect(calendarActive(page('<div class="workspace-leaf mod-active"><div class="workspace-leaf-content" data-type="bases"><div class="view-content"><div class="oxc-root"></div></div></div></div>'))).toBe(true)
	})

	test('not: a note with a calendar base embedded in it, which keeps its own Ctrl+Z', () => {
		expect(calendarActive(page('<div class="workspace-leaf mod-active"><div class="workspace-leaf-content" data-type="markdown"><div class="internal-embed bases-embed"><div class="oxc-root"></div></div></div></div>'))).toBe(false)
	})

	test('not: a calendar in a tab that is not the active one', () => {
		expect(calendarActive(page('<div class="workspace-leaf"><div class="workspace-leaf-content" data-type="bases"><div class="oxc-root"></div></div></div><div class="workspace-leaf mod-active"><div class="workspace-leaf-content" data-type="markdown"></div></div>'))).toBe(false)
	})

	test('not: a Bases tab showing another view (a table)', () => {
		expect(calendarActive(page('<div class="workspace-leaf mod-active"><div class="workspace-leaf-content" data-type="bases"><div class="bases-table"></div></div></div>'))).toBe(false)
	})
})

describe('listening in every window', () => {
	test('the main window, the pop-outs already open, and each one opened later: once each', () => {
		const main = { name: 'main' } as unknown as Document
		const popout = { name: 'pop-out open at enable' } as unknown as Document
		const later = { name: 'pop-out opened later' } as unknown as Document
		const listened: Array<{ doc: Document; type: string; capture: unknown }> = []
		let windowOpened: ((win: unknown, window: { document: Document }) => void) | null = null
		const leafIn = (doc: Document) => ({ getContainer: () => ({ doc }) })
		const host = {
			registerDomEvent: (doc: Document, type: string, _: unknown, options: { capture?: boolean }) => listened.push({ doc, type, capture: options.capture }),
			registerEvent: () => {},
			app: {
				workspace: {
					onLayoutReady: (callback: () => void) => callback(),
					iterateAllLeaves: (callback: (leaf: unknown) => void) => [leafIn(main), leafIn(popout), leafIn(popout)].forEach(callback),
					on: (_: string, callback: typeof windowOpened) => {
						windowOpened = callback
						return {}
					}
				}
			}
		}
		registerHistoryKeys(host as never, main, () => {})
		windowOpened!({}, { document: later })
		windowOpened!({}, { document: popout })
		expect(listened).toEqual([main, popout, later].map((doc) => ({ doc, type: 'keydown', capture: true })))
	})
})
