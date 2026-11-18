/**
 * Where a drawn tree sits in its pane: the pan and zoom arithmetic, kept apart from the DOM so
 * it can be tested. Screen coordinates are pixels from the pane's top-left corner; a layout
 * point (x, y) is shown at (tx + x * scale, ty + y * scale).
 */

export interface Transform {
	scale: number;
	tx: number;
	ty: number;
}

export interface Point {
	id: string;
	x: number;
	y: number;
}

/**
 * Enough to put a redrawn tree back where it was: the zoom, and one note with the spot on screen
 * it was at. A note rather than raw offsets, because a redraw after a link edit moves things.
 */
export interface Place {
	scale: number;
	anchor: string;
	x: number;
	y: number;
}

/** The transform that shows the whole layout centred, never larger than `max`, and whether `min` got in the way. */
export function fitTransform(layoutW: number, layoutH: number, w: number, h: number, min: number, max: number): Transform & { clamped: boolean } {
	const wanted = Math.min(w / layoutW, h / layoutH, max);
	const scale = Math.max(min, wanted);
	return { scale, tx: (w - layoutW * scale) / 2, ty: (h - layoutH * scale) / 2, clamped: wanted < min };
}

/** The transform that puts a layout point in the middle of the pane at the given zoom. */
export function centreOn(p: { x: number; y: number }, scale: number, w: number, h: number): Transform {
	return { scale, tx: w / 2 - p.x * scale, ty: h / 2 - p.y * scale };
}

/** The node whose centre is nearest to a layout point; null for no nodes. */
export function nearestNode<T extends Point>(nodes: readonly T[], x: number, y: number): T | null {
	let best: T | null = null;
	let bestD = Number.POSITIVE_INFINITY;
	for (const n of nodes) {
		const d = (n.x - x) * (n.x - x) + (n.y - y) * (n.y - y);
		if (d < bestD) {
			bestD = d;
			best = n;
		}
	}
	return best;
}

/** Remembers the view by the note nearest the middle of the pane; null when the pane has no size. */
export function placeOf(nodes: readonly Point[], t: Transform, w: number, h: number): Place | null {
	if (w <= 0 || h <= 0 || t.scale <= 0) return null;
	const n = nearestNode(nodes, (w / 2 - t.tx) / t.scale, (h / 2 - t.ty) / t.scale);
	if (!n) return null;
	return { scale: t.scale, anchor: n.id, x: t.tx + n.x * t.scale, y: t.ty + n.y * t.scale };
}

/** The transform that puts the remembered note back on its spot, wherever the new layout placed it. */
export function restorePlace(node: { x: number; y: number }, place: Place): Transform {
	return { scale: place.scale, tx: place.x - node.x * place.scale, ty: place.y - node.y * place.scale };
}

/** True when a node's box lies inside the pane with `margin` pixels to spare on every side. */
export function isInView(n: { x: number; y: number; w: number; h: number }, t: Transform, w: number, h: number, margin: number): boolean {
	const left = t.tx + (n.x - n.w / 2) * t.scale;
	const right = t.tx + (n.x + n.w / 2) * t.scale;
	const top = t.ty + (n.y - n.h / 2) * t.scale;
	const bottom = t.ty + (n.y + n.h / 2) * t.scale;
	return left >= margin && right <= w - margin && top >= margin && bottom <= h - margin;
}
