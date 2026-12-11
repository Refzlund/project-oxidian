/*
	nerdamer jobs. Runs only inside the maths worker (see `worker/main.ts`); importing this file from
	plugin code would put nerdamer on the main thread.

	→ NOTE: nerdamer keeps global state (variables, functions). nerdamer 2.1.0 has no `flush`; it has
	  `clearVars` and `clearFunctions`. A job that sets either must clear it before returning.
*/

import nerdamer from 'nerdamer'
import type { JobTable } from '../../worker/serve'

export default {
	/**
	 * @description Smoke job: evaluates nerdamer syntax symbolically and answers its text.
	 * @param expression - nerdamer syntax, e.g. `integrate(x*sin(x), x)`
	 * @returns nerdamer's text for the answer, e.g. `sin(x)-x*cos(x)`
	 * @throws nerdamer's parse or evaluation error
	 */
	'nerdamer.evaluate': (expression: string) => nerdamer(expression).toString()
} satisfies JobTable
