import { describe, expect, test } from 'bun:test'
import { formatCoordinates } from './geo'
import {
	aliasesOf,
	closeLink,
	linkLabel,
	linkQuery,
	locationText,
	matchNoteLocations,
	noteLinkText,
	NoteLocations,
	parseNoteLink
} from './note-locations'

describe('parseNoteLink', () => {
	test('a whole value that is one link', () => {
		expect(parseNoteLink('[[Work]]')).toEqual({ target: 'Work' })
		expect(parseNoteLink(' [[Places/Office|Work]] ')).toEqual({ target: 'Places/Office', display: 'Work' })
		expect(parseNoteLink('[[Office#Entrance|Work]]')).toEqual({ target: 'Office', display: 'Work' })
		expect(parseNoteLink('[[Office|]]')).toEqual({ target: 'Office' })
	})

	test('addresses and anything else are not links', () => {
		expect(parseNoteLink('Odensevej 18, 5000 Odense, Denmark')).toBeNull()
		expect(parseNoteLink('At [[Work]]')).toBeNull()
		expect(parseNoteLink('[[Work]] and [[Home]]')).toBeNull()
		expect(parseNoteLink('[[Work')).toBeNull()
		expect(parseNoteLink('[[]]')).toBeNull()
		expect(parseNoteLink('[[#Heading]]')).toBeNull()
		expect(parseNoteLink(null)).toBeNull()
		expect(parseNoteLink(['[[Work]]'])).toBeNull()
	})

	test('the label shown for a link', () => {
		expect(linkLabel({ target: 'Places/Office.md' })).toBe('Office')
		expect(linkLabel({ target: 'Places/Office', display: 'Work' })).toBe('Work')
	})
})

describe('aliasesOf', () => {
	test('alias and aliases, in any case, as a list or text', () => {
		expect(aliasesOf({ Alias: 'Work' })).toEqual(['Work'])
		expect(aliasesOf({ aliases: ['Work', 'Office', 3] })).toEqual(['Work', 'Office', '3'])
		expect(aliasesOf({ ALIASES: 'Work, Office ' })).toEqual(['Work', 'Office'])
		expect(aliasesOf({ alias: 'Work', aliases: ['Work'] })).toEqual(['Work'])
		expect(aliasesOf({ aliasx: 'No', alias: null })).toEqual([])
		expect(aliasesOf(undefined)).toEqual([])
	})
})

describe('matchNoteLocations', () => {
	const notes = [
		{ path: 'Places/Odensevej 18.md', basename: 'Odensevej 18', aliases: ['Work'], address: 'Odensevej 18, Odense' },
		{ path: 'Home.md', basename: 'Home', aliases: [], address: 'Østergade 11G' },
		{ path: 'Coworking.md', basename: 'Coworking', aliases: [], address: 'Damrak 1' }
	]

	test('names and aliases containing the text, exact then prefix then the rest', () => {
		expect(matchNoteLocations(notes, 'work').map((s) => s.title)).toEqual(['Work', 'Coworking'])
		expect(matchNoteLocations(notes, 'work')[0]).toEqual({
			kind: 'note',
			path: 'Places/Odensevej 18.md',
			title: 'Work',
			address: 'Odensevej 18, Odense',
			alias: 'Work'
		})
		expect(matchNoteLocations(notes, 'Odense')[0].alias).toBeUndefined()
		expect(matchNoteLocations(notes, 'nowhere')).toEqual([])
	})

	test('nothing typed lists every name', () => {
		expect(matchNoteLocations(notes, '').map((s) => s.title)).toEqual(['Coworking', 'Home', 'Odensevej 18', 'Work'])
	})

	test('an alias equal to the name is listed once', () => {
		const same = [{ path: 'Work.md', basename: 'Work', aliases: ['work'], address: 'x' }]
		expect(matchNoteLocations(same, '')).toHaveLength(1)
	})

	test('the link saved', () => {
		expect(noteLinkText('Odensevej 18')).toBe('[[Odensevej 18]]')
		expect(noteLinkText('Odensevej 18', 'Work')).toBe('[[Odensevej 18|Work]]')
	})
})

describe('locationText and closeLink', () => {
	test('unquoted [[Work]] is YAML for a list in a list', () => {
		expect(locationText([['Work']])).toBe('[[Work]]')
		expect(parseNoteLink([['Office|Work']])).toEqual({ target: 'Office', display: 'Work' })
		expect(locationText([['Work', 'Home']])).toBeNull()
		expect(locationText([['Work'], ['Home']])).toBeNull()
		expect(locationText([[' ']])).toBeNull()
		expect(locationText(' Damrak 1 ')).toBe('Damrak 1')
	})

	test('a typed link is closed only when it names something', () => {
		expect(closeLink('[[Work')).toBe('[[Work]]')
		expect(closeLink('[[Work]]')).toBe('[[Work]]')
		expect(closeLink('[[')).toBe('[[')
		expect(closeLink('[[Work]')).toBe('[[Work]')
		expect(closeLink('Damrak 1')).toBe('Damrak 1')
	})
})

describe('linkQuery', () => {
	test('the note name typed after [[', () => {
		expect(linkQuery('[[')).toBe('')
		expect(linkQuery(' [[Wor')).toBe('Wor')
		expect(linkQuery('[[Work]]')).toBe('Work')
		expect(linkQuery('[[Odensevej 18|Wo')).toBe('Odensevej 18')
		expect(linkQuery('Odensevej 18')).toBeNull()
	})
})

/** A vault of notes with frontmatter; links resolve by path or name, like Obsidian (no aliases). */
function fakeApp(notes: Record<string, Record<string, unknown> | undefined>) {
	const files = Object.keys(notes).map((path) => ({
		path,
		extension: path.split('.').pop()!,
		basename: path.split('/').pop()!.replace(/\.[^.]+$/, '')
	}))
	const byPath = (path: string) => files.find((f) => f.path === path) ?? null
	return {
		vault: {
			getFileByPath: byPath,
			getMarkdownFiles: () => files.filter((f) => f.extension === 'md')
		},
		metadataCache: {
			getFileCache: (file: { path: string }) => ({ frontmatter: notes[file.path] }),
			getFirstLinkpathDest: (target: string) =>
				byPath(target) ?? byPath(`${target}.md`) ?? files.find((f) => f.basename === target) ?? null,
			fileToLinktext: (file: { basename: string }) => file.basename
		}
	} as never
}

describe('NoteLocations', () => {
	const address = 'Odensevej 18, 5000 Odense C, Denmark'
	const app = fakeApp({
		'Places/Odensevej 18.md': {
			Location: address,
			'Location Coordinates': formatCoordinates({ lat: 55.4, lng: 10.38 }, address),
			Alias: 'Work'
		},
		'Meeting.md': { Location: '[[Work]]' },
		'Room.md': { location: '[[Odensevej 18]]' },
		'Loop A.md': { Location: '[[Loop B]]' },
		'Loop B.md': { Location: '[[Loop A]]' },
		'Plain.md': { Title: 'No location' },
		'Venue.md': { Venue: 'Damrak 1, Amsterdam' },
		'Broken.md': { Location: '[[Nowhere]]' },
		'Self.md': { Location: '[[Self]]' },
		'Photo.png': undefined
	})
	const notes = new NoteLocations(app, () => ['Location', 'Venue'])

	test('a link by alias leads to the note, its address and its coordinates', () => {
		const resolved = notes.resolve('[[Work]]', 'Meeting.md')
		expect(resolved?.file.path).toBe('Places/Odensevej 18.md')
		expect(resolved?.place).toEqual({ address, coordinates: { lat: 55.4, lng: 10.38 } })
	})

	test('a link by name, and through a chain of links', () => {
		expect(notes.resolve('[[Odensevej 18|Work]]', 'Meeting.md')?.place.address).toBe(address)
		expect(notes.resolve('[[Room]]', 'Other.md')?.place.address).toBe(address)
		expect(notes.resolve('[[Meeting]]', 'Other.md')?.file.path).toBe('Places/Odensevej 18.md')
	})

	test('links that lead nowhere, to a note without a location, or in a loop', () => {
		expect(notes.resolve('[[Plain]]', 'Meeting.md')).toBeNull()
		expect(notes.resolve('[[Broken]]', 'Meeting.md')).toBeNull()
		expect(notes.resolve('[[Loop A]]', 'Meeting.md')).toBeNull()
		expect(notes.resolve('[[Self]]', 'Meeting.md')).toBeNull()
		expect(notes.resolve('[[Photo.png]]', 'Meeting.md')).toBeNull()
		expect(notes.resolve('[[Work]]', 'Places/Odensevej 18.md')).toBeNull()
		expect(notes.resolve('Odensevej 18', 'Meeting.md')).toBeNull()
	})

	test('placeOf: an address with its own coordinates, or the linked note’s place', () => {
		expect(notes.placeOf(address, 'Places/Odensevej 18.md', 'Location')?.coordinates).toEqual({ lat: 55.4, lng: 10.38 })
		expect(notes.placeOf('Somewhere else', 'Places/Odensevej 18.md', 'Location')).toEqual({ address: 'Somewhere else' })
		expect(notes.placeOf('[[Work]]', 'Meeting.md', 'Location')?.address).toBe(address)
		expect(notes.placeOf('[[Plain]]', 'Meeting.md', 'Location')).toBeNull()
		expect(notes.placeOf('Damrak 1', 'Venue.md', undefined)).toEqual({ address: 'Damrak 1' })
	})

	test('only notes whose location is an address are offered, not the note being edited', () => {
		const offered = notes.candidates('Meeting.md').map((c) => c.path)
		expect(offered).toEqual(['Places/Odensevej 18.md', 'Venue.md'])
		expect(notes.candidates('Places/Odensevej 18.md').map((c) => c.path)).toEqual(['Venue.md'])
		expect(notes.suggest('work', 'Meeting.md').map((s) => s.title)).toEqual(['Work'])
	})

	test('an unquoted link (YAML reads a list in a list) works like a quoted one', () => {
		const unquoted = fakeApp({
			'Office.md': { Location: address, Alias: 'Work' },
			'Meeting.md': { Location: [['Work']] }
		})
		const places = new NoteLocations(unquoted, () => ['Location'])
		expect(places.valueIn({ Location: [['Work']] })).toEqual({ key: 'Location', value: '[[Work]]' })
		expect(places.resolve([['Office|Work']], 'Meeting.md')?.place.address).toBe(address)
		expect(places.placeOf('[[Work]]', 'Meeting.md', 'Location')?.address).toBe(address)
		expect(places.candidates().map((c) => c.path)).toEqual(['Office.md'])
	})

	test('the text saved for a picked note', () => {
		const [work] = notes.suggest('work', 'Meeting.md')
		expect(notes.linkTo(work, 'Meeting.md')).toBe('[[Odensevej 18|Work]]')
		const [byName] = notes.suggest('odense', 'Meeting.md')
		expect(notes.linkTo(byName, 'Meeting.md')).toBe('[[Odensevej 18]]')
	})
})
