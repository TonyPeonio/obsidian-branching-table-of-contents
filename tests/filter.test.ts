import { describe, expect, it } from "vitest";
import {
	NO_FILTER,
	filterGraph,
	filterSummary,
	hasTag,
	inFolders,
	isAttachment,
	isFilterActive,
	normalizeFilter,
	parseFolders,
	parseTags,
	type ViewFilter,
} from "../src/filter";
import { buildGraph, type Graph, type GraphNode } from "../src/graph";

const note = (id: string, missing = false): GraphNode => ({ id, name: id.replace(/^.*\//, "").replace(/\.md$/, ""), missing });
const filter = (f: Partial<ViewFilter>): ViewFilter => ({ ...NO_FILTER, ...f });

/**
 * Courses/Physics → Courses/Mechanics → Lab/Pendulum → Courses/Report
 *                 → Courses/slides.pdf
 *                 → missing:optics
 * Lab/Pendulum → missing:data
 * Journal → Lab/Pendulum
 */
function vault(): Graph {
	return buildGraph(
		[
			note("Courses/Physics.md"),
			note("Courses/Mechanics.md"),
			note("Lab/Pendulum.md"),
			note("Courses/Report.md"),
			note("Courses/slides.pdf"),
			note("Journal.md"),
			note("missing:optics", true),
			note("missing:data", true),
		],
		[
			{ parent: "Courses/Physics.md", child: "Courses/Mechanics.md" },
			{ parent: "Courses/Mechanics.md", child: "Lab/Pendulum.md" },
			{ parent: "Lab/Pendulum.md", child: "Courses/Report.md" },
			{ parent: "Courses/Physics.md", child: "Courses/slides.pdf" },
			{ parent: "Courses/Physics.md", child: "missing:optics" },
			{ parent: "Lab/Pendulum.md", child: "missing:data" },
			{ parent: "Journal.md", child: "Lab/Pendulum.md" },
		],
	);
}

const tags: Record<string, string[]> = {
	"Courses/Physics.md": ["#course"],
	"Courses/Mechanics.md": ["#Course/Physics", "#exam"],
	"Lab/Pendulum.md": ["#lab"],
	"Courses/Report.md": ["#coursework"],
	"Journal.md": [],
};
const tagsOf = (id: string) => tags[id] ?? [];
const ids = (g: Graph) => [...g.nodes.keys()].sort();
const edges = (g: Graph) =>
	[...g.children.entries()]
		.flatMap(([p, cs]) => cs.map((c) => `${p} > ${c}`))
		.sort();

describe("parsing", () => {
	it("turns folder lists into lower-case prefixes", () => {
		expect(parseFolders("Courses, /Lab/Week 1/ \n courses")).toEqual(["courses/", "lab/week 1/"]);
		expect(parseFolders("Projects\\2026")).toEqual(["projects/2026/"]);
		expect(parseFolders(" , ")).toEqual([]);
		expect(parseFolders("/")).toEqual(["/"]);
	});

	it("matches paths by whole folder names, and / as the top of the vault", () => {
		expect(inFolders("Courses/Physics.md", ["courses/"])).toBe(true);
		expect(inFolders("Courses/Deep/Note.md", ["courses/"])).toBe(true);
		expect(inFolders("Coursework/Note.md", ["courses/"])).toBe(false);
		expect(inFolders("Journal.md", ["courses/"])).toBe(false);
		expect(inFolders("Journal.md", ["/"])).toBe(true);
		expect(inFolders("Courses/Physics.md", ["/"])).toBe(false);
		expect(inFolders("Lab/x.md", ["courses/", "lab/"])).toBe(true);
	});

	it("reads tags with or without #, separated by commas or spaces", () => {
		expect(parseTags("#Course, project/2026  #course")).toEqual(["course", "project/2026"]);
		expect(parseTags("course/")).toEqual(["course"]);
		expect(parseTags(" , # ")).toEqual([]);
	});

	it("matches nested tags below a wanted tag, but not look-alikes", () => {
		expect(hasTag(["#course"], ["course"])).toBe(true);
		expect(hasTag(["#Course/Physics"], ["course"])).toBe(true);
		expect(hasTag(["#coursework"], ["course"])).toBe(false);
		expect(hasTag(["#course"], ["course/physics"])).toBe(false);
		expect(hasTag(["lab"], ["exam", "lab"])).toBe(true);
		expect(hasTag([], ["course"])).toBe(false);
	});

	it("knows attachments from notes and missing notes", () => {
		expect(isAttachment(note("Courses/slides.pdf"))).toBe(true);
		expect(isAttachment(note("Board.canvas"))).toBe(true);
		expect(isAttachment(note("Courses/Physics.MD"))).toBe(false);
		expect(isAttachment(note("missing:slides.pdf", true))).toBe(false);
	});

	it("repairs a saved filter", () => {
		expect(normalizeFilter(undefined)).toEqual(NO_FILTER);
		expect(normalizeFilter("nonsense")).toEqual(NO_FILTER);
		expect(normalizeFilter({ folders: 3, tags: "#a", hideAttachments: "yes", hideUnlinked: true })).toEqual({
			folders: "",
			tags: "#a",
			hideAttachments: false,
			hideUnlinked: true,
		});
	});

	it("is only active when it would leave something out", () => {
		expect(isFilterActive(NO_FILTER)).toBe(false);
		expect(isFilterActive(filter({ folders: " , " }))).toBe(false);
		expect(isFilterActive(filter({ hideUnlinked: true }))).toBe(false);
		expect(isFilterActive(filter({ folders: "Courses" }))).toBe(true);
		expect(isFilterActive(filter({ tags: "#x" }))).toBe(true);
		expect(isFilterActive(filter({ hideAttachments: true }))).toBe(true);
	});

	it("words the summary", () => {
		expect(filterSummary(3, 8)).toBe("3 of 8 linked notes pass");
		expect(filterSummary(8, 8)).toBe("All 8 linked notes pass");
		expect(filterSummary(0, 0)).toBe("No linked notes yet");
	});
});

describe("filterGraph", () => {
	it("returns the same graph when no filter is on", () => {
		const g = vault();
		expect(filterGraph(g, NO_FILTER, { tagsOf })).toBe(g);
		expect(filterGraph(g, filter({ hideUnlinked: true }), { tagsOf })).toBe(g);
	});

	it("keeps the notes in a folder, the links among them, and their missing links", () => {
		const g = vault();
		const f = filterGraph(g, filter({ folders: "Courses" }), { tagsOf });
		expect(ids(f)).toEqual(["Courses/Mechanics.md", "Courses/Physics.md", "Courses/Report.md", "Courses/slides.pdf", "missing:optics"]);
		expect(edges(f)).toEqual([
			"Courses/Physics.md > Courses/Mechanics.md",
			"Courses/Physics.md > Courses/slides.pdf",
			"Courses/Physics.md > missing:optics",
		]);
		// The original graph is untouched.
		expect(g.nodes.size).toBe(8);
		expect(g.children.get("Courses/Mechanics.md")).toEqual(["Lab/Pendulum.md"]);
	});

	it("drops notes the filter left on their own when asked to", () => {
		const g = vault();
		const loose = filterGraph(g, filter({ folders: "Courses" }), { tagsOf });
		expect(loose.nodes.has("Courses/Report.md")).toBe(true); // its only parent is in Lab
		const tidy = filterGraph(g, filter({ folders: "Courses", hideUnlinked: true }), { tagsOf });
		expect(tidy.nodes.has("Courses/Report.md")).toBe(false);
		expect(tidy.nodes.has("Courses/Mechanics.md")).toBe(true);
	});

	it("filters by tag, nested tags included, and only asks for the tags of notes", () => {
		const g = vault();
		const asked: string[] = [];
		const f = filterGraph(g, filter({ tags: "#course" }), {
			tagsOf: (id) => {
				asked.push(id);
				return tagsOf(id);
			},
		});
		// Report has #coursework, which is not #course; the PDF has no tags.
		expect(ids(f)).toEqual(["Courses/Mechanics.md", "Courses/Physics.md", "missing:optics"]);
		expect(asked.some((id) => id.startsWith("missing:"))).toBe(false);
	});

	it("combines folder and tag filters, and several of each mean any of them", () => {
		const g = vault();
		expect(ids(filterGraph(g, filter({ folders: "Courses", tags: "exam" }), { tagsOf }))).toEqual(["Courses/Mechanics.md"]);
		const either = filterGraph(g, filter({ tags: "exam, lab" }), { tagsOf });
		expect(ids(either)).toEqual(["Courses/Mechanics.md", "Lab/Pendulum.md", "missing:data"]);
		expect(edges(either)).toContain("Courses/Mechanics.md > Lab/Pendulum.md");
		expect(ids(filterGraph(g, filter({ folders: "/" }), { tagsOf }))).toEqual(["Journal.md"]);
	});

	it("hides attachments without touching notes", () => {
		const g = vault();
		const f = filterGraph(g, filter({ hideAttachments: true }), { tagsOf });
		expect(f.nodes.has("Courses/slides.pdf")).toBe(false);
		expect(f.nodes.size).toBe(7);
		expect(f.children.get("Courses/Physics.md")).toEqual(["Courses/Mechanics.md", "missing:optics"]);
	});

	it("always keeps the note the view is centred on", () => {
		const g = vault();
		const f = filterGraph(g, filter({ folders: "Courses", hideUnlinked: true }), { tagsOf, keep: "Lab/Pendulum.md" });
		expect(f.nodes.has("Lab/Pendulum.md")).toBe(true);
		// With it back, the links through it are drawn again, and so is its missing link.
		expect(edges(f)).toContain("Courses/Mechanics.md > Lab/Pendulum.md");
		expect(edges(f)).toContain("Lab/Pendulum.md > Courses/Report.md");
		expect(f.nodes.has("missing:data")).toBe(true);
		expect(f.nodes.has("Journal.md")).toBe(false);

		const alone = filterGraph(g, filter({ tags: "nothing-has-this", hideUnlinked: true }), { tagsOf, keep: "Journal.md" });
		expect(ids(alone)).toEqual(["Journal.md"]);
	});

	it("keeps the order of siblings", () => {
		const g = buildGraph(
			[
				{ id: "A/root.md", name: "root", missing: false },
				{ id: "A/z.md", name: "z", missing: false, order: 1 },
				{ id: "A/a.md", name: "a", missing: false, order: 2 },
				{ id: "B/m.md", name: "m", missing: false },
			],
			[
				{ parent: "A/root.md", child: "A/a.md" },
				{ parent: "A/root.md", child: "B/m.md" },
				{ parent: "A/root.md", child: "A/z.md" },
			],
		);
		expect(filterGraph(g, filter({ folders: "A" }), { tagsOf }).children.get("A/root.md")).toEqual(["A/z.md", "A/a.md"]);
	});
});
