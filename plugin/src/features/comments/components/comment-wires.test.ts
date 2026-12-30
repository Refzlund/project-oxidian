import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { workHeld } from '../../../shared/held-work'
import { compileComponent, type CompiledComponent } from '../../../testing/rune-modules'
import { pressEnter } from '../../../testing/dialog-stand-in'
import { settle, useTestDom, window } from '../../maths-editor/test-dom'

/*
	The comments' components wired to the pane and the shared context, as they run on the page (compiled for
	bun, mounted on happy-dom, with stand-ins for the pane and the context): a dragged pin is placed by the
	pane and dropped through it, and given up when it goes away mid-drag; the `@` list says why it is empty;
	and the user is offered for `@` like anyone else.
*/

useTestDom()

type Props = Record<string, unknown>
let pinLayer: CompiledComponent<Props>
let mentionList: CompiledComponent<Props>
let replyBox: CompiledComponent<Props>
/** Svelte's browser build's `flushSync`, the runtime the components run on: a re-render after each event. */
let flushSync: () => void

beforeAll(async () => {
	// Svelte's client runtime reads these of the page as it loads.
	const page = window as unknown as Record<string, unknown>
	Object.assign(globalThis, { Text: page.Text, Comment: page.Comment, HTMLTemplateElement: page.HTMLTemplateElement, HTMLMediaElement: page.HTMLMediaElement })
	const svelte = Bun.resolveSync('svelte/package.json', import.meta.dir).replace(/package\.json$/, 'src/index-client.js')
	flushSync = (await import(svelte)).flushSync
	pinLayer = await compileComponent<Props>(import.meta.dir, 'PinLayer')
	mentionList = await compileComponent<Props>(import.meta.dir, 'MentionList')
	replyBox = await compileComponent<Props>(import.meta.dir, 'ReplyBox')
	// (Compiling takes seconds while the whole suite loads: past bun's 5 s for a hook.)
}, 30_000)
afterAll(() => {
	pinLayer.remove()
	mentionList.remove()
	replyBox.remove()
})

/** A fresh element on the page to mount into. */
function target(): Element {
	const doc = window.document as unknown as Document
	const el = doc.createElement('div')
	doc.body.appendChild(el)
	return el
}

const look = (_by: string, name: string) => ({ name, color: '#7c3aed', removed: false })
const arthur = { personId: 'p-arthur', name: 'Arthur', admin: false, removed: false }

describe('a pin dragged in a drawing (PinLayer)', () => {
	/** A pane in pins mode with one pin, recording what the pins ask of it. */
	function pane(asked: string[]) {
		return {
			shown: true,
			open: null,
			ctx: { look },
			host: { movePin: () => asked.push('host.movePin') },
			placed: [{ id: 't1', x: 100, y: 200, at: { x: 100, y: 224 }, anchor: { look: 'pin' }, unread: false, thread: { by: 'p', name: 'Arthur', resolved: false, messages: [{ by: 'p', name: 'Arthur' }] } }],
			pinPressed: () => asked.push('pressed'),
			setHover: () => {},
			dragPin: (id: string, dx: number, dy: number) => asked.push(`drag ${id} ${dx},${dy}`),
			dropPin: (id: string) => asked.push(`drop ${id}`),
			cancelDrag: () => asked.push('cancel')
		}
	}

	/** Presses the pin and moves it by (30, -20) with the button held. */
	function drag(el: Element) {
		const button = el.querySelector('button')!
		const fire = (type: string, x: number, y: number, buttons: number) => {
			button.dispatchEvent(new window.PointerEvent(type, { bubbles: true, pointerId: 1, button: 0, buttons, clientX: x, clientY: y }) as unknown as Event)
			flushSync()
		}
		fire('pointerdown', 10, 10, 1)
		fire('pointermove', 40, -10, 1)
		return { button, fire }
	}

	test('the pane is told where the pin is while it moves, and the drop goes through the pane (mutant: no `ondragmove`)', () => {
		const asked: string[] = []
		const el = target()
		const unmount = pinLayer.mount(el, { pane: pane(asked) })
		const { fire } = drag(el)
		fire('pointerup', 40, -10, 0)
		expect(asked).toEqual(['drag t1 30,-20', 'drop t1'])
		unmount()
	})

	test('pins taken away mid-drag (comments hidden, the thread deleted) give the drag up in the pane', () => {
		const asked: string[] = []
		const el = target()
		const unmount = pinLayer.mount(el, { pane: pane(asked) })
		drag(el)
		unmount()
		expect(asked).toEqual(['drag t1 30,-20', 'cancel'])
	})
})

describe('the `@` list (MentionList)', () => {
	/** The list's empty message, for a context that can mention or not and has no people loaded. */
	function emptyMessage(canMention: boolean): string {
		const el = target()
		const ctx = { canMention, people: [], look, audience: { cannotSee: () => false } }
		const unmount = mentionList.mount(el, { ctx, people: [], active: 0, onpick: () => {} })
		const text = el.querySelector('.oxidian-comments-empty')?.textContent ?? ''
		unmount()
		return text
	}

	test('with sync on, an empty list says nobody matches, even before the people list loads (mutant: `ctx.people.length`)', () => {
		expect(emptyMessage(true)).toBe('Nobody by that name')
	})

	test('without sync it says mentions need it', () => {
		expect(emptyMessage(false)).toBe('Mentions need Oxidian sync')
	})
})

describe('the reply box (ReplyBox)', () => {
	const ctx = {
		canMention: true,
		people: [arthur],
		look,
		me: () => ({ by: 'p-arthur', name: 'Arthur' }),
		mentionable: (query: string) => [arthur].filter((p) => p.name.toLowerCase().includes(query.toLowerCase())),
		audience: { cannotSee: () => false }
	}

	test("typing `@` and the user's own name offers the user (mutant: the box filters the user back out)", () => {
		const el = target()
		const unmount = replyBox.mount(el, { ctx, onsend: async () => true })
		const field = el.querySelector('textarea')!
		field.value = '@Arth'
		field.setSelectionRange(5, 5)
		field.dispatchEvent(new window.Event('input', { bubbles: true }) as unknown as Event)
		flushSync()
		expect([...el.querySelectorAll('.oxidian-comments-mention-option')].map((option) => option.lastElementChild?.textContent)).toEqual(['Arthur'])
		unmount()
	})

	test('words in the box are held until they are sent; a message being edited, once it is another than it was', async () => {
		const held = () => workHeld().includes('a comment being written')
		const reply = box({}, ' ')
		expect(held()).toBe(false)
		reply.end()
		const written = box({}, 'Looks good')
		expect(held()).toBe(true)
		written.field.focus()
		await written.enter()
		expect([written.sent, held()]).toEqual([['Looks good'], false])
		written.end()

		const edited = box({ initial: 'Looks good' })
		expect(held()).toBe(false)
		edited.end()
		const changed = box({ initial: 'Looks good' }, 'Looks bad')
		expect(held()).toBe(true)
		changed.end()
		expect(held()).toBe(false)
	})

	/** The box with a text typed into it, what it sent, and an Enter in whatever has the focus (`held`: its own repeat, three times). */
	function box(props: Props, typed?: string) {
		const el = target()
		const sent: string[] = []
		const unmount = replyBox.mount(el, { ctx, onsend: async (text: string) => (sent.push(text), true), ...props })
		const field = el.querySelector('textarea')!
		if (typed) {
			field.value = typed
			field.setSelectionRange(typed.length, typed.length)
			field.dispatchEvent(new window.Event('input', { bubbles: true }) as unknown as Event)
			flushSync()
		}
		const enter = async (held = false) => {
			for (let i = 0; i < (held ? 3 : 1); i++) {
				pressEnter(held)
				await settle(20)
			}
		}
		return { el, field, sent, enter, end: () => (unmount(), el.remove()) }
	}

	test('the Enter on "Mention someone" mentions nobody and sends nothing while it is held; the next picks, and the one after sends', async () => {
		const { el, field, sent, enter, end } = box({}, 'half a thought')
		el.querySelector<HTMLElement>('[aria-label="Mention someone"]')!.focus()
		await enter()
		await enter(true)
		expect([document.activeElement === field, field.value, sent]).toEqual([true, 'half a thought @', []])
		await enter()
		await enter(true)
		expect([field.value, sent]).toEqual(['half a thought @Arthur ', []])
		await enter()
		expect(sent).toEqual(['half a thought @[Arthur](oxidian-person:p-arthur)'])
		end()
	})

	test('the Enter on a menu\'s "Edit" sends the message unchanged only when pressed anew; with Shift a held one goes on making lines', async () => {
		const { field, sent, enter, end } = box({ initial: 'As it was', focus: true })
		expect(document.activeElement).toBe(field)
		await enter(true)
		expect(sent).toEqual([])
		const line = new window.KeyboardEvent('keydown', { key: 'Enter', shiftKey: true, repeat: true, bubbles: true, cancelable: true }) as unknown as Event
		field.dispatchEvent(line)
		expect(line.defaultPrevented).toBe(false)
		await enter()
		expect(sent).toEqual(['As it was'])
		end()
	})
})
