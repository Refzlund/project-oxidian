import { expect, test } from 'bun:test'
import type { App } from 'obsidian'
import { imageUrl } from '../../drawings/media'
import { pictureBytes } from './copy-deps'

const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47])

/** A vault holding one picture, its links resolved as Obsidian does: a path by its end, a name anywhere. */
function vaultWith(path: string): App {
	const file = { path, extension: 'png' }
	return {
		vault: {
			getFileByPath: (asked: string) => (asked === path ? file : null),
			getResourcePath: () => `app://${path}`,
			readBinary: async () => png.slice().buffer
		},
		metadataCache: { getFirstLinkpathDest: (link: string) => (`/${path}`.endsWith(`/${link}`) ? file : null) }
	} as unknown as App
}

test('a signature whose folder was moved is in the copy, as it is in the view', async () => {
	const app = vaultWith('Private/Signature.png')
	const src = 'Oxidian/Snippets/Signature.png'
	expect(imageUrl(app, src, 'Form.pdf')).toBe('app://Private/Signature.png')
	expect(await pictureBytes(app, src, 'Form.pdf')).toEqual(png)
	expect(await pictureBytes(app, 'Oxidian/Snippets/Gone.png', 'Form.pdf')).toBeUndefined()
})
