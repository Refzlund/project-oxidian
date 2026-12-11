import { beforeEach, describe, expect, mock, test } from 'bun:test'

// The real `obsidian` package only exists inside the app; tests use a small stand-in.
mock.module('obsidian', () => ({
	getLinkpath: (linktext: string) => linktext.split(/[#^|]/)[0].trim()
}))

const { PictureTracker, pictureValue, pictureSource, styleKeyFor, styleOf, styleChange } = await import('./picture')

const styleSettings = { pictureProperty: 'Picture', styleProperty: 'Picture Style', defaultStyle: 'square' as const }

describe('picture styles per Image property', () => {
	test('style property names', () => {
		expect(styleKeyFor('Picture', styleSettings)).toBe('Picture Style')
		expect(styleKeyFor('picture', styleSettings)).toBe('Picture Style')
		expect(styleKeyFor('Cover', styleSettings)).toBe('Cover Style')
	})

	test('reading a style, or the default', () => {
		expect(styleOf({ 'Picture Style': 'Rounded' }, 'Picture', styleSettings)).toBe('rounded')
		expect(styleOf({ 'cover style': 'circle' }, 'Cover', styleSettings)).toBe('circle')
		expect(styleOf({}, 'Cover', styleSettings)).toBe('square')
	})

	test('choosing the default removes the style property; others write it', () => {
		expect(styleChange({ 'Picture Style': 'Rounded' }, 'Picture', 'square', styleSettings)).toEqual({
			key: 'Picture Style',
			value: undefined
		})
		expect(styleChange({}, 'Picture', 'circle', styleSettings)).toEqual({ key: 'Picture Style', value: 'Circle' })
		expect(styleChange({ 'picture style': 'x' }, 'Picture', 'rounded', styleSettings)).toEqual({
			key: 'picture style',
			value: 'Rounded'
		})
	})

	test('link pictures use the style of the property they come from', () => {
		expect(pictureSource({ Cover: 'b.png', 'Cover Style': 'Circle' }, 'Picture', new Set(['cover']))).toEqual({
			property: 'Cover',
			value: 'b.png'
		})
	})
})

describe('pictureValue', () => {
	test('the picture property first', () => {
		expect(pictureValue({ Picture: 'a.png', Cover: 'b.png' }, 'Picture', new Set(['cover']))).toBe('a.png')
	})

	test('else the first filled-in Image property', () => {
		expect(pictureValue({ Logo: '', Cover: 'b.png', Photo: 'c.png' }, 'Picture', new Set(['logo', 'cover', 'photo']))).toBe(
			'b.png'
		)
		expect(pictureValue({ Picture: '', Cover: 'b.png' }, 'Picture', new Set(['cover']))).toBe('b.png')
	})

	test('a property that is not an image does not hide one that is', () => {
		const isImage = (v: unknown) => typeof v === 'string' && v.endsWith('.png]]')
		expect(pictureValue({ Cover: 'todo', Logo: '[[logo.png]]' }, 'Picture', new Set(['cover', 'logo']), isImage)).toBe(
			'[[logo.png]]'
		)
	})

	test('properties of other types are not used', () => {
		expect(pictureValue({ Cover: 'b.png' }, 'Picture')).toBeUndefined()
		expect(pictureValue(undefined, 'Picture', new Set(['cover']))).toBeUndefined()
	})
})
const { defaultSettings } = await import('../../settings/settings')

type Note = { path: string; extension: string }

/** A tiny vault: notes with frontmatter, plus image files. */
function fakeVault() {
	const notes = new Map<string, { file: Note; frontmatter?: Record<string, unknown> }>()
	const images = new Set<string>()
	const app = {
		metadataCache: {
			getFirstLinkpathDest: (linkpath: string) =>
				notes.get(linkpath)?.file ?? notes.get(`${linkpath}.md`)?.file ?? null,
			getFileCache: (file: Note) => ({ frontmatter: notes.get(file.path)?.frontmatter })
		},
		vault: {
			getFileByPath: (path: string) => (images.has(path) ? { path, extension: 'png' } : null),
			getResourcePath: (file: Note) => `app://${file.path}`
		}
	}
	const plugin = { app, settings: { data: structuredClone(defaultSettings) } }
	return {
		plugin,
		images,
		setNote(path: string, frontmatter?: Record<string, unknown>) {
			notes.set(path, { file: { path, extension: 'md' }, frontmatter })
			return notes.get(path)!.file
		}
	}
}

describe('PictureTracker', () => {
	let vault: ReturnType<typeof fakeVault>
	let tracker: InstanceType<typeof PictureTracker>

	beforeEach(() => {
		vault = fakeVault()
		vault.images.add('People/Avatars/Arthur.png')
		tracker = new PictureTracker(vault.plugin as never)
	})

	test('resolves a linked note to its picture and style', () => {
		vault.setNote('Arthur.md', { Picture: 'People/Avatars/Arthur.png', 'Picture Style': 'Circle' })
		expect(tracker.resolve('Arthur', 'Notes/Today.md')).toEqual({
			src: 'app://People/Avatars/Arthur.png',
			style: 'circle'
		})
	})

	test('links within the same note have no picture', () => {
		expect(tracker.resolve('#Heading', 'Arthur.md')).toBeNull()
	})

	test('editing a note without a picture never asks for a redraw', () => {
		const note = vault.setNote('Plain.md', { tags: ['x'] })
		for (let i = 0; i < 5; i++) expect(tracker.hasChanged(note as never)).toBe(false)
	})

	test('editing a note with a picture that is shown asks for no redraw', () => {
		const note = vault.setNote('Arthur.md', { Picture: 'People/Avatars/Arthur.png' })
		tracker.resolve('Arthur', 'Notes/Today.md')
		expect(tracker.hasChanged(note as never)).toBe(false)
	})

	test('a note never shown asks for one redraw at most', () => {
		const note = vault.setNote('Arthur.md', { Picture: 'People/Avatars/Arthur.png' })
		expect(tracker.hasChanged(note as never)).toBe(true)
		expect(tracker.hasChanged(note as never)).toBe(false)
	})

	test('gaining, changing style and losing a picture each ask for a redraw', () => {
		const note = vault.setNote('Arthur.md')
		tracker.resolve('Arthur', 'Notes/Today.md')

		vault.setNote('Arthur.md', { Picture: 'People/Avatars/Arthur.png' })
		expect(tracker.hasChanged(note as never)).toBe(true)

		vault.setNote('Arthur.md', { Picture: 'People/Avatars/Arthur.png', 'Picture Style': 'Circle' })
		expect(tracker.hasChanged(note as never)).toBe(true)

		vault.setNote('Arthur.md', {})
		expect(tracker.hasChanged(note as never)).toBe(true)
	})

	test('a picture whose image is missing shows nothing until the image exists', () => {
		vault.setNote('Barbara.md', { Picture: 'People/Avatars/Barbara.png' })
		expect(tracker.resolve('Barbara', 'Notes/Today.md')).toBeNull()
		vault.images.add('People/Avatars/Barbara.png')
		expect(tracker.resolve('Barbara', 'Notes/Today.md')?.src).toBe('app://People/Avatars/Barbara.png')
	})

	test('forgetting a deleted note reports whether a picture was shown', () => {
		vault.setNote('Arthur.md', { Picture: 'People/Avatars/Arthur.png' })
		vault.setNote('Plain.md')
		tracker.resolve('Arthur', 'Notes/Today.md')
		tracker.resolve('Plain', 'Notes/Today.md')
		expect(tracker.forget('Arthur.md')).toBe(true)
		expect(tracker.forget('Plain.md')).toBe(false)
		expect(tracker.forget('Unknown.md')).toBe(false)
	})

	test('uses the property names from the settings', () => {
		vault.plugin.settings.data.imageProperties.pictureProperty = 'avatar'
		vault.setNote('Arthur.md', { Picture: 'nope.png', avatar: 'People/Avatars/Arthur.png' })
		expect(tracker.resolve('Arthur', 'Notes/Today.md')?.src).toBe('app://People/Avatars/Arthur.png')
	})
})
