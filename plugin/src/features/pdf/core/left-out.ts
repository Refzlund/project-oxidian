/*
	What a saved or printed copy leaves out, in words. The sentence is made and recognised here, side by side, so what
	picks these notes out of the rest (`save/copy-choices.ts` `printNotice`) can't be silenced by rewording one.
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
