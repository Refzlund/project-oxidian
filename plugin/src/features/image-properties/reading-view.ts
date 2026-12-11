import type { MarkdownPostProcessor } from 'obsidian'
import type OxidianPlugin from '../../main'
import { createPictureEl, pictureClass, type PictureTracker } from './picture'

/** Reading view: puts the picture inside each link to a note, so clicking it opens the note. */
export function readingViewProcessor(plugin: OxidianPlugin, tracker: PictureTracker): MarkdownPostProcessor {
	return (el, ctx) => {
		const settings = plugin.settings.data.imageProperties
		if (!settings.enabled || !settings.readingView) return

		// Obsidian gives both [[wikilinks]] and [markdown](links.md) to notes this class.
		for (const link of el.querySelectorAll<HTMLAnchorElement>('a.internal-link')) {
			if (link.querySelector(`.${pictureClass}`)) continue
			const linktext = link.dataset.href ?? link.getAttribute('href')
			if (!linktext) continue
			const picture = tracker.resolve(linktext, ctx.sourcePath)
			if (picture) link.prepend(createPictureEl(picture))
		}
	}
}
