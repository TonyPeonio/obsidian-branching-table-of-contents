/**
 * Filters for what a tree view draws: by folder, by tag, without attachments, without the notes
 * the other filters left on their own. Pure: the view passes in the graph and a way to read a
 * note's tags, and gets a smaller graph back. Nothing in the vault is changed.
 */
import { buildGraph, childrenOf, parentsOf, type Edge, type Graph, type GraphNode } from "./graph";

export interface ViewFilter {
	/** Comma- or newline-separated folder paths; only notes inside one of them are drawn. Empty means every folder. */
	folders: string;
	/** Comma- or space-separated tags; only notes with one of them (or a tag nested below it) are drawn. Empty means every note. */
	tags: string;
	/** Leave out linked files that are not notes (PDFs, images, canvases). */
	hideAttachments: boolean;
	/** Leave out notes that the other filters left without a single drawn link. */
	hideUnlinked: boolean;
}

export const NO_FILTER: ViewFilter = { folders: "", tags: "", hideAttachments: false, hideUnlinked: false };

/** Repairs a filter read back from the saved workspace; anything unusable becomes "no filter". */
export function normalizeFilter(raw: unknown): ViewFilter {
	const r = (raw && typeof raw === "object" ? raw : {}) as Partial<Record<keyof ViewFilter, unknown>>;
	return {
		folders: typeof r.folders === "string" ? r.folders : "",
		tags: typeof r.tags === "string" ? r.tags : "",
		hideAttachments: r.hideAttachments === true,
		hideUnlinked: r.hideUnlinked === true,
	};
}

/**
 * Folder prefixes to test lower-cased paths against: "Courses" and "/Courses/" both become
 * "courses/". A lone "/" stands for the top of the vault (notes in no folder).
 */
export function parseFolders(value: string): string[] {
	const out: string[] = [];
	for (const raw of value.split(/[,\n]/)) {
		const trimmed = raw.trim().toLowerCase();
		if (!trimmed) continue;
		const inner = trimmed.replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
		const folder = inner ? inner + "/" : "/";
		if (!out.includes(folder)) out.push(folder);
	}
	return out;
}

/** Tags without the "#", lower-cased: "#Course, project/2026" gives ["course", "project/2026"]. */
export function parseTags(value: string): string[] {
	const out: string[] = [];
	for (const raw of value.split(/[,\s]+/)) {
		const tag = raw.replace(/^#+/, "").replace(/\/+$/, "").toLowerCase();
		if (tag && !out.includes(tag)) out.push(tag);
	}
	return out;
}

export function inFolders(path: string, folders: readonly string[]): boolean {
	const p = path.toLowerCase();
	return folders.some((f) => (f === "/" ? !p.includes("/") : p.startsWith(f)));
}

/** True when the note has one of the wanted tags, or a tag nested below one (#course/ml for "course"). */
export function hasTag(noteTags: readonly string[], wanted: readonly string[]): boolean {
	for (const raw of noteTags) {
		const tag = raw.replace(/^#+/, "").toLowerCase();
		if (wanted.some((w) => tag === w || tag.startsWith(w + "/"))) return true;
	}
	return false;
}

/** A linked file that is not a note: its path does not end in .md. */
export function isAttachment(node: GraphNode): boolean {
	return !node.missing && !/\.md$/i.test(node.id);
}

/** True when the filter would leave something out. "Hide notes left on their own" does nothing by itself. */
export function isFilterActive(f: ViewFilter): boolean {
	return f.hideAttachments || parseFolders(f.folders).length > 0 || parseTags(f.tags).length > 0;
}

export interface FilterContext {
	/** The tags of a note, with or without "#". Only asked for existing notes that pass the other filters. */
	tagsOf: (id: string) => readonly string[];
	/** A note to keep whatever the filters say: the one the view is centred on. */
	keep?: string | null;
}

/**
 * The part of the graph the filter lets through: the notes that pass, the links among them, and
 * links to notes that do not exist yet when a note that passes makes them. Returns the same
 * graph object when the filter is not active.
 */
export function filterGraph(g: Graph, filter: ViewFilter, ctx: FilterContext): Graph {
	if (!isFilterActive(filter)) return g;
	const folders = parseFolders(filter.folders);
	const tags = parseTags(filter.tags);
	const kept = new Set<string>();
	for (const n of g.nodes.values()) {
		if (n.id === ctx.keep) kept.add(n.id);
		else if (n.missing) continue;
		else if (filter.hideAttachments && isAttachment(n)) continue;
		else if (folders.length && !inFolders(n.id, folders)) continue;
		else if (tags.length && !hasTag(ctx.tagsOf(n.id), tags)) continue;
		else kept.add(n.id);
	}
	// A missing note has no folder or tags of its own: it is drawn where a note that is drawn links to it.
	const missing: string[] = [];
	for (const n of g.nodes.values()) {
		if (!n.missing || kept.has(n.id)) continue;
		if (parentsOf(g, n.id).some((p) => kept.has(p)) || childrenOf(g, n.id).some((c) => kept.has(c))) missing.push(n.id);
	}
	for (const id of missing) kept.add(id);

	const edges: Edge[] = [];
	const linked = new Set<string>();
	for (const id of kept) {
		for (const c of childrenOf(g, id)) {
			if (!kept.has(c)) continue;
			edges.push({ parent: id, child: c });
			linked.add(id);
			linked.add(c);
		}
	}
	const nodes: GraphNode[] = [];
	for (const n of g.nodes.values()) {
		if (!kept.has(n.id)) continue;
		if (filter.hideUnlinked && !linked.has(n.id) && n.id !== ctx.keep) continue;
		nodes.push(n);
	}
	return buildGraph(nodes, edges);
}

/** One line saying what the filter did, for the filter panel and the filter button. */
export function filterSummary(shown: number, total: number): string {
	if (total === 0) return "No linked notes yet";
	if (shown === total) return `All ${total} linked notes pass`;
	return `${shown} of ${total} linked notes pass`;
}
