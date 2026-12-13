import { colorNames, type ColorName } from '../../../shared/colors'
import { fallbackPalette, hexOfCss, type LightPalette } from './light-colours'

/*
	──────────────────────────────
	   The theme's light colours
	──────────────────────────────
	Reads the running theme's LIGHT values, even while Obsidian shows the dark theme: a hidden element with
	the `theme-light` class takes the light theme's variables, and its computed colour gives each one.

	→ GOTCHA: `--text-normal` and `--background-secondary` are declared on `body` as `var(--color-base-100)`
	  and `var(--color-base-20)` (Obsidian 1.15.1's `app.css`), so they resolve on `body`, in the theme
	  shown now. The probe reads the base colours they stand for instead, which `.theme-light` itself sets.
*/

/** The variable each palette entry is read from, in a `.theme-light` element. */
const variables: Record<keyof LightPalette, string> = {
	...(Object.fromEntries(colorNames.map((name) => [name, `--color-${name}`])) as Record<ColorName, string>),
	default: '--color-base-100',
	muted: '--color-base-70',
	accent: '--color-accent',
	defaultFill: '--color-base-20'
}

/** A colour no theme uses, standing for "the variable isn't set". */
const unset = 'rgb(1, 2, 3)'
const unsetHex = '#010203'

/** The running theme's light colours; an entry that can't be read keeps Obsidian's default. */
export function readLightPalette(): LightPalette {
	const probe = document.body.createDiv({ cls: 'theme-light' })
	probe.style.display = 'none'
	try {
		const palette = { ...fallbackPalette }
		for (const [key, variable] of Object.entries(variables) as [keyof LightPalette, string][]) {
			// An unknown colour as the fallback: a theme without the variable reads as that, not as inherited text.
			probe.style.color = `var(${variable}, ${unset})`
			const hex = hexOfCss(getComputedStyle(probe).color)
			if (hex && hex !== unsetHex) palette[key] = hex
		}
		return palette
	} finally {
		probe.remove()
	}
}
