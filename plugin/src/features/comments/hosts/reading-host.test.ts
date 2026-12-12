import { describe, expect, test } from 'bun:test'
import { Window } from 'happy-dom'
import { sourceLineOf, stampAnchors } from './reading-host'

/* The Reading view host's pure parts: which rendered anchors are this note's, and where a thread's source is. */

const document = new Window().document

describe('rendered anchors', () => {
	test('anchors get their thread id; those inside an embedded note are another note’s and do not', () => {
		const root = document.createElement('div')
		root.innerHTML =
			'<p>a <oc-k3a9x2m1>b</oc-k3a9x2m1> <o-1>c</o-1></p>' + '<div class="internal-embed"><p><oc-zz11yy22>d</oc-zz11yy22></p></div>'
		stampAnchors(root as unknown as HTMLElement)
		const stamped = Array.from(root.querySelectorAll('[data-oxidian-thread]')).map((el) => el.getAttribute('data-oxidian-thread'))
		expect(stamped).toEqual(['k3a9x2m1'])
	})
})

describe('a thread’s source line', () => {
	test('is the line of its first opening tag', () => {
		expect(sourceLineOf('one\ntwo <oc-k3a9x2m1>x</oc-k3a9x2m1>\nthree', 'k3a9x2m1')).toBe(1)
		expect(sourceLineOf('no tags', 'k3a9x2m1')).toBeNull()
	})
})
