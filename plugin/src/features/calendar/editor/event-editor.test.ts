import { afterAll, afterEach, beforeAll, expect, test } from 'bun:test'
import { pressEnter } from '../../../testing/dialog-stand-in'
import { compileComponent, type CompiledComponent } from '../../../testing/rune-modules'
import { settle, useTestDom, window } from '../../maths-editor/test-dom'
import { formFromDraft, type EventForm } from './event-form'

useTestDom()
Object.assign(globalThis, { KeyboardEvent: window.KeyboardEvent, Text: window.Text, Comment: window.Comment, HTMLTemplateElement: window.HTMLTemplateElement })
/** Obsidian's own `setAttr`, which the colour button uses. */
const { prototype } = window.HTMLElement as unknown as typeof HTMLElement
const setAttr = prototype.setAttr
beforeAll(() => {
	prototype.setAttr = function (name, value) {
		this.setAttribute(name, String(value))
	}
})
afterAll(() => void (prototype.setAttr = setAttr))

let view: CompiledComponent<Record<string, unknown>>
beforeAll(async () => void (view = await compileComponent(import.meta.dir, 'EventEditor')), 60_000)
afterAll(() => view.remove())

let close = () => {}
afterEach(() => close())

/** Opens a new event with a title filled in, as "More options…" does; the titles it is saved with are added to `saved`. */
async function openNew(saved: string[]) {
	const target = document.createElement('div')
	document.body.append(target)
	const unmount = view.mount(target, {
		initial: formFromDraft({ start: '2026-03-02', startMinutes: 540, title: 'Practice' }),
		isNew: true,
		atOccurrence: false,
		automaticColor: 'red',
		defaultsFor: () => ({ words: '', entries: [] }),
		noteName: 'New event',
		preview: null,
		zones: [],
		location: null,
		mobile: false,
		onsave: async (form: EventForm) => saved.push(form.title) > 0,
		oncancel: () => {},
		onsplit: null,
		onopen: null
	})
	close = () => (unmount(), target.remove())
	await settle(20)
}

test('the Enter that opened a new event does not save it while it is held, and a new one does', async () => {
	const saved: string[] = []
	await openNew(saved)
	expect((document.activeElement as HTMLInputElement).value).toBe('Practice')
	for (let i = 0; i < 5; i++) pressEnter(true)
	await settle()
	expect(saved).toEqual([])
	pressEnter()
	await settle()
	expect(saved).toEqual(['Practice'])
})
