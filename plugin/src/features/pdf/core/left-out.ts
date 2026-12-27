/*
	What a saved or printed copy leaves out, or has to be looked at for, in words. The sentences are made and recognised
	here, side by side, so what picks these notes out of the rest (`save/copy-choices.ts` `printNotice`) can't be
	silenced by rewording one.
*/

const words = 'is left out'

/**
 * The note for something the copy won't have.
 * @param what - "Page 1: a picture (Signature.png)"
 * @param besides - what follows from it, said with it
 */
export const leftOutNote = (what: string, why: string, besides = ''): string => `${what} ${words}${besides ? `, ${besides}` : ''}: ${why}`

/** Whether a note says something is left out, not only written another way. */
export const saysLeftOut = (note: string): boolean => note.includes(` ${words}`)

const look = 'Look at page'

/**
 * The note for a place the copy may not be right in, that only a person can judge.
 * @param why - what couldn't be told
 * @param of - what has the page, when that isn't a copy
 */
export const lookNote = (page: number, why: string, of = 'the copy'): string => `${look} ${page} of ${of}: ${why}`

/** Whether a note asks to look at the copy. */
export const saysLook = (note: string): boolean => note.startsWith(`${look} `)
