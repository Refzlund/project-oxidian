/*
	──────────────────────────────
	   Others in the drawing
	──────────────────────────────
	Who else has the note open, and where they are in it, as Figma shows it: each person's pointer as an arrow in
	their colour with their name beside it, and an outline in their colour round what they have selected. This
	person's own place goes out the same way. Shared through the note's live awareness (`shared/live-view.ts`),
	under `PLACE_FIELD`, in drawing (world) coordinates, so each side draws it through its own camera.

	→ KEY: a place is read from another device, so it's checked before it's drawn (`drawingPlaceOf`): anything
	  that isn't a drawing's place, or has a pointer that isn't a pair of finite numbers, draws nothing.
	→ NOTE: the pointer goes out as motion samples, about 60 a second packed into a message every 100 ms, and is
	  played back smoothly through this person's own camera (`shared/live-presence.ts`, `playedPeers`); the
	  place still carries its latest point, for someone joining and for older clients. What others have in hand
	  (a stroke, a drag, a text being typed) is `live-drafts.ts`.
*/

import type { PeerFrame } from '../../shared/live-presence'
import type { Peer, Place } from '../../shared/live-view'
import { boundsOf, type Point } from './geometry'
import { isPath, type DrawingElement } from './model'
import type { DrawingCamera } from './session.svelte'

/** A drawing's place (`Place` of kind `drawing`). */
export type DrawingPlace = Extract<Place, { kind: 'drawing' }>

/** At most this many of a person's selected elements are outlined (a select-all in a huge drawing stays cheap). */
const maxOutlined = 500

/**
 * @description This person's place, to share: the pointer over the canvas in world coordinates (null off it)
 *   and the selected elements' ids, sorted so the same selection is always the same place.
 */
export function drawingPlace(pointer: Point | null, selected: Iterable<string>): DrawingPlace {
	return { kind: 'drawing', x: pointer ? pointer.x : null, y: pointer ? pointer.y : null, selected: [...selected].sort() }
}

/** Whether two places say the same (nothing to send). */
export function samePlace(a: DrawingPlace | null, b: DrawingPlace): boolean {
	return !!a && a.x === b.x && a.y === b.y && a.selected.length === b.selected.length && a.selected.every((id, i) => id === b.selected[i])
}

/**
 * @description Another person's place as this editor can draw it, checked: null when it isn't a drawing's place.
 *   A pointer that isn't two finite numbers is off the canvas; selected ids that aren't text are left out.
 */
export function drawingPlaceOf(place: Place | null): DrawingPlace | null {
	if (!place || typeof place !== 'object' || place.kind !== 'drawing') return null
	const finite = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n)
	const on = finite(place.x) && finite(place.y)
	// (Each id once: the outlines are keyed by id, and a repeated one would break that.)
	const selected = Array.isArray(place.selected) ? [...new Set(place.selected.filter((id): id is string => typeof id === 'string'))].slice(0, maxOutlined) : []
	return { kind: 'drawing', x: on ? place.x : null, y: on ? place.y : null, selected }
}

/**
 * How a drawing's places travel: the drawing's own world coordinates (`worldSpace`), or a host's own space where
 * world coordinates differ from device to device (a PDF's pages, laid out by each device's own settings: each
 * point then travels as a page and a spot on it). A host gives its space as `DrawingHost.shared`.
 * → NOTE: in a host's space a move travels as the elements moved (absolute), never as an offset: an offset in one
 *   device's layout means nothing in another's.
 */
export interface SharedSpace {
	/** The kind of place and draft sent (`Place['kind']`, `Draft.kind`): only this kind is read back. */
	kind: string
	/** How long something dropped stays shown while its change is on its way, at most (ms); `dropLingerMs` when missing. */
	lingerMs?: number
	/** A world point as sent (a drawing: `[x, y]`), or null where it can't be shared (off every page). */
	pointOut(p: Point): number[] | null
	/** A point as received, in this device's world; null where it isn't shown here. */
	pointIn(values: readonly number[]): Point | null
	/** Elements in hand (world), as sent. */
	elementsOut(elements: readonly DrawingElement[]): unknown
	/** Elements as received, in this device's world (checked after: `isElement` and the caps); null when unreadable. */
	elementsIn(sent: unknown): DrawingElement[] | null
	/**
	 * The others' drafts of the host's own gestures (`DrawingSession.hostDraft`: a PDF's area being dragged, its
	 * text being marked), as played back now, for the host to draw: given on every frame, an empty list when there
	 * are none. The host settles a dropped one (`settle`) once it sees its change arrive; until then it stays
	 * (`lingering`), at most `lingerMs`. Optional: without it they show nothing.
	 */
	drafts?(frames: readonly HostDraftFrame[], settle: (peer: number, seq: number) => void): void
	/**
	 * Whether what's made here stays on this device (a PDF whose annotations note syncs nowhere): the others get the pointer alone,
	 * and that only while nothing is in hand. Optional: without it all of it goes.
	 */
	keepsMarks?(): boolean
}

/** One person's draft of a host gesture, as played back now (`SharedSpace.drafts`). */
export interface HostDraftFrame {
	peer: Peer
	seq: number
	/** The body shown now (the host's own, as it sent it), and the next to tween towards, `f` of the way. */
	body: unknown
	next: unknown | null
	f: number
	/** Dropped, waiting for its change to arrive. */
	lingering: boolean
}

/** A drawing's own space: world coordinates as they are, a move as an offset. */
export const worldSpace: SharedSpace = {
	kind: 'drawing',
	pointOut: (p) => [p.x, p.y],
	pointIn: (values) => (values.length >= 2 ? { x: values[0], y: values[1] } : null),
	elementsOut: (elements) => elements,
	elementsIn: (sent) => (Array.isArray(sent) ? (sent as DrawingElement[]) : null)
}

/**
 * @description This person's place as sent through `space`: a drawing's is `drawingPlace`; a host's space sends its
 *   own kind, the pointer as the space has it (`at`), and the selection.
 */
export function placeOut(space: SharedSpace, pointer: Point | null, selected: Iterable<string>): Place | Record<string, unknown> {
	if (space === worldSpace) return drawingPlace(pointer, selected)
	return { kind: space.kind, at: pointer ? space.pointOut(pointer) : null, selected: [...selected].sort() }
}

/**
 * @description Another person's place as this editor draws it, read through `space` (a drawing's as
 *   `drawingPlaceOf`): null for another kind; the pointer null where it isn't shown here.
 */
export function placeIn(place: unknown, space: SharedSpace): DrawingPlace | null {
	if (space === worldSpace) return drawingPlaceOf(place as Place | null)
	if (!place || typeof place !== 'object' || (place as { kind?: unknown }).kind !== space.kind) return null
	const { at, selected } = place as { at?: unknown; selected?: unknown }
	const values = Array.isArray(at) && at.length <= 8 && at.every((n) => typeof n === 'number' && Number.isFinite(n)) ? space.pointIn(at) : null
	const ok = values && Number.isFinite(values.x) && Number.isFinite(values.y)
	return drawingPlaceOf({ kind: 'drawing', x: ok ? values.x : null, y: ok ? values.y : null, selected: Array.isArray(selected) ? selected : [] } as Place)
}

/** A world point on screen (editor pixels): `world * zoom + camera`. */
export function onScreen(p: Point, camera: DrawingCamera): Point {
	return { x: p.x * camera.zoom + camera.x, y: p.y * camera.zoom + camera.y }
}

/**
 * @description The text colour readable on a name tag of `color` (`#rrggbb`): black or white, whichever
 *   contrasts more (WCAG relative luminance).
 */
export function labelInk(color: string): '#000000' | '#ffffff' {
	const channel = (hex: string) => {
		const c = parseInt(hex, 16) / 255
		return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
	}
	const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(color)
	if (!m) return '#000000'
	const luminance = 0.2126 * channel(m[1]) + 0.7152 * channel(m[2]) + 0.0722 * channel(m[3])
	// Contrast with black is (L + 0.05) / 0.05, with white 1.05 / (L + 0.05): equal at L ≈ 0.179.
	return (luminance + 0.05) / 0.05 >= 1.05 / (luminance + 0.05) ? '#000000' : '#ffffff'
}

/** An outline round one element another person has selected, on screen: a box turned `angle` degrees about its middle. */
export interface PeerOutline {
	id: string
	x: number
	y: number
	w: number
	h: number
	angle: number
}

/** One other person as the editor draws them, in screen (editor) pixels. */
export interface PeerMark {
	/** Their awareness client id (one per device). */
	id: number
	name: string
	/** Their colour, `#rrggbb`. */
	color: string
	/** The name tag's text colour on `color`. */
	ink: string
	/** Their pointer's tip, or null while it's off the canvas. */
	cursor: Point | null
	/** Their selected elements that are in this drawing. */
	outlines: PeerOutline[]
}

/** How much an outline stands off the element it's round, in screen pixels (as this person's own selection's). */
const outlineGap = 4

/**
 * @description Everyone else in the drawing, as drawn now through `camera`: their pointer and their selection's
 *   outlines. People whose place isn't a drawing's (a Markdown editor of the note) are left out.
 * @param elements - the elements as shown, by id: selected ids not among them aren't outlined
 */
export function peerMarks(peers: readonly Peer[], camera: DrawingCamera, elements: ReadonlyMap<string, DrawingElement>): PeerMark[] {
	const marks: PeerMark[] = []
	for (const peer of peers) {
		const place = drawingPlaceOf(peer.place)
		if (!place) continue
		const cursor = place.x !== null && place.y !== null ? onScreen({ x: place.x, y: place.y }, camera) : null
		const outlines: PeerOutline[] = []
		for (const id of place.selected) {
			const el = elements.get(id)
			if (!el) continue
			// A turned shape is outlined turned, as its own selection is; a line by what it covers.
			const box = isPath(el) || !el.angle ? boundsOf(el) : { x: el.x, y: el.y, w: el.w, h: el.h }
			const at = onScreen(box, camera)
			outlines.push({ id, x: at.x - outlineGap, y: at.y - outlineGap, w: box.w * camera.zoom + outlineGap * 2, h: box.h * camera.zoom + outlineGap * 2, angle: isPath(el) ? 0 : (el.angle ?? 0) })
		}
		marks.push({ id: peer.id, name: peer.name, color: peer.color, ink: labelInk(peer.color), cursor, outlines })
	}
	return marks
}

/**
 * @description The others as played back now (`PeerPlayback`): each one's pointer where their motion, interpolated,
 *   has it (their place's pointer until motion comes, and none while their place says it's off the canvas).
 */
export function playedPeers(frames: readonly PeerFrame[], space: SharedSpace = worldSpace): Peer[] {
	return frames.map(({ peer, point }) => {
		const place = placeIn(peer.place, space)
		if (!place) return { ...peer, place: null }
		const at = place.x !== null && point ? space.pointIn(point) : null
		return { ...peer, place: at ? { ...place, x: at.x, y: at.y } : place }
	})
}

/** Who is in the drawing, for a screen reader: "Basia is here", "Basia and Tom are here"; empty when no one. */
export function hereText(marks: readonly PeerMark[]): string {
	const names = [...new Set(marks.map((m) => m.name))]
	if (!names.length) return ''
	if (names.length === 1) return `${names[0]} is here`
	return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]} are here`
}
