/*
	How a shape's place in a mind map is written down (`el.mind`). Only the stored fields live here, so
	the element model can name them without pulling in the layout code; the layout, the branches and the
	look's defaults are the plugin's `features/drawings/mindmap.ts`.
*/

/** Where a map's ideas go: either side of the root, one side, a tree downwards, rings around it, or where they're put. */
export type MindLayout = 'map' | 'right' | 'left' | 'down' | 'radial' | 'free';
/** How a branch runs from an idea to the next. */
export type BranchStyle = 'curved' | 'elbow' | 'rounded' | 'straight' | 'tapered';
/**
 * How ideas look: in a box, a pill, a circle, as text sitting on its branch's end (underlined by it), or
 * just text, its branch arriving at one side and its ideas' leaving from the other.
 */
export type NodeStyle = 'box' | 'pill' | 'circle' | 'line' | 'text';
/** Each first branch in a colour of its own, or the whole map in the root's. */
export type MindColors = 'rainbow' | 'single';
/** How far apart ideas are, along their branches and side by side. */
export type MindSpacing = 'compact' | 'normal' | 'roomy';
/**
 * How the root (the map's centre) looks: in a roomy pill (much room above and below its text, a fine
 * outline), a pill, a box, a circle, or as text alone.
 */
export type CenterStyle = 'capsule' | 'pill' | 'box' | 'circle' | 'text';

/** An idea's place in its map (`el.mind`). Only the root has the look fields. */
export interface MindLink {
	/** The idea it branches from; none on the root. */
	parent?: string;
	/** Its place among its parent's ideas (lowest first). */
	order?: number;
	/** Which side of the root a first idea goes, in the `map` layout. */
	side?: 'left' | 'right';
	/** What branches from it is hidden (and left out of the layout), with a count on it to open it again. */
	collapsed?: boolean;
	layout?: MindLayout;
	branch?: BranchStyle;
	nodes?: NodeStyle;
	colors?: MindColors;
	spacing?: MindSpacing;
	center?: CenterStyle;
}
