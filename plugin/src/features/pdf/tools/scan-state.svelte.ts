/*
	──────────────────────────────
	      The scan screen's state
	──────────────────────────────
	The photos being made into a PDF, each with its corners, filter and turn; the page being edited; the
	camera while it is on. *Done* straightens, filters and encodes every page (`scan.ts`,
	`scan-capture.ts`) and writes the PDF.
*/

import { guessCorners, type Corners, type Point, type RgbaImage, type ScanFilter } from '../convert/perspective'
import { buildScanPdf, processScan } from './scan'
import { decodePhoto, encodePage, grabFrame, startCamera, stopCamera, thumbnailOf } from './scan-capture'

/** The size the corner editor shows a photo at, in CSS pixels on its longer side. */
export const editorSize = 460

/**
 * What the scan screen does with the PDF it made: saves it (or hands it to Organise).
 *
 * @param ocr - present when the person asked for the scan to be made searchable: told each stage of reading
 */
export type ScanSave = (bytes: Uint8Array, ocr?: { progress: (text: string) => void }) => Promise<void>

/** One photo on the scan screen. */
export class ScanPhoto {
	/** Set from the photo in the constructor. */
	corners = $state<Corners>(guessCorners(1, 1))
	filter = $state<ScanFilter>('original')
	turn = $state<0 | 90 | 180 | 270>(0)
	/** The photo at the editor's size (drawn once). */
	readonly picture: HTMLCanvasElement

	constructor(readonly image: RgbaImage) {
		this.corners = guessCorners(image.width, image.height)
		this.picture = thumbnailOf(image, editorSize)
	}

	/** Editor pixels per photo pixel. */
	get scale(): number {
		return this.picture.width / this.image.width
	}

	/**
	 * Moves one corner to a point on the editor, kept on the photo.
	 *
	 * @param index - 0 top-left, 1 top-right, 2 bottom-right, 3 bottom-left
	 */
	moveCorner(index: number, to: Point): void {
		const x = Math.min(this.image.width, Math.max(0, to.x / this.scale))
		const y = Math.min(this.image.height, Math.max(0, to.y / this.scale))
		const next = [...this.corners] as Corners
		next[index] = { x, y }
		this.corners = next
	}

	/** Puts the corners on the photo's edges (a photo already cropped to the page). */
	wholePhoto(): void {
		this.corners = guessCorners(this.image.width, this.image.height, 0)
	}

	turnRight(): void {
		this.turn = ((this.turn + 90) % 360) as 0 | 90 | 180 | 270
	}
}

export class ScanState {
	photos = $state<ScanPhoto[]>([])
	/** The photo in the corner editor. */
	current = $state(0)
	/** The camera, while it is on. Raw: a stream mustn't be proxied. */
	camera = $state.raw<MediaStream | null>(null)
	/** The screen closed: a camera that only now said yes is turned off at once. Plain: nothing shows it. */
	#closed = false

	get photo(): ScanPhoto | undefined {
		return this.photos[this.current]
	}

	/** Adds photos picked from files; one the browser can't read is skipped and named. */
	async addFiles(files: readonly File[]): Promise<string[]> {
		const unreadable: string[] = []
		for (const file of files) {
			try {
				this.photos = [...this.photos, new ScanPhoto(await decodePhoto(file))]
			} catch (error) {
				console.warn(`[Oxidian] PDF tools: ${file.name} couldn’t be read as a picture and was skipped`, error)
				unreadable.push(file.name)
			}
		}
		this.current = Math.max(0, this.photos.length - 1)
		return unreadable
	}

	/**
	 * Turns the camera on. The browser may take a while to ask and answer; a stream that arrives after the
	 * screen closed (or while another is on) is stopped, so the camera never stays on behind it.
	 */
	async startCamera(): Promise<void> {
		const stream = await startCamera()
		if (this.#closed || this.camera) {
			stopCamera(stream)
			return
		}
		this.camera = stream
	}

	/** Takes the camera's current frame as a new photo. */
	takePhoto(video: HTMLVideoElement): void {
		this.photos = [...this.photos, new ScanPhoto(grabFrame(video))]
		this.current = this.photos.length - 1
	}

	/** Turns the camera off. */
	stopCamera(): void {
		stopCamera(this.camera)
		this.camera = null
	}

	/** The screen closed: the camera goes off, now and when a late answer turns it on. */
	close(): void {
		this.#closed = true
		this.stopCamera()
	}

	/** Moves a photo one place earlier (-1) or later (+1). */
	move(index: number, by: -1 | 1): void {
		const to = index + by
		if (to < 0 || to >= this.photos.length) return
		const next = [...this.photos]
		;[next[index], next[to]] = [next[to], next[index]]
		this.photos = next
		this.current = to
	}

	remove(index: number): void {
		this.photos = this.photos.filter((_, i) => i !== index)
		this.current = Math.min(this.current, Math.max(0, this.photos.length - 1))
	}

	/**
	 * Straightens, filters and encodes every photo, and writes them as a PDF.
	 *
	 * @param progress - told each page as it is made
	 */
	async build(progress: (page: number, of: number) => void): Promise<Uint8Array> {
		const pages = []
		for (const [i, photo] of this.photos.entries()) {
			progress(i + 1, this.photos.length)
			pages.push(await encodePage(processScan({ image: photo.image, corners: photo.corners, filter: photo.filter, turn: photo.turn })))
		}
		return buildScanPdf(pages)
	}
}
