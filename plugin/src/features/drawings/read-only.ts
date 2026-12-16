/*
	──────────────────────────────
	   A drawing only to look at
	──────────────────────────────
	Bound live for someone who may only read the note (`LiveLink.readOnly`), the editor is a viewer: they can
	select, pan, zoom, follow links and be seen by the others (their pointer and selection still go out), but
	nothing they do changes the drawing, as nothing they changed would be sent. This is what the editor offers
	them; `Drawing.svelte` turns away every change at its entry points and, behind those, at `commit` and `save`.

	→ KEY: a host's tools are left out too, even those passing presses through: a PDF's highlight tool is one,
	  and it changes things.
*/

import type { SyncNotice } from '../../shared/sync-notice'
import { tools, type Tool } from './tools'

/** The editor's own tools that only look: all a read-only person is offered. */
export const lookingTools: readonly Tool[] = ['select', 'hand']

/** The editor's own tools left out for a read-only person (`toolbarWith`'s and `bareKey`'s `hidden`): every other. */
export const readOnlyHidden: readonly string[] = tools.map((t) => t.id).filter((id) => !lookingTools.includes(id))

/** Whether `tool` may stay picked while read-only (any other goes back to Select). */
export const looksOnly = (tool: string): boolean => (lookingTools as readonly string[]).includes(tool)

/** Shown at the top of the drawing while it's read-only (where sync's notice goes). */
export const readOnlyNotice: SyncNotice = {
	icon: 'lucide-eye',
	label: 'Read only',
	detail: 'Read only: you can look round this drawing, but not change it'
}

/**
 * @description The notice at the top of the drawing: sync's when it needs attention (offline, paused: it's
 *   about what happens to changes), otherwise "Read only" while that's so, otherwise none.
 */
export function drawingNotice(sync: SyncNotice | null, readOnly: boolean): SyncNotice | null {
	return sync ?? (readOnly ? readOnlyNotice : null)
}
