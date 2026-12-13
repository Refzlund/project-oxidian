import { expect, test } from 'bun:test'
import type OxidianPlugin from '../../main'
import { doc } from '../../testing/obsidian-dom'
import { SyncStatusBar } from './status'

/** The status bar item the plugin is given, on a test page with Obsidian's DOM helpers. */
function bar() {
	const el = doc.createElement('div')
	const plugin = { addStatusBarItem: () => el } as unknown as OxidianPlugin
	const words = () => el.querySelector<HTMLElement>('.oxidian-sync-status-text')!
	return { status: new SyncStatusBar(plugin), el, words }
}

test('words beside the icon during a long sync, the icon alone again after, and the tooltip throughout', () => {
	const { status, el, words } = bar()
	status.show('syncing', 'Syncing: 1,234 of 5,000 files', 'Syncing: 1,234 of 5,000 files')
	expect(words().textContent).toBe('Syncing: 1,234 of 5,000 files')
	expect(words().style.display).toBe('')
	expect(el.getAttribute('aria-label')).toBe('Syncing: 1,234 of 5,000 files')
	expect(el.style.display).toBe('')

	// The count moves on in place: one item, one set of words.
	status.show('syncing', 'Syncing: 1,300 of 5,000 files', 'Syncing: 1,300 of 5,000 files')
	expect(el.querySelectorAll('.oxidian-sync-status-text').length).toBe(1)
	expect(words().textContent).toBe('Syncing: 1,300 of 5,000 files')

	// A little to do: the count only on hover.
	status.show('syncing', 'Syncing: 1 of 3 files', null)
	expect(words().textContent).toBe('')
	expect(words().style.display).toBe('none')
	expect(el.getAttribute('aria-label')).toBe('Syncing: 1 of 3 files')

	status.show('syncing', 'Syncing: 30 of 40 files', 'Syncing: 30 of 40 files')
	status.show('idle', 'Synced')
	expect(words().textContent).toBe('')
	expect(words().style.display).toBe('none')
	expect(el.getAttribute('aria-label')).toBe('Synced')

	// Without a detail, the state's own label.
	status.show('offline')
	expect(el.getAttribute('aria-label')).toBe('Offline: changes are kept and sent when back online')
	status.show('off')
	expect(el.style.display).toBe('none')
})
