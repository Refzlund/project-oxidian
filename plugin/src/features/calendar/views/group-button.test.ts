import { describe, expect, test } from 'bun:test'
import type { Component } from 'obsidian'
// The shared page, with the element helpers Obsidian adds (`createDiv`, `toggle`); see include.test.ts.
import { doc } from '../../../testing/obsidian-dom'
import { hideGroupButton } from './group-button'

/** A base as Obsidian 1.15.1 draws it: a header holding the toolbar (Sort, Group), and the view's element beside it. */
function base() {
	const root = doc.body.createDiv()
	const toolbar = root.createDiv({ cls: 'bases-header' }).createDiv({ cls: 'bases-toolbar' })
	const sort = toolbar.createDiv({ cls: ['bases-toolbar-item', 'bases-toolbar-sort-menu'] })
	const group = toolbar.createDiv({ cls: ['bases-toolbar-item', 'bases-toolbar-group-menu'] })
	const view = root.createDiv({ cls: 'bases-view' })
	return { root, sort, group, view }
}

/** A loaded view as far as the button needs one: what it registers runs when it unloads. */
function owner() {
	const onUnload: (() => void)[] = []
	return { component: { register: (fn: () => void) => onUnload.push(fn) } as unknown as Component, unload: () => onUnload.forEach((fn) => fn()) }
}

const shown = (el: HTMLElement) => el.style.display !== 'none'

describe('the Group button on a calendar', () => {
	test('hidden while a calendar is the view; back when another view (a table) is chosen; Sort untouched', () => {
		const { root, sort, group, view } = base()
		const calendar = owner()
		hideGroupButton(calendar.component, view)
		expect(shown(group)).toBe(false)
		expect(shown(sort)).toBe(true)
		calendar.unload()
		expect(shown(group)).toBe(true)
		root.remove()
	})

	test('one calendar view replacing another (the new one loads first) keeps it hidden until both are gone', () => {
		const { root, group, view } = base()
		const first = owner()
		const second = owner()
		hideGroupButton(first.component, view)
		hideGroupButton(second.component, view)
		first.unload()
		expect(shown(group)).toBe(false)
		second.unload()
		expect(shown(group)).toBe(true)
		root.remove()
	})

	test('no toolbar (a view in a note’s code block) or no Group button: nothing happens', () => {
		const lone = doc.body.createDiv()
		expect(() => hideGroupButton(owner().component, lone)).not.toThrow()
		const { root, group, view } = base()
		group.removeClass('bases-toolbar-group-menu')
		hideGroupButton(owner().component, view)
		expect(shown(group)).toBe(true)
		root.remove()
		lone.remove()
	})
})
