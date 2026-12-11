/*
	The confirm dialog moved to `shared/confirm-choice.ts`, since the calendar uses it too.
	→ NOTE: this re-export stays only until `formatting/section-commands.ts` (another work in progress) imports
	  from `shared/` directly; then delete it.
*/
export { type ConfirmChoice, confirmChoice } from '../../shared/confirm-choice'
