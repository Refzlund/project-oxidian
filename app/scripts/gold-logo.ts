/*
	──────────────────────────────
	   Gold-horned logo (supporter)
	──────────────────────────────
	Makes the supporter look's artwork from the logo masters in logo/svg (at the repository's root): the
	bull with its horn facets recoloured to gold, for the app's screens and its launcher icon. Every
	other facet keeps its purple.

	Writes:
	  src/lib/assets/oxidian-bull.svg                   the bull alone, as drawn (Settings' header)
	  src/lib/assets/oxidian-bull-gold.svg              the same with gold horns
	  src/lib/assets/oxidian-bull-horns.svg             the horns alone, white: the mask the shine is cut to
	  src/lib/assets/oxidian-app-icon-rounded.svg       the bull on its dark tile, as drawn (pairing, joining)
	  src/lib/assets/oxidian-app-icon-rounded-gold.svg  the same with gold horns
	  src-tauri/gen/android/app/src/main/res/mipmap-…/ic_launcher_gold*.png and
	  mipmap-anydpi-v26/ic_launcher_gold.xml            the gold launcher icon (LauncherIcon.kt switches to it)

	Run from app/: `bun scripts/gold-logo.ts`. Run it again whenever logo/svg changes.

	→ KEY: a horn facet is found by its POSITION among the bull's 70 facets (the masters list them in the same
	  order), and each one is checked against the first colour it had when this was written. A redrawn bull
	  fails that check loudly instead of gilding the wrong facets: pick the horns again (their bounds) and
	  update HORNS.
	→ NOTE: the launcher's monochrome layer (Android's themed icons) is one colour anyway, so the gold icon
	  reuses the existing ic_launcher_monochrome.
*/

import { mkdtemp, mkdir, copyFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const APP = join(import.meta.dir, '..')
const LOGO = join(APP, '../logo/svg')
const ASSETS = join(APP, 'src/lib/assets')
const RES = join(APP, 'src-tauri/gen/android/app/src/main/res')

/**
 * The horn facets: each facet's position among the bull's facets, and the first stop colour of its gradient
 * in the master (the check that the bull is still the one these positions were picked from).
 */
const HORNS = new Map<number, string>([
	[42, '#6735ca'],
	[43, '#6336c0'],
	[44, '#6034ba'],
	[45, '#9164e3'],
	[46, '#421e91'],
	[47, '#8960da'],
	[48, '#c5abf0'],
	[49, '#cbb2f3'],
	[50, '#4d28a0'],
	[51, '#794fce'],
	[52, '#704cb9'],
	[53, '#c4a4f2'],
	[64, '#774eca'],
	[65, '#ac86ef']
])

/** How many facets the bull has; anything else means the master was redrawn. */
const FACETS = 70

/** Gold from shadow to highlight; a purple's lightness picks its point on this ramp. */
const GOLD: [number, number, number][] = [
	[96, 58, 6],
	[168, 110, 18],
	[222, 168, 46],
	[247, 212, 110],
	[255, 243, 196]
]

/** @description A #rrggbb colour's HSL lightness, 0..1. */
function lightness(hex: string): number {
	const n = Number.parseInt(hex.slice(1), 16)
	const r = (n >> 16) & 255
	const g = (n >> 8) & 255
	const b = n & 255
	return (Math.max(r, g, b) + Math.min(r, g, b)) / 510
}

/**
 * @description The gold for a purple of the same lightness, so a horn keeps its facets' light and shade. The
 * bull's purples span about 0.15..0.95 lightness, which is stretched over the whole ramp.
 */
export function goldFor(hex: string): string {
	const t = Math.min(1, Math.max(0, (lightness(hex) - 0.15) / 0.8)) * (GOLD.length - 1)
	const i = Math.min(GOLD.length - 2, Math.floor(t))
	const f = t - i
	const mixed = GOLD[i].map((v, k) => Math.round(v + (GOLD[i + 1][k] - v) * f))
	return `#${mixed.map((v) => v.toString(16).padStart(2, '0')).join('')}`
}

/** One `<path …>` facet of the master: where its tag sits in the text, and what it is filled with. */
interface Facet {
	/** Offset of `<path` in the SVG text. */
	start: number
	/** Offset just past the tag's end. */
	end: number
	/** The tag's text. */
	tag: string
	/** The fill: `url(#id)` for a gradient, or a colour. */
	fill: string
}

/**
 * @description The master's facets, in drawing order: the `<path>` tags after `</defs>` (a clip path's own
 * `<path>` lives inside `<defs>` and is not a facet).
 * @throws when the master doesn't have FACETS facets
 */
function facetsOf(svg: string, file: string): Facet[] {
	const body = svg.indexOf('</defs>')
	const facets: Facet[] = []
	for (const m of svg.slice(body).matchAll(/<path\b[^>]*>/g)) {
		const start = body + (m.index ?? 0)
		const fill = m[0].match(/\bfill="([^"]+)"/)?.[1] ?? ''
		facets.push({ start, end: start + m[0].length, tag: m[0], fill })
	}
	if (facets.length !== FACETS) throw new Error(`[gold-logo] ${file} has ${facets.length} facets, not ${FACETS}: the bull was redrawn; pick the horns again`)
	return facets
}

/** @description The gradient's element (`<linearGradient id=…>…</linearGradient>`) in the SVG text, or null. */
function gradientOf(svg: string, id: string): { start: number; end: number; text: string } | null {
	const m = svg.match(new RegExp(`<(linear|radial)Gradient id="${id}"[^>]*>[\\s\\S]*?</\\1Gradient>`))
	if (!m || m.index === undefined) return null
	return { start: m.index, end: m.index + m[0].length, text: m[0] }
}

/**
 * @description The master with its horn facets in gold: each horn's gradient stops (or plain fill) take the
 * gold of the same lightness.
 * @throws when a horn facet's first colour isn't the one HORNS expects
 */
export function gilded(svg: string, file: string): string {
	const facets = facetsOf(svg, file)
	const edits: { start: number; end: number; text: string }[] = []
	for (const [index, expected] of HORNS) {
		const facet = facets[index]
		const gradientId = facet.fill.match(/^url\(#([^)]+)\)$/)?.[1]
		if (!gradientId) {
			if (facet.fill.toLowerCase() !== expected) throw new Error(`[gold-logo] ${file}: facet ${index} is ${facet.fill}, expected ${expected}`)
			edits.push({ start: facet.start, end: facet.end, text: facet.tag.replace(/\bfill="[^"]+"/, `fill="${goldFor(facet.fill)}"`) })
			continue
		}
		const gradient = gradientOf(svg, gradientId)
		const first = gradient?.text.match(/stop-color="([^"]+)"/)?.[1]
		if (!gradient || first?.toLowerCase() !== expected) throw new Error(`[gold-logo] ${file}: facet ${index}'s gradient starts ${first}, expected ${expected}`)
		edits.push({ ...gradient, text: gradient.text.replace(/stop-color="([^"]+)"/g, (_, colour: string) => `stop-color="${goldFor(colour)}"`) })
	}
	// Applied from the end, so earlier offsets stay valid.
	return edits.sort((a, b) => b.start - a.start).reduce((out, e) => out.slice(0, e.start) + e.text + out.slice(e.end), svg)
}

/**
 * @description The horns alone, in white, with the bull's own size and placement: the mask the shine is cut
 * to. Every other facet is dropped, and the gradients with them.
 */
export function hornsMask(svg: string, file: string): string {
	const facets = facetsOf(svg, file)
	let out = svg
	for (let index = facets.length - 1; index >= 0; index--) {
		const facet = facets[index]
		// A facet's tag is self-closing (`<path … />`), so the tag is the whole element.
		const replacement = HORNS.has(index) ? facet.tag.replace(/\bfill="[^"]+"/, 'fill="#fff"') : ''
		out = out.slice(0, facet.start) + replacement + out.slice(facet.end)
	}
	return out.replace(/<defs>[\s\S]*?<\/defs>/, '')
}

/** @description Reads a master from logo/svg. */
const master = (name: string) => Bun.file(join(LOGO, name)).text()

/** @description Writes the app's copies of the bull and its tile, plain and gold, and the horns' mask. */
async function writeAppArt(): Promise<void> {
	const bull = await master('oxidian-bull.svg')
	const tile = await master('oxidian-app-icon-rounded.svg')
	await Bun.write(join(ASSETS, 'oxidian-bull.svg'), bull)
	await Bun.write(join(ASSETS, 'oxidian-bull-gold.svg'), gilded(bull, 'oxidian-bull.svg'))
	await Bun.write(join(ASSETS, 'oxidian-bull-horns.svg'), hornsMask(bull, 'oxidian-bull.svg'))
	await Bun.write(join(ASSETS, 'oxidian-app-icon-rounded.svg'), tile)
	await Bun.write(join(ASSETS, 'oxidian-app-icon-rounded-gold.svg'), gilded(tile, 'oxidian-app-icon-rounded.svg'))
}

/** The launcher icon's densities, as `tauri icon` names its Android folders. */
const DENSITIES = ['mdpi', 'hdpi', 'xhdpi', 'xxhdpi', 'xxxhdpi']

/** The adaptive gold icon: the gold foreground over the same background, with the shared monochrome layer. */
const ADAPTIVE_GOLD = `<?xml version="1.0" encoding="utf-8"?>
<!-- The supporter look's launcher icon (scripts/gold-logo.ts); LauncherIcon.kt switches between it and ic_launcher. -->
<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">
  <foreground android:drawable="@mipmap/ic_launcher_gold_foreground"/>
  <background android:drawable="@color/ic_launcher_background"/>
  <monochrome android:drawable="@mipmap/ic_launcher_monochrome"/>
</adaptive-icon>
`

/**
 * @description Draws the gold launcher icon with `tauri icon` (the same tool and settings as the purple one,
 * src-tauri/icons/icon-manifest.json) into a scratch folder, then copies its Android files in under
 * `ic_launcher_gold*` names.
 */
async function writeLauncherIcon(): Promise<void> {
	const scratch = await mkdtemp(join(tmpdir(), 'oxidian-gold-icon-'))
	try {
		await Bun.write(join(scratch, 'foreground.svg'), gilded(await master('oxidian-android-foreground.svg'), 'oxidian-android-foreground.svg'))
		await Bun.write(join(scratch, 'default.svg'), gilded(await master('oxidian-app-icon-rounded.svg'), 'oxidian-app-icon-rounded.svg'))
		await copyFile(join(LOGO, 'oxidian-android-monochrome.svg'), join(scratch, 'monochrome.svg'))
		const settings = await Bun.file(join(APP, 'src-tauri/icons/icon-manifest.json')).json()
		await Bun.write(join(scratch, 'manifest.json'), JSON.stringify({ ...settings, default: 'default.svg', android_fg: 'foreground.svg', android_monochrome: 'monochrome.svg' }))
		const out = join(scratch, 'out')
		const run = Bun.spawnSync(['bun', 'run', 'tauri', 'icon', join(scratch, 'manifest.json'), '-o', out], { cwd: APP, stdout: 'pipe', stderr: 'pipe' })
		if (run.exitCode !== 0) throw new Error(`[gold-logo] tauri icon failed (${run.exitCode}): ${run.stderr.toString()}`)
		for (const density of DENSITIES) {
			const from = join(out, 'android', `mipmap-${density}`)
			const to = join(RES, `mipmap-${density}`)
			await mkdir(to, { recursive: true })
			await copyFile(join(from, 'ic_launcher.png'), join(to, 'ic_launcher_gold.png'))
			await copyFile(join(from, 'ic_launcher_round.png'), join(to, 'ic_launcher_gold_round.png'))
			await copyFile(join(from, 'ic_launcher_foreground.png'), join(to, 'ic_launcher_gold_foreground.png'))
		}
		await Bun.write(join(RES, 'mipmap-anydpi-v26', 'ic_launcher_gold.xml'), ADAPTIVE_GOLD)
	} finally {
		await rm(scratch, { recursive: true, force: true })
	}
}

if (import.meta.main) {
	await writeAppArt()
	await writeLauncherIcon()
	console.log('Gold logo written: src/lib/assets and the ic_launcher_gold launcher icon.')
}
