import type { App } from 'obsidian'
import { imageUrl } from '../../drawings/media'
import { DrawingSession, type DrawingHost } from '../../drawings/session.svelte'
import type { Snippet } from './model'

/*
	The palette's pictures of snippets (`SnippetThumb.svelte`): a drawing session holding a snippet, for the
	drawing editor's picture renderer, and the little a picture needs from Obsidian.
*/

/**
 * What a snippet's picture needs from Obsidian: its pictures' files, and texts as written. A text's
 * `{{date}}` shows as written here; it's worked out where the snippet is placed.
 */
export function pictureHost(app: App, snippet: Snippet): DrawingHost {
	return {
		renderText: (el, text) => {
			el.textContent = text
			return () => el.replaceChildren()
		},
		imageUrl: (src) => imageUrl(app, src, snippet.path),
		// (Pictures in the palette are pressed to place them; nothing in them opens.)
		openLink: () => {}
	}
}

/** A drawing session showing a snippet, for the picture renderer. */
export function pictureSession(snippet: Snippet, host: DrawingHost): DrawingSession {
	const session = new DrawingSession(host)
	session.drawing = { version: 1, elements: snippet.elements }
	session.file = snippet.path
	session.path = snippet.path
	return session
}
