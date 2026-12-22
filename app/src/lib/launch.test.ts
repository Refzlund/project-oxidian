import { expect, test } from 'bun:test'
import { launchPath } from './launch'

test('every launch opens its screen, with ids escaped', () => {
	expect(launchPath({ to: 'day', day: '2026-12-24' })).toBe('/?day=2026-12-24')
	expect(launchPath({ to: 'event', fileId: 'a/b c', original: '2026-12-16' })).toBe('/event?id=a%2Fb+c&o=2026-12-16')
	expect(launchPath({ to: 'event', fileId: 'x', original: null })).toBe('/event?id=x')
	expect(launchPath({ to: 'new', day: null })).toBe('/edit')
	expect(launchPath({ to: 'write', day: '2026-12-10' })).toBe('/write?day=2026-12-10')
	expect(launchPath({ to: 'pick-note', widgetId: 42 })).toBe('/pick-note?widget=42')
	expect(launchPath({ to: 'widget-settings', widgetId: 7 })).toBe('/widget-settings?widget=7')
	expect(launchPath({ to: 'note', fileId: 'groceries' })).toBe('/note?id=groceries')
	expect(launchPath({ to: 'install' })).toBe('/vault/install')
	const link = 'oxidian://join?s=https%3A%2F%2Fsync.example.com&v=home&c=AbCd1234efGH&n=Family+%26+friends'
	const path = launchPath({ to: 'join', link })
	expect(path.startsWith('/join?link=')).toBe(true)
	expect(new URL(path, 'http://app').searchParams.get('link')).toBe(link)
})
