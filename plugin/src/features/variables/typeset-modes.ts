/*
	The choices of the "Typeset answers" setting ([[Answers as rendered maths]]), apart from `typeset.ts` so
	the settings can read them without loading what draws the maths.
*/

/** When answers are typeset: only those that need it (the default), always, or never. */
export const typesetModes = ['needed', 'always', 'never'] as const
export type TypesetMode = (typeof typesetModes)[number]

/** The setting's choices, as the settings page lists them. */
export const typesetChoices: readonly { value: TypesetMode; label: string }[] = [
	{ value: 'needed', label: 'When it reads better' },
	{ value: 'always', label: 'Always' },
	{ value: 'never', label: 'Never' }
]
