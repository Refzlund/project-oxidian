import { describe, expect, test } from 'bun:test'
import { Window } from 'happy-dom'
import { doc } from './obsidian-dom'

/*
	The shared DOM stand-ins must not lock happy-dom's prototypes, which every page in the process shares:
	a test file setting its own `el.doc` would otherwise throw, and that file's tests stop running.
*/

describe('Obsidian’s DOM helpers in tests', () => {
	test('`el.doc` is the element’s document, and can be defined again by another test file', () => {
		expect(doc.createElement('span').doc).toBe(doc)
		const other = new Window()
		const define = () => Object.defineProperty(other.Node.prototype, 'doc', { configurable: true, get: () => null })
		expect(define).not.toThrow()
		// (Put back, for the rest of the run.)
		Object.defineProperty(other.Node.prototype, 'doc', {
			configurable: true,
			get(this: Node) {
				return this.ownerDocument
			}
		})
	})
})
