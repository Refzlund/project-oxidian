/** Frontmatter keys are matched case-insensitively, like Obsidian's properties. */
export function getProperty(frontmatter: Record<string, unknown> | undefined, name: string): unknown {
	name = name.trim()
	if (!frontmatter || !name) return undefined
	if (name in frontmatter) return frontmatter[name]
	const wanted = name.toLowerCase()
	for (const key of Object.keys(frontmatter)) {
		if (key.toLowerCase() === wanted) return frontmatter[key]
	}
	return undefined
}

export function hasProperty(frontmatter: Record<string, unknown> | undefined, name: string): boolean {
	if (!frontmatter) return false
	const wanted = name.trim().toLowerCase()
	return Object.keys(frontmatter).some((key) => key.toLowerCase() === wanted)
}

/** The key as the note writes it (Bases may pass `location` for `Location`), or `key` when the note doesn't have it. */
export function keyInNote(frontmatter: Record<string, unknown>, key: string): string {
	const wanted = key.trim().toLowerCase()
	return Object.keys(frontmatter).find((k) => k.toLowerCase() === wanted) ?? key.trim()
}

export function isPlainObject(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value)
}
