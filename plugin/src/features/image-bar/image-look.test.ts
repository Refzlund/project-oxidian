import { describe, expect, test } from 'bun:test'
import { parseStyleText, styleText } from '../formatting/marks'
import { findImages, imageAt, imagesOn, linePrefix, noteLines } from './image-find'
import { cropText, dragCrop, imageAttributes, isPlainLook, noCrop, parseCrop, withLook } from './image-look'
import { stringLines } from '../formatting/marks'

describe('image rules in the formatting section', () => {
	test('every image part is read, and written back in a fixed order', () => {
		const { style, unknown } = parseStyleText('crop 10% 0% 5% 0%; shape circle; shadow; image centre')
		expect(unknown).toEqual([])
		expect(style.image).toEqual({ align: 'centre', shadow: true, shape: 'circle', crop: { top: 10, right: 0, bottom: 5, left: 0 } })
		expect(styleText(style)).toBe('image centre; shadow; shape circle; crop 10% 0% 5% 0%')
	})

	test('no-shadow turns the theme’s off; `shadow none` and `shadow off` say the same', () => {
		expect(parseStyleText('image; no-shadow').style.image).toEqual({ shadow: false })
		expect(parseStyleText('shadow none').style.image).toEqual({ shadow: false })
		expect(parseStyleText('shadow off').style.image).toEqual({ shadow: false })
		expect(styleText(parseStyleText('shadow off').style)).toBe('image; no-shadow')
		expect(imageAttributes({ image: { shadow: false } }).cls).toEqual(['oxidian-image', 'oxidian-image--no-shadow'])
		expect(isPlainLook({ shadow: false })).toBe(false)
	})

	test('`image` alone is an image shown as Obsidian shows it', () => {
		const { style } = parseStyleText('image')
		expect(style.image).toEqual({})
		expect(styleText(style)).toBe('image')
	})

	test('spellings: center and middle are centre, circular is circle', () => {
		expect(parseStyleText('image center').style.image?.align).toBe('centre')
		expect(parseStyleText('image middle').style.image?.align).toBe('centre')
		expect(parseStyleText('shape circular').style.image?.shape).toBe('circle')
		expect(parseStyleText('shape square').style.image?.shape).toBe('square')
	})

	test('a caption is its own rule', () => {
		const { style } = parseStyleText('caption')
		expect(style.caption).toBe(true)
		expect(style.image).toBeUndefined()
		expect(styleText(style)).toBe('caption')
	})

	test('image parts that make no sense stay as written but do nothing', () => {
		const { style, unknown } = parseStyleText('image sideways; shape blob; crop 60% 0% 50% 0%; shadow deep')
		expect(style.image).toBeUndefined()
		expect(unknown).toEqual(['image sideways', 'shape blob', 'crop 60% 0% 50% 0%', 'shadow deep'])
	})

	test('image parts sit beside text styles', () => {
		const { style } = parseStyleText('red; image right')
		expect(style.color).toBe('red')
		expect(styleText(style)).toBe('red; image right')
	})
})

describe('crop', () => {
	test('one to four values, as CSS', () => {
		expect(parseCrop('10%')).toEqual({ top: 10, right: 10, bottom: 10, left: 10 })
		expect(parseCrop('10% 5%')).toEqual({ top: 10, right: 5, bottom: 10, left: 5 })
		expect(parseCrop('1 2 3')).toEqual({ top: 1, right: 2, bottom: 3, left: 2 })
		expect(parseCrop('1% 2% 3% 4%')).toEqual({ top: 1, right: 2, bottom: 3, left: 4 })
		expect(parseCrop('12.5%')?.top).toBe(12.5)
	})

	test('refuses what would cut the whole image away, or isn’t a percentage', () => {
		expect(parseCrop('50% 0% 50% 0%')).toBeNull()
		expect(parseCrop('0% 70% 0% 30%')).toBeNull()
		expect(parseCrop('10px')).toBeNull()
		expect(parseCrop('')).toBeNull()
		expect(parseCrop('1 2 3 4 5')).toBeNull()
	})

	test('written with one decimal at most; nothing when it cuts nothing', () => {
		expect(cropText({ top: 12.3456, right: 0, bottom: 0, left: 33.33 })).toBe('crop 12.3% 0% 0% 33.3%')
		expect(cropText(noCrop)).toBe('')
		expect(styleText(parseStyleText('image; crop 0%').style)).toBe('image')
	})

	test('dragging an edge stops at the image and short of the other edge', () => {
		expect(dragCrop(noCrop, 'n', 0, 20)).toEqual({ top: 20, right: 0, bottom: 0, left: 0 })
		expect(dragCrop(noCrop, 'n', 0, -20)).toEqual(noCrop)
		expect(dragCrop({ ...noCrop, bottom: 50 }, 'n', 0, 80).top).toBe(45)
		expect(dragCrop(noCrop, 'se', -10, -30)).toEqual({ top: 0, right: 10, bottom: 30, left: 0 })
		expect(dragCrop(noCrop, 'w', 99, 0).left).toBe(95)
	})

	test('moving keeps the kept area’s size and stays on the image', () => {
		const start = { top: 10, right: 20, bottom: 30, left: 40 }
		expect(dragCrop(start, 'move', -10, 5)).toEqual({ top: 15, right: 30, bottom: 25, left: 30 })
		expect(dragCrop(start, 'move', -100, -100)).toEqual({ top: 0, right: 60, bottom: 40, left: 0 })
		expect(dragCrop(start, 'move', 100, 100)).toEqual({ top: 40, right: 0, bottom: 0, left: 60 })
	})
})

describe('looks', () => {
	test('classes and the crop for CSS', () => {
		expect(imageAttributes({ image: { align: 'right', shadow: true, shape: 'rounded', crop: { top: 5, right: 0, bottom: 0, left: 0 } } })).toEqual({
			cls: ['oxidian-image', 'oxidian-image--right', 'oxidian-image--shadow', 'oxidian-image--rounded', 'oxidian-image--cropped'],
			css: { '--oxidian-crop': 'inset(5% 0% 0% 0%)' }
		})
		expect(imageAttributes({ caption: true })).toEqual({ cls: ['oxidian-caption'], css: {} })
		expect(imageAttributes({ color: 'red' } as never)).toEqual({ cls: [], css: {} })
	})

	test('changing a look; an uncropped crop and removed fields go', () => {
		expect(withLook({ align: 'left', shadow: true }, { shadow: undefined, crop: noCrop })).toEqual({ align: 'left' })
		expect(isPlainLook({ crop: noCrop })).toBe(true)
		expect(isPlainLook({ shape: 'square' })).toBe(false)
	})
})

describe('finding images', () => {
	test('embeds of image files and Markdown images, not other embeds, code or escaped ones', () => {
		const line = 'a ![[cell.png|300]] ![[Note]] ![alt](x.jpg) `![[no.png]]` \\![[no.png]] ![](https://e.com/a?b=c)'
		const found = findImages(line).map((i) => line.slice(i.from, i.to))
		expect(found).toEqual(['![[cell.png|300]]', '![alt](x.jpg)', '![](https://e.com/a?b=c)'])
	})

	const styles = new Map(Object.entries({ 4: parseStyleText('image centre; shadow').style, 5: parseStyleText('caption').style, 6: parseStyleText('red').style }).map(([k, v]) => [Number(k), v]))
	const styleOf = (id: number) => styles.get(id)

	test('an image with its mark, look and caption', () => {
		const text = 'Intro\n<o-4>![[cell.png]]</o-4>\n  <o-5>The nucleus of a [[Cell]]</o-5>\nAfter'
		const [image] = imagesOn(noteLines(stringLines(text), styleOf), 2)
		expect(text.slice(image.from, image.to)).toBe('![[cell.png]]')
		expect(image.mark?.id).toBe(4)
		expect(image.look).toEqual({ align: 'centre', shadow: true })
		expect(text.slice(image.caption!.openTo, image.caption!.closeFrom)).toBe('The nucleus of a [[Cell]]')
	})

	test('a line that is more than a caption mark isn’t a caption', () => {
		const text = '![[cell.png]]\n<o-5>Caption</o-5> and more\n'
		expect(imagesOn(noteLines(stringLines(text), styleOf), 1)[0].caption).toBeNull()
		const red = '![[cell.png]]\n<o-6>red</o-6>'
		expect(imagesOn(noteLines(stringLines(red), styleOf), 1)[0].caption).toBeNull()
	})

	test('the image at a position: on it, the only one on its line, or the one above its caption', () => {
		const text = '![[a.png]] and ![[b.png]]\n![[c.png]] text\n<o-5>Cap</o-5>'
		const lines = noteLines(stringLines(text), styleOf)
		const at = (n: number, pos: number) => {
			const image = imageAt(lines, n, pos)
			return image ? text.slice(image.from, image.to) : null
		}
		expect(at(1, 3)).toBe('![[a.png]]')
		expect(at(1, 18)).toBe('![[b.png]]')
		expect(at(1, 12)).toBeNull()
		expect(at(2, 40)).toBe('![[c.png]]')
		expect(at(3, text.length - 2)).toBe('![[c.png]]')
	})

	test('a caption only belongs to a line’s one image', () => {
		const text = '![[a.png]] ![[b.png]]\n<o-5>Cap</o-5>'
		const images = imagesOn(noteLines(stringLines(text), styleOf), 1)
		expect(images.map((i) => i.caption)).toEqual([null, null])
	})

	test('nothing in code blocks, maths, frontmatter or comments is an image', () => {
		const text = '---\ncover: ![[f.png]]\n---\n```\n![[code.png]]\n```\n$$\n![[maths.png]]\n$$\n%% ![[comment.png]] %%\n<o-4>![[real.png]]</o-4>\n```\n<o-5>Cap</o-5>\n```'
		const note = noteLines(stringLines(text), styleOf)
		const found = Array.from({ length: note.source.lines }, (_, i) => imagesOn(note, i + 1)).flat()
		expect(found.map((i) => text.slice(i.from, i.to))).toEqual(['![[real.png]]'])
		// (The line under it is in a code block, so it isn't the image's caption.)
		expect(found[0].caption).toBeNull()
	})

	test('a caption in a quote or list item, and the prefix a new one gets', () => {
		const text = '> <o-4>![[a.png]]</o-4>\n> <o-5>Cap</o-5>'
		expect(imagesOn(noteLines(stringLines(text), styleOf), 1)[0].caption?.id).toBe(5)
		expect(linePrefix('> ![[a.png]]')).toBe('> ')
		expect(linePrefix('  - [ ] ![[a.png]]')).toBe('        ')
		expect(linePrefix('> 1. ![[a.png]]')).toBe('>    ')
		expect(linePrefix('![[a.png]]')).toBe('')
	})
})
