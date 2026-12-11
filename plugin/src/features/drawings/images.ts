/*
	Images in drawings, the parts that need no Obsidian: which files are images, a pasted picture's name,
	and the size a new image first takes (its own, shrunk to fit, never enlarged, aspect kept).
*/

/** The image types Obsidian shows. */
export const imageExtensions = ['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp', 'avif'] as const

/** Whether a path (or file name) is an image Obsidian shows. */
export function isImagePath(path: string): boolean {
	const dot = path.lastIndexOf('.')
	return dot >= 0 && (imageExtensions as readonly string[]).includes(path.slice(dot + 1).toLowerCase())
}

/**
 * Whether a picture file (dropped or pasted) is one Obsidian shows: by its name, or by its type when its
 * name says nothing (HEIC or TIFF pictures, which Obsidian can't show, aren't).
 */
export function isShownImage(file: { name: string; type: string }): boolean {
	if (isImagePath(file.name)) return true
	return file.type.startsWith('image/') && isImagePath(pastedImageName(file.type))
}

/** A pasted picture's file name, as Obsidian's own: `Pasted image 20261210113000.png`. */
export function pastedImageName(type: string, now = new Date()): string {
	const ext = type === 'image/jpeg' ? 'jpg' : (type.split('/')[1] ?? 'png').replace('svg+xml', 'svg')
	const p = (n: number) => String(n).padStart(2, '0')
	const stamp = `${now.getFullYear()}${p(now.getMonth() + 1)}${p(now.getDate())}${p(now.getHours())}${p(now.getMinutes())}${p(now.getSeconds())}`
	return `Pasted image ${stamp}.${ext}`
}

/** The largest side a new image gets, in drawing units. */
export const maxImageSide = 480

/** `w` × `h` scaled down to fit `max` on its larger side; tiny or unknown sizes get a square. */
export function initialImageSize(w: number, h: number, max = maxImageSide): { w: number; h: number } {
	if (!(w > 0) || !(h > 0)) return { w: max / 2, h: max / 2 }
	const scale = Math.min(1, max / Math.max(w, h))
	return { w: Math.round(w * scale), h: Math.round(h * scale) }
}
