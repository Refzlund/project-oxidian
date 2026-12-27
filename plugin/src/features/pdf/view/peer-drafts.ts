import type { HostDraftFrame } from '../../drawings/presence'
import { rectToDisplay, rectToUser, type DisplayBox } from '../core/coords'
import { nearestPage } from '../core/layout'
import type { Annotation, TextMarkStyle, UserRect } from '../core/types'
import type { Arrangement } from './canvas-elements'

/*
	──────────────────────────────
	   The PDF's own tools, live
	──────────────────────────────
	What the PDF's own tools have in hand, shown to the others as it happens (`DrawingSession.hostDraft`, drawn on
	their side through `SharedSpace.drafts`): the area being dragged with *Clear area* or *Redact*, and the text
	being selected with a text-marking tool. Always in page space (a page and a rectangle in its user space), so
	each device draws it where that is on its own layout.

	→ KEY: a dropped area carries the id its annotation is made with, so the other side lets the preview go the
	  moment that annotation is in its note: exact, as a stroke's id is. A text mark's ids are made as it's marked,
	  so its preview goes once a new mark shows on one of its pages, or with the linger (`arrivalMs`) at most.
	→ KEY: a body comes from another device: checked (`pdfHostDraftOf`) before anything is drawn from it.
*/

/** What one of the PDF's own tools has in hand, as sent (page space). */
export type PdfHostDraft =
	| {
			t: 'area'
			/** What it makes: a cleared area, or a redaction mark. */
			kind: 'cover' | 'redaction'
			/** The id its annotation gets when it's made. */
			id: string
			page: number
			rect: UserRect
	  }
	| {
			t: 'text'
			style: TextMarkStyle
			/** The colour it marks in (a colour name or `#rrggbb`), as the person last picked. */
			color: string
			/** The text selected, by page: its lines' rectangles. */
			parts: { page: number; rects: UserRect[] }[]
	  }

/** Most rectangles a text draft carries (a whole page's lines is far fewer). */
const maxRects = 400

const finite = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n)
const isRect = (r: unknown): r is UserRect => Array.isArray(r) && r.length === 4 && r.every(finite)
const isPage = (p: unknown): p is number => Number.isInteger(p) && (p as number) >= 1
const round = (n: number) => Math.round(n * 100) / 100
const rounded = (r: UserRect): UserRect => [round(r[0]), round(r[1]), round(r[2]), round(r[3])]

/** @description A body another device sent, checked: null for anything that isn't one of the PDF tools' drafts. */
export function pdfHostDraftOf(value: unknown): PdfHostDraft | null {
	if (!value || typeof value !== 'object' || Array.isArray(value)) return null
	const d = value as Record<string, unknown>
	if (d.t === 'area') {
		if ((d.kind !== 'cover' && d.kind !== 'redaction') || typeof d.id !== 'string' || d.id.length > 64 || !isPage(d.page) || !isRect(d.rect)) return null
		return { t: 'area', kind: d.kind, id: d.id, page: d.page, rect: d.rect }
	}
	if (d.t === 'text') {
		const styles: readonly string[] = ['highlight', 'underline', 'strike', 'squiggly']
		if (typeof d.style !== 'string' || !styles.includes(d.style) || typeof d.color !== 'string' || d.color.length > 40 || !Array.isArray(d.parts)) return null
		const parts: { page: number; rects: UserRect[] }[] = []
		let count = 0
		for (const part of d.parts) {
			const p = part as { page?: unknown; rects?: unknown }
			if (!p || !isPage(p.page) || !Array.isArray(p.rects)) continue
			const rects = p.rects.filter(isRect).slice(0, maxRects - count)
			count += rects.length
			if (rects.length) parts.push({ page: p.page, rects })
		}
		return parts.length ? { t: 'text', style: d.style as TextMarkStyle, color: d.color, parts } : null
	}
	return null
}

/**
 * @description An area being dragged, as sent: on the page the drag started on (as the tool makes it), the
 *   rectangle in its user space; null where there's no page.
 * @param area - the area on its page, as `areaOnPage` gives it
 */
export function areaDraft(kind: 'cover' | 'redaction', id: string, area: { page: number; rect: UserRect }): PdfHostDraft {
	return { t: 'area', kind, id, page: area.page, rect: rounded(area.rect) }
}

/**
 * @description Text being selected, as sent: each of its lines' boxes (world, as the selection shows them) on the
 *   page nearest it, in that page's user space.
 */
export function textDraft(style: TextMarkStyle, color: string, boxes: readonly DisplayBox[], arrangement: Arrangement): PdfHostDraft | null {
	const byPage = new Map<number, UserRect[]>()
	for (const box of boxes.slice(0, maxRects)) {
		const i = nearestPage(arrangement.slots, { x: box.x + box.w / 2, y: box.y + box.h / 2 })
		if (i < 0) continue
		const slot = arrangement.slots[i].page
		const rect = rectToUser(arrangement.matrices[i], { x: box.x - slot.x, y: box.y - slot.y, w: box.w, h: box.h })
		byPage.set(i + 1, [...(byPage.get(i + 1) ?? []), rounded(rect)])
	}
	if (!byPage.size) return null
	return { t: 'text', style, color, parts: [...byPage].map(([page, rects]) => ({ page, rects })) }
}

/** One other person's tool in hand, as this device draws it (world). */
export interface PeerMark {
	/** Their colour (`#rrggbb`), outlining it. */
	color: string
	name: string
	/** What it will make. */
	kind: 'cover' | 'redaction' | TextMarkStyle
	/** Its boxes in this device's world. */
	boxes: DisplayBox[]
}

/** A page-space rectangle in this device's world; null on a page it doesn't show. */
function worldBox(arrangement: Arrangement, page: number, rect: UserRect): DisplayBox | null {
	const slot = arrangement.slots[page - 1]
	const matrix = arrangement.matrices[page - 1]
	if (!slot || !matrix || slot.hidden) return null
	const box = rectToDisplay(matrix, rect)
	return { x: box.x + slot.page.x, y: box.y + slot.page.y, w: box.w, h: box.h }
}

/** `f` of the way from one rectangle to another. */
const lerpRect = (a: UserRect, b: UserRect, f: number): UserRect => [0, 1, 2, 3].map((i) => a[i] + (b[i] - a[i]) * f) as UserRect

/** @description The others' tools in hand as this device draws them now: each frame's draft (an area tweened). */
export function peerMarksOf(frames: readonly HostDraftFrame[], arrangement: Arrangement): PeerMark[] {
	const marks: PeerMark[] = []
	for (const frame of frames) {
		const now = pdfHostDraftOf(frame.body)
		if (!now) continue
		const who = { color: frame.peer.color, name: frame.peer.name }
		if (now.t === 'area') {
			const next = pdfHostDraftOf(frame.next)
			const rect = next?.t === 'area' && next.page === now.page ? lerpRect(now.rect, next.rect, frame.f) : now.rect
			const box = worldBox(arrangement, now.page, rect)
			if (box) marks.push({ ...who, kind: now.kind, boxes: [box] })
			continue
		}
		const boxes = now.parts.flatMap((part) => part.rects.map((rect) => worldBox(arrangement, part.page, rect))).filter((box): box is DisplayBox => !!box)
		if (boxes.length) marks.push({ ...who, kind: now.style, boxes })
	}
	return marks
}

/**
 * Tells when a dropped draft of the PDF's tools has its change in the note (see the file's notes): an area once its
 * id is there; a text mark once a mark not there when its drop was first seen shows on one of its pages.
 */
export class PdfDraftHandoff {
	/** Per dropped text draft (`peer:seq`): the ids of the marks on its pages when its drop was first seen. */
	#before = new Map<string, Set<string>>()

	/** @description Whether a dropped draft's change has arrived, with the note's annotations as they are now. */
	arrived(peer: number, frame: HostDraftFrame, annotations: readonly Annotation[]): boolean {
		const draft = pdfHostDraftOf(frame.body)
		if (!draft) return true
		if (draft.t === 'area') return annotations.some((a) => a.id === draft.id)
		const key = `${peer}:${frame.seq}`
		const pages = new Set(draft.parts.map((part) => part.page))
		const marks = annotations.filter((a) => a.type === 'highlight' && pages.has(a.page)).map((a) => a.id)
		const before = this.#before.get(key)
		if (!before) {
			this.#before.set(key, new Set(marks))
			return false
		}
		if (!marks.some((id) => !before.has(id))) return false
		this.#before.delete(key)
		return true
	}

	/** @description Forgets drafts no longer shown. */
	keepOnly(keys: ReadonlySet<string>): void {
		for (const key of this.#before.keys()) if (!keys.has(key)) this.#before.delete(key)
	}
}

/**
 * @description The others' drafts of the PDF's tools, for `SharedSpace.drafts`: drawn on the pages
 *   (`show`), and a dropped one settled once its change is in the note.
 * @param annotations - the note's annotations as this device has them now
 */
export function showPeerDrafts(frames: readonly HostDraftFrame[], settle: (peer: number, seq: number) => void, arrangement: Arrangement, annotations: readonly Annotation[], handoff: PdfDraftHandoff, show: (marks: PeerMark[]) => void): void {
	const shown: HostDraftFrame[] = []
	const lingering = new Set<string>()
	for (const frame of frames) {
		if (frame.lingering) {
			if (handoff.arrived(frame.peer.id, frame, annotations)) {
				settle(frame.peer.id, frame.seq)
				continue
			}
			lingering.add(`${frame.peer.id}:${frame.seq}`)
		}
		shown.push(frame)
	}
	handoff.keepOnly(lingering)
	show(peerMarksOf(shown, arrangement))
}
