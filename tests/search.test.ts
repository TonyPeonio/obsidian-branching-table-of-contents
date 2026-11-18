// @vitest-environment jsdom
import { beforeAll, describe, expect, it } from "vitest";
import { buildGraph, forest, outline, type Edge, type GraphNode } from "../src/graph";
import { layout } from "../src/layout";
import { renderOutline } from "../src/render-outline";
import { LAZY_NODES, TreeCanvas } from "../src/render-tree";
import {
	findMatches,
	foldText,
	keepMatch,
	nameMatches,
	outlineOrder,
	outlinePath,
	queryTerms,
	readingOrder,
	searchStatus,
	stepMatch,
} from "../src/search";
import { installObsidianDom } from "./dom";

const node = (id: string, name = id): GraphNode => ({ id, name, missing: false });
const noop = { open: () => undefined, hover: () => undefined, menu: () => undefined };

beforeAll(() => installObsidianDom());

describe("matching", () => {
	it("ignores case and accents, and needs every word", () => {
		expect(foldText("Résumé ÉTÉ")).toBe("resume ete");
		expect(queryTerms("  Quantum   MECH ")).toEqual(["quantum", "mech"]);
		expect(nameMatches("Quantum Mechanics", queryTerms("mech quant"))).toBe(true);
		expect(nameMatches("Quantum Mechanics", queryTerms("mech thermo"))).toBe(false);
		expect(nameMatches("Résumé 2026", queryTerms("resume"))).toBe(true);
		expect(nameMatches("Resume", queryTerms("résumé"))).toBe(true);
		expect(nameMatches("anything", [])).toBe(false);
	});

	it("returns matches in the order given, and none for an empty query", () => {
		const nodes = [
			{ id: "c.md", name: "Kinetics" },
			{ id: "a.md", name: "Kinematics" },
			{ id: "b.md", name: "Dynamics" },
		];
		expect(findMatches(nodes, "kin")).toEqual(["c.md", "a.md"]);
		expect(findMatches(nodes, "ics")).toEqual(["c.md", "a.md", "b.md"]);
		expect(findMatches(nodes, "   ")).toEqual([]);
		expect(findMatches(nodes, "zzz")).toEqual([]);
	});
});

describe("stepping through matches", () => {
	it("wraps round in both directions", () => {
		expect(stepMatch(0, 3, 1)).toBe(1);
		expect(stepMatch(2, 3, 1)).toBe(0);
		expect(stepMatch(0, 3, -1)).toBe(2);
		expect(stepMatch(-1, 3, 1)).toBe(0);
		expect(stepMatch(-1, 3, -1)).toBe(2);
		expect(stepMatch(0, 0, 1)).toBe(-1);
		expect(stepMatch(0, 1, 1)).toBe(0);
	});

	it("stays on the same note while it still matches", () => {
		expect(keepMatch(["a", "b", "c"], "b")).toBe(1);
		expect(keepMatch(["a", "c"], "b")).toBe(0);
		expect(keepMatch(["a", "c"], null)).toBe(0);
		expect(keepMatch([], "b")).toBe(-1);
	});

	it("words the status", () => {
		expect(searchStatus("", -1, 0)).toBe("");
		expect(searchStatus("  ", -1, 0)).toBe("");
		expect(searchStatus("kin", 0, 2)).toBe("1 of 2");
		expect(searchStatus("kin", 1, 2)).toBe("2 of 2");
		expect(searchStatus("zzz", -1, 0)).toBe("No matches");
		expect(searchStatus("zzz", -1, 0, 3)).toBe("Not drawn, 3 in vault");
	});
});

describe("orders", () => {
	it("reads a drawn tree row by row, or column by column when it runs left to right", () => {
		const nodes = [
			{ id: "d", x: 50, y: 100 },
			{ id: "a", x: 100, y: 0 },
			{ id: "c", x: 10, y: 100 },
			{ id: "b", x: 200, y: 0 },
		];
		expect(readingOrder(nodes).map((n) => n.id)).toEqual(["a", "b", "c", "d"]);
		expect(readingOrder(nodes, true).map((n) => n.id)).toEqual(["c", "d", "a", "b"]);
		expect(nodes[0].id).toBe("d"); // not sorted in place
	});

	const g = buildGraph(
		["R", "A", "B", "C", "D"].map((id) => node(id)),
		[
			{ parent: "R", child: "A" },
			{ parent: "R", child: "B" },
			{ parent: "A", child: "C" },
			{ parent: "B", child: "C" },
			{ parent: "C", child: "D" },
		],
	);
	const items = outline(g, forest(g));

	it("lists every note of an outline once, at its first row", () => {
		expect(outlineOrder(items)).toEqual(["R", "A", "C", "D", "B"]);
	});

	it("finds the rows to open to reach a note", () => {
		expect(outlinePath(items, "R")).toEqual(["R"]);
		expect(outlinePath(items, "D")).toEqual(["R", "A", "C", "D"]);
		expect(outlinePath(items, "B")).toEqual(["R", "B"]);
		expect(outlinePath(items, "nope")).toBeNull();
	});

	it("walks a very deep outline without overflowing the stack", () => {
		const depth = 20000;
		let item = { id: `n${depth}`, alsoUnder: [], cycle: false, cross: false, children: [] as never[] };
		for (let i = depth - 1; i >= 0; i--) item = { id: `n${i}`, alsoUnder: [], cycle: false, cross: false, children: [item] as never[] };
		expect(outlineOrder([item])).toHaveLength(depth + 1);
		expect(outlinePath([item], `n${depth}`)).toHaveLength(depth + 1);
	});
});

describe("search in the drawn tree", () => {
	const g = buildGraph(
		[node("p.md", "Physics"), node("m.md", "Mechanics"), node("k.md", "Kinematics"), node("d.md", "Dynamics"), node("t.md", "Thermodynamics")],
		[
			{ parent: "p.md", child: "m.md" },
			{ parent: "p.md", child: "t.md" },
			{ parent: "m.md", child: "k.md" },
			{ parent: "m.md", child: "d.md" },
		],
	);

	it("marks matches, dims the rest, and moves the Tab stop to the revealed match", () => {
		const container = document.body.createDiv();
		const lay = layout(g, forest(g));
		const canvas = new TreeCanvas(container, lay, noop, null);
		canvas.load();
		const svg = container.querySelector("svg");
		const cls = (id: string) => container.querySelector(`.btoc-node[data-id="${id}"]`)?.getAttribute("class") ?? "";

		const matches = findMatches(readingOrder(lay.nodes), "dynamics");
		expect(matches).toEqual(["t.md", "d.md"]);
		canvas.setHighlight(new Set(matches), matches[0]);
		expect(svg?.classList.contains("is-searching")).toBe(true);
		expect(container.querySelectorAll(".btoc-node.is-match")).toHaveLength(2);
		expect(cls("t.md")).toContain("is-active-match");
		expect(cls("d.md")).not.toContain("is-active-match");
		expect(cls("p.md")).not.toContain("is-match");

		expect(canvas.reveal("t.md")).toBe(true);
		expect(container.querySelector(".btoc-node[tabindex='0']")?.getAttribute("data-id")).toBe("t.md");
		// Revealing does not steal keyboard focus from the search box.
		expect(document.activeElement?.getAttribute("data-id")).not.toBe("t.md");
		expect(canvas.reveal("nope.md")).toBe(false);

		canvas.setHighlight(new Set(matches), matches[1]);
		expect(cls("t.md")).not.toContain("is-active-match");
		expect(cls("d.md")).toContain("is-active-match");

		canvas.setHighlight(null);
		expect(svg?.classList.contains("is-searching")).toBe(false);
		expect(container.querySelectorAll(".btoc-node.is-match, .btoc-node.is-active-match")).toHaveLength(0);
		canvas.unload();
	});

	it("pans to a match that is off screen and zooms in when the tree is too small to read", () => {
		const n = LAZY_NODES + 200;
		const ids = Array.from({ length: n }, (_, i) => `n${String(i).padStart(4, "0")}`);
		const edges: Edge[] = ids.slice(1).map((id, i) => ({ parent: ids[Math.floor(i / 3)], child: id }));
		const big = buildGraph(ids.map((id) => node(id)), edges);
		const lay = layout(big, forest(big));
		const container = document.body.createDiv();
		Object.defineProperty(container, "clientWidth", { value: 400 });
		Object.defineProperty(container, "clientHeight", { value: 300 });
		const canvas = new TreeCanvas(container, lay, noop, null);
		canvas.load();
		const far = lay.nodes.reduce((a, b) => (b.x > a.x ? b : a));
		expect(container.querySelector(`.btoc-node[data-id="${far.id}"]`)).toBeNull();

		// A highlight set before the node exists is applied when it is drawn.
		canvas.setHighlight(new Set([far.id]), far.id);
		expect(canvas.reveal(far.id)).toBe(true);
		const el = container.querySelector(`.btoc-node[data-id="${far.id}"]`);
		expect(el?.getAttribute("class")).toContain("is-active-match");

		// The node now sits in the middle of the 400×300 view at a readable zoom.
		const m = /translate\((-?[\d.]+), (-?[\d.]+)\) scale\(([\d.]+)\)/.exec(container.querySelector(".btoc-viewport")?.getAttribute("transform") ?? "");
		if (!m) throw new Error("no transform");
		const [tx, ty, scale] = [Number(m[1]), Number(m[2]), Number(m[3])];
		expect(scale).toBeGreaterThanOrEqual(0.6);
		expect(tx + far.x * scale).toBeCloseTo(200, 0);
		expect(ty + far.y * scale).toBeCloseTo(150, 0);
		canvas.unload();
	});
});

describe("search in the outline", () => {
	const g = buildGraph(
		[node("p.md", "Physics"), node("m.md", "Mechanics"), node("k.md", "Kinematics"), node("d.md", "Dynamics"), node("t.md", "Thermodynamics")],
		[
			{ parent: "p.md", child: "m.md" },
			{ parent: "p.md", child: "t.md" },
			{ parent: "m.md", child: "k.md" },
			{ parent: "m.md", child: "d.md" },
		],
	);

	it("marks matching rows and opens collapsed branches down to the match", () => {
		const container = document.body.createDiv();
		const items = outline(g, forest(g));
		// Everything below the top row starts collapsed and is not built yet.
		const handle = renderOutline(container, g, items, noop, { focus: null, collapsed: new Set(), expanded: new Set(), collapseBelowLevel: 1 });
		expect(container.querySelectorAll("[role=treeitem]")).toHaveLength(1);

		handle.setHighlight(new Set(["k.md"]));
		expect(container.querySelector(".btoc-outline")?.classList.contains("is-searching")).toBe(true);
		const path = outlinePath(items, "k.md");
		expect(path).toEqual(["p.md", "m.md", "k.md"]);
		expect(handle.reveal(path ?? [])).toBe(true);

		const row = container.querySelector(".btoc-row.is-active-match");
		expect(row?.querySelector(".btoc-link")?.textContent).toBe("Kinematics");
		expect(row?.classList.contains("is-match")).toBe(true);
		const item = row?.parentElement;
		expect(item?.getAttribute("tabindex")).toBe("0");
		expect(container.querySelectorAll("[role=treeitem][tabindex='0']")).toHaveLength(1);
		expect(container.querySelector('[data-id="p.md"]')?.getAttribute("aria-expanded")).toBe("true");
		expect(container.querySelector('[data-id="m.md"]')?.getAttribute("aria-expanded")).toBe("true");
		// Rows built by opening the branch were marked as they were made; the others are not matches.
		expect(container.querySelectorAll(".btoc-row.is-match")).toHaveLength(1);

		expect(handle.reveal(["p.md", "nope.md"])).toBe(false);
		handle.setHighlight(null);
		expect(container.querySelectorAll(".btoc-row.is-match, .btoc-row.is-active-match")).toHaveLength(0);
		expect(container.querySelector(".btoc-outline")?.classList.contains("is-searching")).toBe(false);
	});
});
