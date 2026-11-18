/**
 * Finding notes in a drawn tree or outline by name. Pure: the view passes in what it drew and
 * gets back which notes match and which one is next.
 */
import type { OutlineItem } from "./graph";

export interface Searchable {
	id: string;
	name: string;
}

/** Lower-cases and strips accents, so "resume" finds "Résumé". */
export function foldText(text: string): string {
	return text
		.normalize("NFD")
		.replace(/[̀-ͯ]/g, "")
		.toLowerCase();
}

/** The words of a query; a note matches when its name contains every one of them, in any order. */
export function queryTerms(query: string): string[] {
	return foldText(query).split(/\s+/).filter((t) => t.length > 0);
}

export function nameMatches(name: string, terms: readonly string[]): boolean {
	if (terms.length === 0) return false;
	const folded = foldText(name);
	return terms.every((t) => folded.includes(t));
}

/** Ids of the notes whose name matches the query, in the order given. Empty for an empty query. */
export function findMatches(nodes: readonly Searchable[], query: string): string[] {
	const terms = queryTerms(query);
	if (terms.length === 0) return [];
	const out: string[] = [];
	for (const n of nodes) if (nameMatches(n.name, terms)) out.push(n.id);
	return out;
}

/** The match after (or before) the current one, wrapping round; -1 when there are no matches. */
export function stepMatch(current: number, count: number, delta: 1 | -1): number {
	if (count <= 0) return -1;
	if (current < 0 || current >= count) return delta === 1 ? 0 : count - 1;
	return (current + delta + count) % count;
}

/**
 * Where the search stands after the tree was redrawn or the query changed: the note that was
 * selected stays selected when it still matches, otherwise the first match is.
 */
export function keepMatch(matches: readonly string[], previous: string | null): number {
	if (matches.length === 0) return -1;
	const i = previous === null ? -1 : matches.indexOf(previous);
	return i >= 0 ? i : 0;
}

/** The short text next to the search box. `elsewhere` counts matches that are not drawn. */
export function searchStatus(query: string, index: number, count: number, elsewhere = 0): string {
	if (queryTerms(query).length === 0) return "";
	if (count > 0) return `${index + 1} of ${count}`;
	if (elsewhere > 0) return `Not drawn, ${elsewhere} in vault`;
	return "No matches";
}

/** Nodes in reading order: row by row (or column by column for a left-to-right tree). */
export function readingOrder<T extends { x: number; y: number }>(nodes: readonly T[], leftToRight = false): T[] {
	return [...nodes].sort((a, b) => (leftToRight ? a.x - b.x || a.y - b.y : a.y - b.y || a.x - b.x));
}

/** Every note of an outline once, in the order its first row appears. */
export function outlineOrder(items: readonly OutlineItem[]): string[] {
	const seen = new Set<string>();
	const out: string[] = [];
	// A stack instead of recursion: outlines of big vaults are deep.
	const stack: OutlineItem[] = [];
	for (let i = items.length - 1; i >= 0; i--) stack.push(items[i]);
	while (stack.length) {
		const item = stack.pop();
		if (!item) break;
		if (!seen.has(item.id)) {
			seen.add(item.id);
			out.push(item.id);
		}
		for (let i = item.children.length - 1; i >= 0; i--) stack.push(item.children[i]);
	}
	return out;
}

/** The rows to open, top row first, to reach the first row of `id` in an outline; null when absent. */
export function outlinePath(items: readonly OutlineItem[], id: string): string[] | null {
	interface Frame {
		item: OutlineItem;
		parent: Frame | null;
	}
	const stack: Frame[] = [];
	for (let i = items.length - 1; i >= 0; i--) stack.push({ item: items[i], parent: null });
	while (stack.length) {
		const top = stack.pop();
		if (!top) break;
		if (top.item.id === id) {
			const path: string[] = [];
			for (let f: Frame | null = top; f; f = f.parent) path.push(f.item.id);
			return path.reverse();
		}
		const kids = top.item.children;
		for (let i = kids.length - 1; i >= 0; i--) stack.push({ item: kids[i], parent: top });
	}
	return null;
}
