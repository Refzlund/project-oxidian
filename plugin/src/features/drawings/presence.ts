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
	→ NOTE: sync sends the awareness at most every 50 ms; `placePublisher` also skips a place that hasn't changed and
	  sends a pointer that only moved at most every `pointerInterval` (a changed selection goes at once).
*/

import type { Awareness } from 'y-protocols/awareness'
import { PLACE_FIELD, peersOf, type Peer, type Place } from '../../shared/live-view'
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

/** Who is in the drawing, for a screen reader: "Basia is here", "Basia and Tom are here"; empty when no one. */
export function hereText(marks: readonly PeerMark[]): string {
	const names = [...new Set(marks.map((m) => m.name))]
	if (!names.length) return ''
	if (names.length === 1) return `${names[0]} is here`
	return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]} are here`
}

/** Sends this person's place to the others in the note. */
export interface PlacePublisher {
	/** Shares `place`, unless it's the place last shared. */
	publish(place: DrawingPlace): void
	/** Takes this person's place away (the drawing closed, or let go of the note). */
	leave(): void
}

/**
 * The least time between two places sent when only the pointer moved, in ms. Sync sends the awareness at most
 * every 50 ms, so a pointer moving over the drawing would go out 20 times a second: about 3,600 of the server's
 * billed requests an hour (socket messages count 1/20) with nothing typed, over the 3,500 an hour a person's
 * live editing is budgeted (`server/tests/e2e-budget.test.ts`). At 120 ms it's about 8 a second, ≈1,500 an hour,
 * still smooth enough to follow. A changed selection isn't held back: it's what others act on.
 */
export const pointerInterval = 120

/** The clock a publisher is timed by: the real one, or a test's. */
export interface PublishClock {
	/** Now, in ms. */
	now(): number
	/** Calls `fn` in `ms`; returns a function that stops it. */
	later(fn: () => void, ms: number): () => void
}

/** The real clock. */
const realClock: PublishClock = {
	now: () => Date.now(),
	later(fn, ms) {
		const timer = setTimeout(fn, ms)
		return () => clearTimeout(timer)
	}
}

/**
 * @description A publisher of this person's place into `awareness` (`PLACE_FIELD`). A place that only moves the
 *   pointer is sent at most every `pointerInterval`: one arriving sooner waits, and only the latest waiting one
 *   goes when the time is up, so the last place always arrives. Any other change (the selection, the first
 *   place) goes at once, and takes the waiting one's place.
 * @param clock - what it's timed by (tests pass their own)
 */
export function placePublisher(awareness: Awareness, clock: PublishClock = realClock): PlacePublisher {
	/** The place last sent, and when. */
	let last: DrawingPlace | null = null
	let sentAt = 0
	/** A pointer move waiting for `pointerInterval` to pass, and the timer that sends it. */
	let waiting: DrawingPlace | null = null
	let stopTimer: (() => void) | null = null

	const send = (place: DrawingPlace) => {
		stopTimer?.()
		stopTimer = null
		waiting = null
		last = place
		sentAt = clock.now()
		awareness.setLocalStateField(PLACE_FIELD, place)
	}
	const pointerOnly = (place: DrawingPlace) => !!last && samePlace(last, { ...place, x: last.x, y: last.y })

	return {
		publish(place) {
			if (samePlace(last, place)) {
				// (Back where it was sent from: nothing waits to go.)
				stopTimer?.()
				stopTimer = null
				waiting = null
				return
			}
			const wait = sentAt + pointerInterval - clock.now()
			if (!pointerOnly(place) || wait <= 0) {
				send(place)
				return
			}
			waiting = place
			stopTimer ??= clock.later(() => {
				stopTimer = null
				if (waiting) send(waiting)
			}, wait)
		},
		leave() {
			stopTimer?.()
			stopTimer = null
			waiting = null
			last = null
			// (The awareness may already be gone with the link: then there's nothing to take back.)
			if (awareness.getLocalState()) awareness.setLocalStateField(PLACE_FIELD, null)
		}
	}
}

/**
 * @description Follows the others in the note: `changed` with everyone else (`peersOf`) at once, and again
 *   whenever someone else joins, moves or leaves (this person's own place going out doesn't count).
 * @returns stops following
 */
export function watchPeers(awareness: Awareness, changed: (peers: Peer[]) => void): () => void {
	const onChange = ({ added, updated, removed }: { added: number[]; updated: number[]; removed: number[] }) => {
		if ([...added, ...updated, ...removed].every((id) => id === awareness.clientID)) return
		changed(peersOf(awareness))
	}
	awareness.on('change', onChange)
	changed(peersOf(awareness))
	return () => awareness.off('change', onChange)
}
