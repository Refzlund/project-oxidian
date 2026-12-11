import { branchStyles, centerStyles, mindColorModes, mindLayouts, mindSpacings, nodeStyles, type BranchStyle, type CenterStyle, type MindColors, type MindLayout, type MindSpacing, type NodeStyle } from './mindmap'

/*
	The names of a mind map's look choices, as the drawing's mind map menu and the settings show them.
	→ Labels are keyed by every value `mindmap.ts` has, so a new choice there can't be left out here.
*/

/** One choice: what's saved, and what it's called. */
export interface Choice<T extends string> {
	value: T
	label: string
}

const layoutLabels: Record<MindLayout, string> = {
	map: 'Map: both sides',
	right: 'To the right',
	left: 'To the left',
	down: 'Tree, downwards',
	radial: 'Around the middle',
	free: 'Free: where you put them'
}
const branchLabels: Record<BranchStyle, string> = { curved: 'Curved', elbow: 'Elbow', rounded: 'Rounded elbow', straight: 'Straight', tapered: 'Tapered' }
const nodeLabels: Record<NodeStyle, string> = { box: 'Boxes', pill: 'Pills', circle: 'Circles', line: 'On the line', text: 'Just text' }
const colourLabels: Record<MindColors, string> = { rainbow: 'A colour per branch', single: 'One colour' }
const centerLabels: Record<CenterStyle, string> = { capsule: 'Roomy pill', pill: 'Pill', box: 'Box', circle: 'Circle', text: 'Just text' }
const spacingLabels: Record<MindSpacing, string> = { compact: 'Compact', normal: 'Normal', roomy: 'Roomy' }

/** Every value of a list with its name. */
const named = <T extends string>(values: readonly T[], labels: Record<T, string>): Choice<T>[] => values.map((value) => ({ value, label: labels[value] }))

export const layoutChoices = named(mindLayouts, layoutLabels)
export const branchChoices = named(branchStyles, branchLabels)
export const nodeChoices = named(nodeStyles, nodeLabels)
export const colourChoices = named(mindColorModes, colourLabels)
export const centerChoices = named(centerStyles, centerLabels)
export const spacingChoices = named(mindSpacings, spacingLabels)
