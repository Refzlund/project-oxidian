import { describe, expect, test } from 'bun:test'
import { missingText, NotTaken, personNoticeText, startedOverText, waitsText } from './notice-text'

const when = () => 'yesterday'

test('a device that joined with a link someone else made names the device and who made the link', () => {
	const text = personNoticeText({ id: 2, kind: 'device-joined', deviceId: 'd', deviceName: "Basia's phone", at: 0, by: 'Arthur' }, when)
	expect(text).toBe(
		`Sync: a new device, "Basia's phone", joined as you with a link made by Arthur (yesterday). If you didn't expect it, shut it out in Settings → Oxidian → Sync → People.`
	)
	expect(personNoticeText({ id: 3, kind: 'device-joined', deviceId: 'd', deviceName: 'Tablet', at: 0 }, when)).toContain('made by an admin (')
	// A maker who no longer exists comes as an empty name.
	expect(personNoticeText({ id: 4, kind: 'device-joined', deviceId: 'd', deviceName: 'Tablet', at: 0, by: '' }, when)).toContain('made by an admin (')
})

test("a recovery link's notice points at the People list to shut the device out", () => {
	expect(personNoticeText({ id: 1, kind: 'recovery-used', deviceName: 'New laptop', deviceId: 'd', at: 0 }, when)).toBe(
		`Sync: "New laptop" joined as you with your recovery link (yesterday). That link no longer works; make a new one in Settings → Oxidian → Sync → Recovery link. If this wasn't you, shut that device out under Settings → Oxidian → Sync → People at once.`
	)
})

test("a phone's join link names the phone and what the link adds, and how to unpair it", () => {
	expect(personNoticeText({ id: 5, kind: 'phone-link', deviceId: 'd', deviceName: 'Pixel', at: 0, link: 'device' }, when)).toBe(
		`Sync: your phone "Pixel" made a join link for setting up another device (yesterday). If this wasn't you, unpair that phone in Settings → Oxidian → Sync → People.`
	)
	expect(personNoticeText({ id: 6, kind: 'phone-link', deviceId: 'd', deviceName: 'Pixel', at: 0, link: 'person' }, when)).toBe(
		`Sync: your phone "Pixel" made an invite link for a new person (yesterday). If this wasn't you, unpair that phone in Settings → Oxidian → Sync → People.`
	)
	expect(personNoticeText({ id: 7, kind: 'phone-link', deviceId: 'd', deviceName: 'Pixel', at: 0 }, when)).toContain('"Pixel" made a join link (yesterday)')
})

test('a phone that set up link confirmation late is named, with how to unpair it', () => {
	expect(personNoticeText({ id: 10, kind: 'step-up-key', deviceId: 'd', deviceName: 'Pixel', at: 0 }, when)).toBe(
		`Sync: your phone "Pixel" set up link confirmation (yesterday). If this wasn't you, unpair that phone in Settings → Oxidian → Sync → People.`
	)
})

test('AI access given on another device: its name, the device, and where to end it and shut the device out', () => {
		expect(personNoticeText({ id: 11, kind: 'agent-made', deviceId: 'd', deviceName: 'Laptop', at: 0, agent: 'Claude' }, when)).toBe(
			`Sync: AI access, "Claude", was given on "Laptop" (yesterday). If this wasn't you, end it in Settings → Oxidian → Sync → AI access, and shut that device out under People there.`
		)
		expect(personNoticeText({ id: 12, kind: 'agent-made', deviceId: 'd', deviceName: 'Laptop', at: 0 }, when)).toContain('AI access was given on')
})

test("a kind this release doesn't know reads neutrally, never as another kind's (a recovery link's, say)", () => {
	const text = personNoticeText({ id: 8, kind: 'something-new' as never, deviceId: 'd', deviceName: 'Pixel', at: 0 }, when)
	expect(text).toBe('Sync: there is news about your device "Pixel" (yesterday). See Settings → Oxidian → Sync → People.')
	for (const kind of ['recovery-used', 'device-joined', 'phone-link', 'step-up-key', 'agent-made'] as const) expect(personNoticeText({ id: 9, kind, deviceId: 'd', deviceName: 'Pixel', at: 0 }, when)).not.toBe(text)
})

test('files gone from this device: how many, and from which folder when they have one', () => {
	expect(missingText({ files: 60, folder: null })).toBe('60 files are gone from this device.')
	expect(missingText({ files: 1, folder: 'Work' })).toBe('1 file from the folder "Work" is gone from this device.')
})

test('files that wait to be shared: why, and where', () => {
	const said = (more: Partial<Parameters<typeof waitsText>[0]>) => waitsText({ files: [], like: [], folders: [], replaced: [], ...more })
	const where = ' See Settings → Oxidian → Sync → Held back from others.'
	const [journal, trip] = [{ folder: 'Journal', was: 'Diary' }, { folder: 'Trip', was: 'Travel' }]
	expect(said({})).toBeNull()
	expect(said({ files: ['Open/a.md'] })).toBe(`Sync: others don’t see Open/a.md yet: it waits for you.${where}`)
	expect(said({ files: Array.from({ length: 1200 }, (_, i) => `${i}.md`) })).toBe(`Sync: others don’t see 1,200 files yet: they wait for you.${where}`)
	expect(said({ folders: [journal], files: ['a.md', 'b.md'] })).toBe(`Sync: “Journal” is Private, as “Diary” was before. Others don’t see a.md, b.md yet: they wait for you.${where}`)
	expect(said({ files: ['Mirror/a.md'], like: ['In/a.md'], replaced: ['Mirror/a.md'] })).toBe(
		`Sync: others don’t see Mirror/a.md yet: it waits for you. It looks like a copy of In/a.md. The file that was there before, Mirror/a.md, is under Recently deleted.${where}`
	)
	expect(said({ files: ['a.md', 'b.md', 'c.md'], like: ['In/a.md', 'In/b.md'] })).toBe(`Sync: others don’t see a.md, b.md, c.md yet: they wait for you. They look like copies of In/a.md, In/b.md.${where}`)
	expect(said({ folders: [journal, trip] })).toBe(`Sync: 2 folders are Private, as they were under the names they had before.${where}`)
	expect(said({ files: ['a.md'], replaced: ['a.md'] })).toBe(`Sync: others don’t see a.md yet: it waits for you. The file that was there before, a.md, is under Recently deleted.${where}`)
})

test('starting over says nothing was deleted, and why, in plain words', () => {
	expect(startedOverText({ reason: 'other-folder', files: 9, kept: 1 })).toBe(
		"Sync: this folder isn't known to be the one this device last synced. Nothing was deleted; the vault's files come down to this device again."
	)
	expect(startedOverText({ reason: 'emptied', files: 9, kept: 0 })).toContain("all of the vault's notes and files (9) were gone from this folder")
})

describe('changes that the server didn’t take', () => {
	/** What a person is told, on a clock moved by hand. A notice that stays until it's clicked away ends in "[stays]". */
	function person(readOnly: string[] = []) {
		const said: string[] = []
		/** The notices that nobody clicked away yet. */
		const screen = new Set<string[]>()
		let now = 0
		const timers = new Set<{ at: number; run: () => void }>()
		const notTaken = new NotTaken({
			configDir: '.obsidian',
			mayOnlyRead: (path) => readOnly.includes(path),
			notice: (text, stays) => {
				const notice = [text]
				said.push(text + (stays ? ' [stays]' : ''))
				if (stays) screen.add(notice)
				return { hide: () => void screen.delete(notice) }
			},
			now: () => now,
			after: (ms, run) => {
				const timer = { at: now + ms, run }
				timers.add(timer)
				return () => void timers.delete(timer)
			}
		})
		/** Lets time pass, and returns what was said in it. */
		const later = (ms = 5000) => {
			now += ms
			for (const timer of [...timers]) if (timer.at <= now && timers.delete(timer)) timer.run()
			return said.splice(0)
		}
		const refuse = (code: string, ...paths: string[]) => paths.forEach((path) => notTaken.refused({ path, code }))
		const keep = (...paths: string[]) => paths.forEach((path) => notTaken.unsaved({ path, copy: `.oxidian/unsaved/${path}` }))
		return { notTaken, said, later, refuse, keep, screen: () => [...screen].flat() }
	}

	test('why, what became of the file, and where their version is, in one notice', () => {
		const p = person()
		const both = (code: string, path: string) => {
			p.keep(path)
			p.refuse(code, path)
			return p.later()
		}
		expect(both('forbidden', 'Trip.md')).toEqual([
			'Sync: you may only read Trip.md, so it stays as it is for everyone else. If you need to change it, ask its owner. Your version is kept in .oxidian/unsaved/Trip.md. [stays]'
		])
		expect(both('too-large', 'Long.md')).toEqual([
			'Sync: with what you added, Long.md would be too large to sync, so it stays as it is for everyone else. To add it all, spread it over several notes. Your version is kept in .oxidian/unsaved/Long.md. [stays]'
		])
		expect(both('not-found', 'Odd.md')).toEqual(['Sync: what you changed in Odd.md couldn’t be sent. Your version is kept in .oxidian/unsaved/Odd.md. [stays]'])
	})

	test('only of files that are the admins’ is it said that only an admin can change them', () => {
		const p = person()
		for (const path of ['.obsidian/plugins/dataview/main.js', '.obsidian/community-plugins.json', '.obsidian/snippets/wide.css', '.obsidian/themes/Things/theme.css']) {
			p.refuse('forbidden', path)
			expect(p.later()).toEqual([`Sync: only an admin can change ${path}, so nobody else gets what you changed.`])
		}
		for (const path of ['Trip.md', 'Pictures/map.png', 'other/plugins/dataview/main.js']) {
			p.refuse('forbidden', path)
			expect(p.later()).toEqual([`Sync: you may only read ${path}, so it stays as it is for everyone else. If you need to change it, ask its owner.`])
		}
	})

	test('lost access is said only of a file that was closed to them, and then nothing else has to say so', () => {
		const readOnly = ['Read.md']
		const p = person(readOnly)
		p.keep('Mine.md', 'Read.md')
		expect(p.notTaken.closed('Mine.md')).toBe(true)
		// (As it's put back, it's on no list for a moment.)
		readOnly.pop()
		expect(p.later()).toEqual([
			'Sync: you no longer have access to Mine.md. You had made changes there that weren’t sent yet. Your version is kept in .oxidian/unsaved/Mine.md. [stays]',
			// (No answer yet, but this device knows it.)
			'Sync: you may only read Read.md, so it stays as it is for everyone else. If you need to change it, ask its owner. Your version is kept in .oxidian/unsaved/Read.md. [stays]'
		])
		// Nothing of theirs was in it, or it was deleted and refused: only that it went is news.
		expect(p.notTaken.closed('Other.md')).toBe(false)
		p.refuse('forbidden', 'Gone.md')
		expect(p.notTaken.closed('Gone.md')).toBe(false)
		p.keep('Nobody knows.md')
		expect(p.later()).toEqual(['Sync: what you changed in Nobody knows.md couldn’t be sent. Your version is kept in .oxidian/unsaved/Nobody knows.md. [stays]'])
	})

	test('a file that was deleted elsewhere: at once, as before', () => {
		const p = person()
		p.notTaken.unsaved({ path: 'a.png', copy: '.oxidian/unsaved/a.png', deleted: true })
		expect(p.said).toEqual(['Sync: a.png was deleted elsewhere. Changes made to it on this device may not have been sent yet, so what it held here is kept in .oxidian/unsaved/a.png. [stays]'])
	})

	test('several files at once: one notice, by name up to three, and the folder their versions are in', () => {
		const p = person()
		p.refuse('forbidden', 'a.md', 'b.md')
		expect(p.later()).toEqual(['Sync: you may only read a.md, b.md, so they stay as they are for everyone else. If you need to change them, ask their owner.'])
		const many = Array.from({ length: 1200 }, (_, i) => `${i}.md`)
		p.keep(...many)
		p.refuse('forbidden', ...many)
		expect(p.later()).toEqual([
			'Sync: you may only read 1,200 files, so they stay as they are for everyone else. If you need to change them, ask their owner. Your versions are kept in the folder .oxidian/unsaved. [stays]'
		])
	})

	test('a delete that is tried again and again is told of once; deleted again by the person, it is news', () => {
		const p = person()
		p.notTaken.changed('Trip.md')
		p.refuse('forbidden', 'Trip.md')
		expect(p.later()).toHaveLength(1)
		for (let minute = 0; minute < 200; minute++) {
			p.refuse('forbidden', 'Trip.md')
			expect(p.later(60_000)).toEqual([])
		}
		p.notTaken.changed('Trip.md')
		p.refuse('forbidden', 'Trip.md')
		expect(p.later()).toHaveLength(1)
	})

	test('an answer that comes after its notice says nothing more; the next change they make does, with where it is kept', () => {
		const p = person(['map.png'])
		p.keep('map.png')
		expect(p.later()).toHaveLength(1)
		p.refuse('forbidden', 'map.png')
		expect(p.later()).toEqual([])
		p.keep('map.png')
		p.refuse('forbidden', 'map.png')
		expect(p.later()).toHaveLength(1)
	})

	test('a file of the admins’ changed often: told of once, and again after a while', () => {
		const p = person()
		const path = '.obsidian/snippets/mine.css'
		const told = () => {
			p.refuse('forbidden', path)
			return p.later(30_000).length
		}
		expect([told(), told(), told()]).toEqual([1, 0, 0])
		p.later(10 * 60_000)
		expect(told()).toBe(1)
	})

	test('a program saves the same over each undo: told each time, with one notice on the screen, and others stay beside it', () => {
		const p = person(['a.md', 'b.md'])
		for (const path of ['b.md', 'a.md', 'a.md', 'a.md']) {
			p.keep(path)
			expect(p.later()).toHaveLength(1)
		}
		expect(p.screen().map((text) => /kept in (.*)\.$/.exec(text)?.[1])).toEqual(['.oxidian/unsaved/b.md', '.oxidian/unsaved/a.md'])
	})

	test('written into a file that is on demand, by a program: said at once and for itself, whatever else is told of the file', () => {
		const p = person(['run.log'])
		p.notTaken.unsaved({ path: 'run.log', copy: '.oxidian/unsaved/run.log', standIn: true })
		expect(p.said.splice(0)).toEqual([expect.stringMatching(/^Sync: something was written to run\.log .* kept in \.oxidian\/unsaved\/run\.log\. \[stays\]$/)])
		expect(p.later()).toEqual([])
	})

	test('refused for another reason, with nothing to keep: the sync status tells, and no notice', () => {
		const p = person()
		for (const code of ['too-large', 'path-taken', 'not-found', 'claimed', 'server-error']) p.refuse(code, 'film.mp4')
		expect(p.later()).toEqual([])
	})

	test('an edit that is refused with its text kept already is told of each time, with where it is; and why, should that come late', () => {
		const p = person()
		const copy = '.oxidian/unsaved/Trip.md'
		const text = `Sync: you may only read Trip.md, so it stays as it is for everyone else. If you need to change it, ask its owner. Your version is kept in ${copy}. [stays]`
		for (let time = 0; time < 3; time++) {
			p.notTaken.refused({ path: 'Trip.md', code: 'forbidden', copy })
			expect(p.later()).toEqual([text])
		}
		p.keep('Trip.md')
		expect(p.later()).toEqual([`Sync: what you changed in Trip.md couldn’t be sent. Your version is kept in ${copy}. [stays]`])
		p.notTaken.refused({ path: 'Trip.md', code: 'forbidden', copy })
		expect(p.later()).toEqual([text])
		p.notTaken.refused({ path: 'Trip.md', code: 'too-large', copy })
		expect(p.later()).toHaveLength(1)
		// Both events for one edit: one place.
		p.keep('Trip.md')
		p.notTaken.refused({ path: 'Trip.md', code: 'forbidden', copy })
		expect(p.later()).toEqual([text])
	})

	test('the server’s own word goes before what this device knows, and what it learns meanwhile counts', () => {
		const readOnly = ['Long.md']
		const p = person(readOnly)
		p.keep('Long.md')
		p.refuse('too-large', 'Long.md')
		expect(p.later()[0]).toContain('would be too large to sync')
		p.keep('Late.md')
		readOnly.push('Late.md')
		expect(p.later()[0]).toContain('you may only read Late.md')
	})

	test('what was kept, and what was only refused, are told apart: a place is named for the first alone', () => {
		const p = person()
		p.keep('a.md')
		p.refuse('forbidden', 'a.md', 'b.md')
		expect(p.later().map((text) => [text.includes('a.md'), text.includes('b.md'), text.includes('kept in')])).toEqual([
			[true, false, true],
			[false, true, false]
		])
	})

	test('closed to them, and kept aside for that: access is what they read of', () => {
		const p = person()
		p.notTaken.unsaved({ path: 'New name.md', copy: '.oxidian/unsaved/New name.md', closed: true })
		expect(p.later()).toEqual(['Sync: you no longer have access to New name.md. You had made changes there that weren’t sent yet. Your version is kept in .oxidian/unsaved/New name.md. [stays]'])
	})

	test('sync stops: what was gathered is said then, once', () => {
		const p = person()
		p.keep('Trip.md')
		p.notTaken.end()
		expect(p.said.splice(0)).toHaveLength(1)
		// (Its timer went with it: what comes as the engine ends is gathered from then on.)
		p.later(1000)
		p.keep('Late.md')
		expect(p.later(1500)).toEqual([])
		expect(p.later(500)).toHaveLength(1)
		p.notTaken.end()
		expect(p.said).toEqual([])
	})
})
