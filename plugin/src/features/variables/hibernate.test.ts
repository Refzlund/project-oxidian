import { afterEach, describe, expect, test } from 'bun:test'
import { Window } from 'happy-dom'
import { hibernate, hibernateAttr, keepAtMost, wake, wakeNone } from './hibernate'

const window = new Window()
const doc = window.document as unknown as Document
// happy-dom has no moveBefore; Chromium's keeps a frame loaded, which a plain insert stands in for here.
const proto = window.Node.prototype as unknown as { moveBefore?: unknown; insertBefore: unknown }
const moveBefore = function (this: Node, node: Node, child: Node | null) {
	this.insertBefore(node, child)
}
;(globalThis as { document?: Document }).document ??= doc

/** A drawing of a map, as Live Preview would put it on the page. */
function drawing(url = 'https://maps/a', onPage = true) {
	const el = doc.createElement('span')
	const frame = doc.createElement('iframe')
	frame.setAttribute(hibernateAttr, url)
	el.append(frame)
	if (onPage) doc.body.append(el)
	return { el, frame }
}

const settled = () => new Promise<void>((resolve) => queueMicrotask(resolve))

afterEach(() => {
	wakeNone()
	doc.body.innerHTML = ''
	proto.moveBefore = moveBefore
})
proto.moveBefore = moveBefore

describe('hibernate', () => {
	test('a map thrown away comes back, the same frame, into the next drawing of the same reference', async () => {
		const old = drawing()
		hibernate(old.el, 'Note.md\nLocation|')
		old.el.remove()
		expect(old.frame.isConnected).toBe(true)
		expect(old.frame.closest('.oxidian-hibernating')).not.toBeNull()

		const next = drawing('https://maps/a', false)
		wake(next.el, 'Note.md\nLocation|')
		doc.body.append(next.el)
		await settled()
		expect(next.el.querySelector('iframe')).toBe(old.frame)
		expect(next.frame.isConnected).toBe(false)
	})

	test('the new drawing can be made before the old one is thrown away', async () => {
		const old = drawing()
		const next = drawing('https://maps/a', false)
		wake(next.el, 'n\nr')
		doc.body.append(next.el)
		hibernate(old.el, 'n\nr')
		old.el.remove()
		await settled()
		expect(next.el.querySelector('iframe')).toBe(old.frame)
	})

	test('another reference, note or map draws its own', async () => {
		for (const [scope, url] of [
			['other\nr', 'https://maps/a'],
			['n\nr', 'https://maps/b']
		]) {
			const old = drawing()
			hibernate(old.el, 'n\nr')
			const next = drawing(url, false)
			wake(next.el, scope!)
			doc.body.append(next.el)
			await settled()
			expect(next.el.querySelector('iframe')).toBe(next.frame)
			wakeNone()
		}
	})

	test('keeps its own style, and only a few at a time', async () => {
		const frames = Array.from({ length: keepAtMost + 1 }, (_, i) => {
			const d = drawing(`https://maps/${i}`)
			d.frame.style.border = '0'
			hibernate(d.el, 'n\nr')
			return d.frame
		})
		expect(frames[0]!.isConnected).toBe(false)
		const next = drawing('https://maps/1', false)
		wake(next.el, 'n\nr')
		doc.body.append(next.el)
		await settled()
		expect(next.el.querySelector('iframe')).toBe(frames[1]!)
		expect(frames[1]!.style.cssText).toBe('border: 0px;')
	})

	test('without moveBefore nothing is kept', async () => {
		delete proto.moveBefore
		const old = drawing()
		hibernate(old.el, 'n\nr')
		expect(old.el.contains(old.frame)).toBe(true)
		const next = drawing('https://maps/a', false)
		wake(next.el, 'n\nr')
		doc.body.append(next.el)
		await settled()
		expect(next.el.querySelector('iframe')).toBe(next.frame)
	})
})
