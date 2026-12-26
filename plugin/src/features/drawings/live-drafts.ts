/*
	──────────────────────────────
	   What others have in hand
	──────────────────────────────
	A drawing's drafts (`DRAFT_FIELD`, sent and played back by `shared/live-presence.ts`): what someone is drawing,
	typing or dragging, shown to the others as it happens, never written into the note until it's committed. Here:
	what a draft says (`DrawingDraftBody`), how it's made from what the editor has in hand, how it's checked when
	it arrives, how it's laid over the drawing as it is here (`withPreviews`), and how a dropped one is known to
	have arrived as a change (`DraftHandoff`).

	Two shapes of body:
	- A move says only where its first element (the anchor) ended up: everything moving shifts by as much as the
	  anchor needs to get there from where it is HERE. Its offset also rides each pointer sample (`moveValues`), so
	  it moves as smoothly as the pointer. Being where it should END, not how far to go, it never moves twice when
	  the note's change arrives before the drag's end does. What moves is the sender's selection (`movingIds`
	  of their `place.selected`), so a big selection costs nothing extra.
	- Everything else says what's in hand as elements (`put`), and what it took away (`gone`): a stroke, a box
	  being drawn, a text being typed, a resize, an eraser's cuts. Played back tweened between snapshots.

	→ KEY: a preview is drawn, nothing else. It never goes into `elements`, so nothing picks it, saves it, undoes
	  it or snaps to it: hit-testing, undo and remote merging all keep the note's own elements.
	→ KEY: the element this person has in hand themselves (a gesture's, the text they type) shows as they have
	  it, not as a peer's preview: the drag in hand wins when it's dropped (`remote-rebase.ts`), so it wins on
	  screen too. Two people may drag one element at once; both drops go into the note and every device ends up
	  with the same one (`live-drafts-server.test.ts`).
*/

import { hundredths, lerpValues, type DraftFrame, type PeerFrame } from '../../shared/live-presence'
import { movingIds, moveBy } from './edit'
import { isElement, isPath, isStroke, type BoxElement, type DrawingElement } from './model'
import { placeIn, worldSpace, type HostDraftFrame, type SharedSpace } from './presence'
import { keepBound } from './values'

/** The gestures a drawing's draft can come from. */
export const draftGestures = ['move', 'resize', 'rotate', 'create', 'path', 'point', 'label', 'arc', 'crop', 'erase', 'stroke', 'text', 'rename'] as const
export type DraftGesture = (typeof draftGestures)[number]

/** What a drawing's draft says (`Draft.body` of kind `drawing`), in this device's world. */
export type DrawingDraftBody =
	| {
			g: 'move'
			/** The first element moving (not one held by a value), and where it was when the drag started. */
			anchor: [id: string, x: number, y: number]
			/** How far it has moved, snapped as the sender snaps it. */
			dx: number
			dy: number
	  }
	| {
			g: DraftGesture
			/** The elements as in hand (changed or new). */
			put: DrawingElement[]
			/** The ids it took away. */
			gone: string[]
	  }

/** What the editor sends of what's in hand: a drawing's draft, or a host's own gesture (`HostDraftBody`). */
export type HeldDraft = DrawingDraftBody | HostDraftBody

/** A host's own gesture in hand (`DrawingSession.hostDraft`): its body, already in the host's space, sent as is. */
export interface HostDraftBody {
	g: 'host'
	host: unknown
}

/** @description Whether a draft's body (as received) is a host gesture's (`SharedSpace.drafts` draws it). */
export function isHostBody(body: unknown): body is HostDraftBody {
	return !!body && typeof body === 'object' && (body as { g?: unknown }).g === 'host' && 'host' in body
}

/** @description A body as sent through `space`: its elements turned into the space's (`elementsOut`). */
export function sentBody(body: HeldDraft, space: SharedSpace): unknown {
	if (body.g === 'host') return body
	return 'anchor' in body ? body : { g: body.g, put: space.elementsOut(body.put), gone: body.gone }
}

/** Most elements one draft carries: a bigger resize or rotation shows only as the sender's outline. */
export const maxDraftElements = 80
/** Most points of one element in a draft (a long stroke is sent thinned to this). */
export const maxDraftPoints = 1000
/** Most ids a draft takes away. */
const maxGone = 500

/* ──────────────────────────────  Sending  ────────────────────────────── */

/** An element rounded to hundredths, as a draft carries it (short JSON, and nothing the eye could see). */
export function quantized<T extends DrawingElement>(el: T): T {
	const out: Record<string, unknown> = { ...el }
	for (const key of ['x', 'y', 'w', 'h', 'angle']) if (typeof out[key] === 'number') out[key] = hundredths(out[key] as number)
	if (Array.isArray(out.points)) {
		let points = out.points as number[][]
		// (Thinned evenly, keeping the last: a long stroke still reads as itself.)
		if (points.length > maxDraftPoints) {
			const step = points.length / maxDraftPoints
			points = [...Array.from({ length: maxDraftPoints - 1 }, (_, i) => points[Math.floor(i * step)]), points[points.length - 1]]
		}
		out.points = points.map((p) => p.map(hundredths))
	}
	return out as T
}

/**
 * @description A draft of the elements a gesture changed: those in `now` that aren't what they were in `before`
 *   (changed or new), and the ids `before` had that are gone. Null when nothing changed yet, or when more changed
 *   than a draft carries (`maxDraftElements`): the others then see the outline of the sender's selection only.
 */
export function elementsDraft(g: DraftGesture, before: readonly DrawingElement[], now: readonly DrawingElement[]): DrawingDraftBody | null {
	const was = new Map(before.map((el) => [el.id, el]))
	const put: DrawingElement[] = []
	for (const el of now) {
		if (was.get(el.id) === el) continue
		if (put.length >= maxDraftElements) return null
		put.push(quantized(el))
	}
	const here = new Set(now.map((el) => el.id))
	const gone = before.filter((el) => !here.has(el.id)).map((el) => el.id)
	if (gone.length > maxGone) return null
	return put.length || gone.length ? { g, put, gone } : null
}

/** @description A draft of elements in hand as they are (a stroke being drawn, a text being typed). */
export function heldDraft(g: 'stroke' | 'text' | 'rename', put: readonly DrawingElement[], gone: readonly string[] = []): DrawingDraftBody {
	return { g, put: put.map(quantized), gone: [...gone] }
}

/**
 * @description A move's draft: the anchor (the first moving element whose place isn't held by a value) where it
 *   was in `before`, and the offset. Null when nothing that moves can show it.
 */
export function moveDraft(before: readonly DrawingElement[], ids: ReadonlySet<string>, dx: number, dy: number): DrawingDraftBody | null {
	const anchor = before.find((el) => ids.has(el.id) && !el.bind?.x?.trim() && !el.bind?.y?.trim())
	if (!anchor) return null
	return { g: 'move', anchor: [anchor.id, hundredths(anchor.x), hundredths(anchor.y)], dx: hundredths(dx), dy: hundredths(dy) }
}

/** @description The pointer sample's values during a move: the pointer, then the offset (played back smoothly). */
export function moveValues(pointer: { x: number; y: number }, dx: number, dy: number): number[] {
	return [pointer.x, pointer.y, dx, dy]
}

/* ──────────────────────────────  Receiving  ────────────────────────────── */

/** Bodies already checked, by space and identity: a draft is looked at every frame while it plays. */
const checked = new WeakMap<SharedSpace, WeakMap<object, DrawingDraftBody | null>>()

const finite = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n)

/**
 * @description Another person's drawing draft as received, checked: null for anything that isn't one. Elements
 *   must be elements (`isElement`), within the caps; ids text.
 */
export function drawingDraftOf(body: unknown, space: SharedSpace = worldSpace): DrawingDraftBody | null {
	if (!body || typeof body !== 'object' || Array.isArray(body)) return null
	let cache = checked.get(space)
	if (!cache) checked.set(space, (cache = new WeakMap()))
	if (cache.has(body)) return cache.get(body) ?? null
	const result = check(body as Record<string, unknown>, space)
	cache.set(body, result)
	return result
}

function check(b: Record<string, unknown>, space: SharedSpace): DrawingDraftBody | null {
	if (!(draftGestures as readonly unknown[]).includes(b.g)) return null
	// (An offset only means something in world coordinates every device shares.)
	if ('anchor' in b) {
		if (space !== worldSpace || b.g !== 'move') return null
		const a = b.anchor
		if (!Array.isArray(a) || a.length !== 3 || typeof a[0] !== 'string' || !finite(a[1]) || !finite(a[2])) return null
		if (!finite(b.dx) || !finite(b.dy)) return null
		return { g: 'move', anchor: [a[0], a[1], a[2]], dx: b.dx, dy: b.dy }
	}
	if (!Array.isArray(b.gone) || b.gone.length > maxGone || !b.gone.every((id) => typeof id === 'string')) return null
	let put: unknown
	try {
		put = space.elementsIn(b.put)
	} catch {
		// RECOVER: another device's draft the host's space can't read (`SharedSpace.elementsIn` should check before it
		// converts; this is the backstop): no preview, as for any other draft that doesn't check out.
		return null
	}
	if (!Array.isArray(put) || put.length > maxDraftElements || !put.every(isDraftElement)) return null
	return { g: b.g as DraftGesture, put, gone: b.gone as string[] }
}

/** Fields a draft's element may have, by the type each must be: every one is checked before anything reads it. */
const stringFields = ['text', 'name', 'stroke', 'fill', 'textColor', 'src', 'link', 'icon', 'plot', 'caption', 'linkTo', 'align', 'valign', 'strokeStyle', 'strokeEdges', 'route', 'labelStyle', 'labelFill', 'startHead', 'endHead', 'brush', 'fadeBy', 'thread']
const numberFields = ['angle', 'strokeWidth', 'flow', 'opacity', 'fontSize', 'radius', 'labelAt', 'size', 'arcFrom', 'arcSweep', 'zoom', 'grain']
const booleanFields = ['autoSize', 'locked', 'sticky', 'closed', 'jump', 'avoid', 'pressure', 'highlighter', 'arcOpen', 'border', 'header']

const plainObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const finiteList = (v: unknown, min: number, max: number) => Array.isArray(v) && v.length >= min && v.length <= max && v.every(finite)

/** An attachment of a line's end: to an id, maybe at a spot on it. */
function isAttachment(v: unknown): boolean {
	if (v === undefined) return true
	if (!plainObject(v) || typeof v.id !== 'string') return false
	return (v.at === undefined || finiteList(v.at, 2, 2)) && (v.along === undefined || finite(v.along))
}

/**
 * @description Whether another device's element can be drawn here as it is: an element (`isElement`), and every field
 *   the editor reads of the type it reads it as: words, finite numbers, true or false, points of 2 to 4 finite
 *   numbers (at most `maxDraftPoints`), attachments, groups, a crop, bindings. `isElement` alone checks only what a
 *   note must have to be read at all; a preview is drawn the moment it arrives, so it's checked in full.
 */
export function isDraftElement(value: unknown): value is DrawingElement {
	if (!isElement(value)) return false
	const el = value as unknown as Record<string, unknown>
	const has = (key: string) => el[key] !== undefined
	if (stringFields.some((key) => has(key) && typeof el[key] !== 'string')) return false
	if (numberFields.some((key) => has(key) && !finite(el[key]))) return false
	if (booleanFields.some((key) => has(key) && typeof el[key] !== 'boolean')) return false
	if (has('points') && !(Array.isArray(el.points) && el.points.length <= maxDraftPoints && el.points.every((p) => finiteList(p, 2, 4)))) return false
	if (has('groups') && !(Array.isArray(el.groups) && el.groups.every((g) => typeof g === 'string'))) return false
	if (has('crop') && !finiteList(el.crop, 4, 4)) return false
	if (!isAttachment(el.start) || !isAttachment(el.end)) return false
	if (has('bind') && !(plainObject(el.bind) && Object.values(el.bind).every((v) => v === undefined || typeof v === 'string'))) return false
	if (has('widthBy') && !(Array.isArray(el.widthBy) && el.widthBy.every((w) => typeof w === 'string'))) return false
	if ((has('mind') && !plainObject(el.mind)) || (has('chart') && !plainObject(el.chart))) return false
	return true
}

/**
 * Element types that load or read something by its address (a web page, a picture, a PDF; a chart's data, which may
 * be another note's): never loaded for a preview.
 */
const loadsByAddress = new Set(['embed', 'image', 'pdf', 'quote', 'chart'])
/** Where an element's address is: a chart's is its whole definition, which says where its data is read from. */
const addressKeys = ['src', 'link', 'chart'] as const

/**
 * @description An element of another device's preview, as drawn here: one that would load something by an address
 *   this note doesn't already show (an embed's page, a picture, a PDF part, a chart's data; new or pointed elsewhere)
 *   is a dashed box where it would be, its address left out. A preview is shown before anything is committed; nothing
 *   new loads or is read until the change itself arrives. One the note has, at the same address (a picture resized, an
 *   embed moved), is drawn as itself: its address is the note's own, and a box would make a playing video start again.
 * @param inNote - the note's element with that id, if it has one
 */
export function placeholderFor(el: DrawingElement, inNote: DrawingElement | undefined): DrawingElement {
	if (!loadsByAddress.has(el.type)) return el
	// (As JSON: a chart's definition arrives as a new object, equal or not.)
	const sameAddress = (key: (typeof addressKeys)[number]) => JSON.stringify((inNote as Record<string, unknown> | undefined)?.[key]) === JSON.stringify((el as Record<string, unknown>)[key])
	if (inNote && inNote.type === el.type && addressKeys.every(sameAddress)) return el
	const box: BoxElement = { id: el.id, type: 'rectangle', x: el.x, y: el.y, w: el.w, h: el.h, strokeStyle: 'dashed', fill: 'none' }
	if (el.angle) box.angle = el.angle
	if (el.groups) box.groups = el.groups
	return box
}

/** One person's draft as laid over the drawing now. */
export type Preview =
	| {
			kind: 'move'
			/** What moves: the sender's selection as it moves here. */
			ids: ReadonlySet<string>
			anchor: string
			/** Where the anchor should be now. */
			x: number
			y: number
	  }
	| {
			kind: 'put'
			/** The elements as in hand now, by id (tweened). */
			put: DrawingElement[]
			gone: readonly string[]
	  }

/** @description The angle `f` of the way from `a` to `b` degrees, the short way round. */
function lerpAngle(a: number, b: number, f: number): number {
	const turn = ((((b - a) % 360) + 540) % 360) - 180
	return a + turn * f
}

/**
 * @description An element `f` of the way from snapshot `a` to `b` of it: its box, angle and points slide; a
 *   line growing (a stroke being drawn) shows as many more of its points as playback has reached. Anything that
 *   isn't a number (its text, colour) is `b`'s from halfway.
 */
export function tweenElement(a: DrawingElement, b: DrawingElement, f: number): DrawingElement {
	if (f <= 0) return a
	if (f >= 1 || a.type !== b.type) return b
	const out: Record<string, unknown> = { ...(f < 0.5 ? a : b) }
	for (const key of ['x', 'y', 'w', 'h'] as const) out[key] = a[key] + (b[key] - a[key]) * f
	if (a.angle !== undefined || b.angle !== undefined) out.angle = lerpAngle(a.angle ?? 0, b.angle ?? 0, f)
	const pa = (a as { points?: number[][] }).points
	const pb = (b as { points?: number[][] }).points
	if (pa && pb) {
		if (pa.length === pb.length) out.points = pa.map((p, i) => lerpValues(p, pb[i], f))
		else if (pb.length > pa.length) {
			// (Growing: its new points come in as playback reaches them, where `b` has them.)
			out.points = pb.slice(0, Math.max(2, Math.round(pa.length + (pb.length - pa.length) * f)))
			for (const key of ['x', 'y', 'w', 'h'] as const) out[key] = b[key]
		} else out.points = f < 0.5 ? pa : pb
	}
	return out as DrawingElement
}

/**
 * @description One person's draft, as played back now (`frame`), as a preview over `elements`. Null when there's
 *   nothing to show yet, or its body doesn't check out.
 * @param point - their pointer's values now: during a move, its offset as smoothly as the pointer
 * @param selected - their selection (`place.selected`): what a move moves
 */
export function previewOf(frame: DraftFrame, point: readonly number[] | null, selected: readonly string[], elements: readonly DrawingElement[], space: SharedSpace = worldSpace): Preview | null {
	if (!frame.draft) return null
	// (A host's own gesture is the host's to draw: `SharedSpace.drafts`.)
	if (isHostBody(frame.draft.body)) return null
	const a = drawingDraftOf(frame.draft.body, space)
	if (!a) return null
	const b = frame.next ? drawingDraftOf(frame.next.body, space) : null
	if ('anchor' in a) {
		const next = b && 'anchor' in b && b.anchor[0] === a.anchor[0] ? b : a
		// (While it's dragged, the offset rides the pointer's samples, up to the drop itself if it was dropped; from
		// there on it's where it was dropped. The snapshots, a packet apart, are only for when no sample says.)
		const live = point && point.length >= 4 && (!frame.lingering || frame.next !== null)
		const dx = live ? point[2] : a.dx + (next.dx - a.dx) * frame.f
		const dy = live ? point[3] : a.dy + (next.dy - a.dy) * frame.f
		const ids = movingIds(elements, new Set([...selected, a.anchor[0]]))
		return { kind: 'move', ids, anchor: a.anchor[0], x: a.anchor[1] + dx, y: a.anchor[2] + dy }
	}
	const after = b && 'put' in b ? new Map(b.put.map((el) => [el.id, el])) : null
	const inNote = new Map(elements.map((el) => [el.id, el]))
	const put = a.put.map((el) => {
		const to = after?.get(el.id)
		return placeholderFor(to ? tweenElement(el, to, frame.f) : el, inNote.get(el.id))
	})
	return { kind: 'put', put, gone: a.gone }
}

/** The drawing with everyone's previews laid over it, for drawing only. */
export interface Previewed {
	elements: DrawingElement[]
	/** What others are moving: a mind map's layout leaves it where they have it, as it does this person's drag. */
	moving: Set<string>
	/** Elements shown as someone else has them (not as the note has them): not measured as this side's. */
	previewed: Set<string>
}

/**
 * @description `elements` with `previews` laid over them, in order: moves shift what they move by as much as
 *   their anchor needs to get where it should be (arrows on them following), the rest put in place (new ones on
 *   top) or taken away. What this person has in hand (`mine`) stays as they have it. Null when nothing shows.
 */
export function withPreviews(elements: readonly DrawingElement[], previews: readonly Preview[], mine: ReadonlySet<string>): Previewed | null {
	let out: DrawingElement[] = [...elements]
	const moving = new Set<string>()
	const previewed = new Set<string>()
	for (const preview of previews) {
		if (preview.kind === 'move') {
			if (mine.has(preview.anchor)) continue
			const anchor = out.find((el) => el.id === preview.anchor)
			if (!anchor) continue
			const dx = preview.x - anchor.x
			const dy = preview.y - anchor.y
			const ids = new Set([...preview.ids].filter((id) => !mine.has(id)))
			if (!ids.size || (Math.abs(dx) < 0.005 && Math.abs(dy) < 0.005)) continue
			const before = out
			// (Settings a value drives stay where the value puts them, as they do for this person's drag.)
			out = moveBy(before, ids, dx, dy).map((el, i) => (ids.has(el.id) ? keepBound(before[i], el) : el))
			for (const id of ids) {
				moving.add(id)
				previewed.add(id)
			}
			continue
		}
		const put = preview.put.filter((el) => !mine.has(el.id))
		const gone = new Set(preview.gone.filter((id) => !mine.has(id)))
		if (!put.length && !gone.size) continue
		const byId = new Map(put.map((el) => [el.id, el]))
		const placed = new Set<string>()
		out = out.flatMap((el) => {
			if (gone.has(el.id)) return []
			const now = byId.get(el.id)
			if (!now) return [el]
			placed.add(el.id)
			return [now]
		})
		for (const el of put) if (!placed.has(el.id)) out.push(el)
		for (const el of put) previewed.add(el.id)
		for (const id of gone) previewed.add(id)
	}
	return previewed.size ? { elements: out, moving, previewed } : null
}

/* ──────────────────────────────  Handing over at the drop  ────────────────────────────── */

/** Two numbers the same to the eye. */
const near = (a: number | undefined, b: number | undefined) => Math.abs((a ?? 0) - (b ?? 0)) < 0.5

/** Whether the note's element shows what the draft's does (where it matters for the eye). */
function matches(draft: DrawingElement, note: DrawingElement | undefined): boolean {
	if (!note) return false
	// (A stroke is saved under the id it was drawn with: being there is all it takes.)
	if (isStroke(draft)) return true
	if (!near(draft.x, note.x) || !near(draft.y, note.y) || !near(draft.w, note.w) || !near(draft.h, note.h) || !near(draft.angle, note.angle)) return false
	if ((draft.text ?? '').trimEnd() !== (note.text ?? '').trimEnd()) return false
	if (isPath(draft) && isPath(note) && draft.points.length !== note.points.length) return false
	return true
}

/**
 * Tells when a dropped draft's change has arrived, so its preview can go without anything flicking back: the
 * note shows what the draft ended as, or what it ended touching has changed since the drop was first seen (the
 * change came through, maybe tidied on commit: a text's trailing space, a sticky note fitting its words).
 * → NOTE: looked at on every frame from when the drop is seen, so what the note had then is known however soon
 *   the change follows; once arrived, a draft stays arrived (the preview may still be playing towards the drop).
 */
export class DraftHandoff {
	/**
	 * Per dropped draft (`peer:seq`): the note's elements it touched, as they were when its drop was first seen (as
	 * JSON: the editor reads every arrival afresh, so an element unchanged is a new object all the same).
	 */
	#seen = new Map<string, Map<string, string>>()
	/** Dropped drafts whose change has arrived. */
	#arrived = new Set<string>()

	/** @description Whether `frame` (dropped) has its change in `elements`. */
	arrived(peer: number, frame: DraftFrame, elements: readonly DrawingElement[], space: SharedSpace = worldSpace): boolean {
		const key = `${peer}:${frame.seq}`
		if (this.#arrived.has(key)) return true
		// (A host's own gesture is settled by the host, `SharedSpace.drafts`, or ends with the linger.)
		if (isHostBody(frame.newest.body)) return false
		const body = drawingDraftOf(frame.newest.body, space)
		if (!body) return this.#done(key)
		const byId = new Map(elements.map((el) => [el.id, el]))
		const ids = 'anchor' in body ? [body.anchor[0]] : [...body.put.map((el) => el.id), ...body.gone]
		const seen = this.#seen.get(key)
		const now = (id: string) => JSON.stringify(byId.get(id)) ?? ''
		if (!seen) this.#seen.set(key, new Map(ids.map((id) => [id, now(id)])))
		else if (ids.some((id) => seen.get(id) !== now(id))) return this.#done(key)
		if ('anchor' in body) {
			const anchor = byId.get(body.anchor[0])
			return !anchor || (near(anchor.x, body.anchor[1] + body.dx) && near(anchor.y, body.anchor[2] + body.dy)) ? this.#done(key) : false
		}
		const shows = body.put.every((el) => matches(el, byId.get(el.id))) && body.gone.every((id) => !byId.has(id))
		return shows ? this.#done(key) : false
	}

	#done(key: string): true {
		this.#seen.delete(key)
		this.#arrived.add(key)
		return true
	}

	/** @description Forgets drafts no longer shown (settled, timed out, or their sender gone): `keys` are those still shown. */
	keepOnly(keys: ReadonlySet<string>): void {
		for (const key of this.#seen.keys()) if (!keys.has(key)) this.#seen.delete(key)
		for (const key of this.#arrived) if (!keys.has(key)) this.#arrived.delete(key)
	}
}

/**
 * @description Everyone's drafts as previews now, over `elements` (the note's, as this side has them). A dropped
 *   draft whose change has arrived goes (`settle`, which tells playback) once its playback has reached the drop,
 *   so it never jumps ahead of the pointer that made it. Drafts that aren't a drawing's show nothing.
 * @param settle - playback's `PeerPlayback.settle`
 */
export function previewsOf(frames: readonly PeerFrame[], elements: readonly DrawingElement[], handoff: DraftHandoff, settle: (peer: number, seq: number) => void, space: SharedSpace = worldSpace): Preview[] {
	const previews: Preview[] = []
	const shown = new Set<string>()
	const hosts: HostDraftFrame[] = []
	for (const frame of frames) {
		const selected = placeIn(frame.peer.place, space)?.selected ?? []
		for (const draft of frame.drafts) {
			if (draft.newest.kind !== space.kind) continue
			// A host's own gesture: the host draws it and settles it (never taken for elements, which would settle it
			// at once and let its drop vanish before the change arrived).
			if (isHostBody(draft.newest.body)) {
				const now = draft.draft ?? draft.newest
				hosts.push({ peer: frame.peer, seq: draft.seq, body: isHostBody(now.body) ? now.body.host : null, next: draft.next && isHostBody(draft.next.body) ? draft.next.body.host : null, f: draft.f, lingering: draft.lingering })
				continue
			}
			if (draft.lingering) {
				const key = `${frame.peer.id}:${draft.seq}`
				const reached = draft.draft === draft.newest
				if (handoff.arrived(frame.peer.id, draft, elements, space) && reached) {
					settle(frame.peer.id, draft.seq)
					continue
				}
				shown.add(key)
			}
			const preview = previewOf(draft, frame.point, selected, elements, space)
			if (preview) previews.push(preview)
		}
	}
	handoff.keepOnly(shown)
	space.drafts?.(hosts, settle)
	return previews
}
