// @vitest-environment jsdom
import { beforeAll, describe, expect, it } from "vitest";
import { buildGraph, forest, neighborhood, type Edge, type GraphNode } from "../src/graph";
import { layout } from "../src/layout";
import { LAZY_NODES, TreeCanvas } from "../src/render-tree";
import { centreOn, fitTransform, isInView, nearestNode, placeOf, restorePlace, type Transform } from "../src/viewport";
import { installObsidianDom } from "./dom";

const node = (id: string): GraphNode => ({ id, name: id, missing: false });
const noop = { open: () => undefined, hover: () => undefined, menu: () => undefined };

beforeAll(() => installObsidianDom());

describe("pan and zoom arithmetic", () => {
	it("fits a layout into the pane, centred, and says when the minimum zoom got in the way", () => {
		expect(fitTransform(800, 400, 400, 400, 0.15, 1.25)).toEqual({ scale: 0.5, tx: 0, ty: 100, clamped: false });
		// Small trees are not blown up beyond the maximum.
		expect(fitTransform(100, 100, 1000, 1000, 0.15, 1.25)).toMatchObject({ scale: 1.25, clamped: false });
		const huge = fitTransform(100000, 400, 400, 400, 0.15, 1.25);
		expect(huge.scale).toBe(0.15);
		expect(huge.clamped).toBe(true);
	});

	it("centres a point", () => {
		const t = centreOn({ x: 1000, y: 200 }, 0.6, 400, 300);
		expect(t.tx + 1000 * t.scale).toBeCloseTo(200);
		expect(t.ty + 200 * t.scale).toBeCloseTo(150);
	});

	it("finds the nearest node", () => {
		const nodes = [
			{ id: "a", x: 0, y: 0 },
			{ id: "b", x: 100, y: 0 },
			{ id: "c", x: 100, y: 100 },
		];
		expect(nearestNode(nodes, 90, 80)?.id).toBe("c");
		expect(nearestNode(nodes, 10, -5)?.id).toBe("a");
		expect(nearestNode([], 0, 0)).toBeNull();
	});

	it("remembers a view by the note in the middle and restores it after the layout moved", () => {
		const before = [
			{ id: "a", x: 100, y: 50 },
			{ id: "b", x: 900, y: 50 },
		];
		const t: Transform = { scale: 0.8, tx: -500, ty: 20 };
		const place = placeOf(before, t, 400, 300);
		// The middle of the pane is layout x = (200 + 500) / 0.8 = 875: nearest is b.
		expect(place).toEqual({ scale: 0.8, anchor: "b", x: -500 + 900 * 0.8, y: 20 + 50 * 0.8 });
		if (!place) throw new Error("no place");

		// A link edit inserted notes to the left: b is now at x = 1300.
		const moved = { x: 1300, y: 50 };
		const restored = restorePlace(moved, place);
		expect(restored.scale).toBe(0.8);
		expect(restored.tx + moved.x * restored.scale).toBeCloseTo(place.x);
		expect(restored.ty + moved.y * restored.scale).toBeCloseTo(place.y);

		expect(placeOf(before, t, 0, 300)).toBeNull();
		expect(placeOf([], t, 400, 300)).toBeNull();
	});

	it("tells whether a node is in view", () => {
		const n = { x: 100, y: 100, w: 80, h: 32 };
		expect(isInView(n, { scale: 1, tx: 0, ty: 0 }, 400, 300, 16)).toBe(true);
		expect(isInView(n, { scale: 1, tx: -60, ty: 0 }, 400, 300, 16)).toBe(false);
		expect(isInView(n, { scale: 1, tx: 300, ty: 0 }, 400, 300, 16)).toBe(false);
	});
});

function sized(w = 400, h = 300): HTMLElement {
	const container = document.body.createDiv();
	Object.defineProperty(container, "clientWidth", { value: w });
	Object.defineProperty(container, "clientHeight", { value: h });
	return container;
}

function transformOf(container: HTMLElement): { tx: number; ty: number; scale: number } {
	const m = /translate\((-?[\d.]+), (-?[\d.]+)\) scale\(([\d.]+)\)/.exec(container.querySelector(".btoc-viewport")?.getAttribute("transform") ?? "");
	if (!m) throw new Error("no transform");
	return { tx: Number(m[1]), ty: Number(m[2]), scale: Number(m[3]) };
}

function bigForest(n: number) {
	const ids = Array.from({ length: n }, (_, i) => `n${String(i).padStart(4, "0")}`);
	const edges: Edge[] = ids.slice(1).map((id, i) => ({ parent: ids[Math.floor(i / 3)], child: id }));
	const g = buildGraph(ids.map(node), edges);
	return { g, ids, lay: layout(g, forest(g)) };
}

describe("where a tree opens", () => {
	const small = buildGraph(["P", "a", "b"].map(node), [
		{ parent: "P", child: "a" },
		{ parent: "P", child: "b" },
	]);

	it("fits a small tree, and has nothing to restore until it is moved", () => {
		const container = sized();
		const lay = layout(small, neighborhood(small, "P", 1, 1));
		const canvas = new TreeCanvas(container, lay, noop, "P");
		canvas.load();
		const t = transformOf(container);
		expect(t.scale).toBeCloseTo(Math.min(400 / lay.width, 300 / lay.height, 1.25), 2);
		expect(canvas.place()).toBeNull();

		container.querySelector("svg")?.dispatchEvent(new WheelEvent("wheel", { deltaY: -300, clientX: 50, clientY: 50, bubbles: true, cancelable: true }));
		const place = canvas.place();
		expect(place).not.toBeNull();
		expect(place?.scale).toBeGreaterThan(t.scale);

		// Fit to view goes back to the opening position, and a redraw would fit again.
		canvas.fit();
		expect(canvas.place()).toBeNull();
		canvas.unload();
	});

	it("opens a redrawn tree where the old one was, even though the layout shifted", () => {
		const first = sized();
		const before = layout(small, neighborhood(small, "P", 1, 1));
		const old = new TreeCanvas(first, before, noop, "P");
		old.load();
		first.querySelector("svg")?.dispatchEvent(new WheelEvent("wheel", { deltaY: -300, clientX: 300, clientY: 200, bubbles: true, cancelable: true }));
		const place = old.place();
		if (!place) throw new Error("no place");
		old.unload();

		// The same note gains two children: every box moves sideways in the new layout.
		const grown = buildGraph(["P", "a", "b", "c", "d"].map(node), [
			{ parent: "P", child: "a" },
			{ parent: "P", child: "b" },
			{ parent: "P", child: "c" },
			{ parent: "P", child: "d" },
		]);
		const after = layout(grown, neighborhood(grown, "P", 1, 1));
		const second = sized();
		const canvas = new TreeCanvas(second, after, noop, "P", { restore: place });
		canvas.load();
		const t = transformOf(second);
		expect(t.scale).toBeCloseTo(place.scale, 2);
		const anchor = after.nodes.find((n) => n.id === place.anchor);
		if (!anchor) throw new Error("anchor gone");
		expect(t.tx + anchor.x * t.scale).toBeCloseTo(place.x, 0);
		expect(t.ty + anchor.y * t.scale).toBeCloseTo(place.y, 0);
		// Still "moved": the next redraw keeps the place too.
		expect(canvas.place()).not.toBeNull();
		canvas.unload();

		// When the remembered note is gone, the tree is simply fitted.
		const third = sized();
		const fitted = new TreeCanvas(third, after, noop, "P", { restore: { ...place, anchor: "gone" } });
		fitted.load();
		expect(transformOf(third).scale).toBeCloseTo(Math.min(400 / after.width, 300 / after.height, 1.25), 2);
		fitted.unload();
	});

	it("opens a tree too big to fit on the current note at a readable size", () => {
		const { lay, ids } = bigForest(LAZY_NODES + 200);
		const here = ids[ids.length - 1];
		const container = sized();
		const canvas = new TreeCanvas(container, lay, noop, null, { here });
		canvas.load();
		const t = transformOf(container);
		const n = lay.nodes.find((x) => x.id === here);
		if (!n) throw new Error("no node");
		expect(t.scale).toBeCloseTo(0.6, 2);
		expect(t.tx + n.x * t.scale).toBeCloseTo(200, 0);
		expect(t.ty + n.y * t.scale).toBeCloseTo(150, 0);
		const el = container.querySelector(`.btoc-node[data-id="${here}"]`);
		expect(el?.getAttribute("class")).toContain("is-focus");
		expect(el?.getAttribute("aria-current")).toBe("page");
		expect(el?.getAttribute("aria-label")).toBe(`${here}, current note`);
		expect(el?.getAttribute("tabindex")).toBe("0");
		// The opening position is not a "moved" one.
		expect(canvas.place()).toBeNull();
		canvas.unload();

		// With no current note it opens on the first note instead of the unreadable middle.
		const other = sized();
		const plain = new TreeCanvas(other, lay, noop, null);
		plain.load();
		const first = lay.nodes[0];
		const u = transformOf(other);
		expect(u.scale).toBeCloseTo(0.6, 2);
		expect(u.tx + first.x * u.scale).toBeCloseTo(200, 0);
		plain.unload();
	});

	it("moves the you-are-here mark without redrawing, panning only when the note is off screen", () => {
		const { lay, ids } = bigForest(LAZY_NODES + 200);
		// The last two notes are leaves next to each other under the same parent.
		const first = ids[ids.length - 1];
		const sibling = ids[ids.length - 2];
		const container = sized();
		const canvas = new TreeCanvas(container, lay, noop, null, { here: first });
		canvas.load();
		const svg = container.querySelector("svg");
		const mark = () => Array.from(container.querySelectorAll(".btoc-node.is-focus")).map((el) => el.getAttribute("data-id"));
		expect(mark()).toEqual([first]);

		// The sibling is on screen already: the mark moves, the picture does not.
		const before = transformOf(container);
		canvas.setHere(sibling);
		expect(mark()).toEqual([sibling]);
		expect(transformOf(container)).toEqual(before);
		const old = container.querySelector(`.btoc-node[data-id="${first}"]`);
		expect(old?.getAttribute("aria-current")).toBeNull();
		expect(old?.getAttribute("class")).toContain("is-descendant");
		const level = (lay.nodes.find((n) => n.id === first)?.layer ?? 0) + 1;
		expect(old?.getAttribute("aria-label")).toBe(`${first}, level ${level}`);
		expect(container.querySelector(`.btoc-node[data-id="${sibling}"]`)?.getAttribute("aria-label")).toBe(`${sibling}, current note`);

		// A far note was not even drawn yet: it is created, marked and centred at the same zoom.
		const far = lay.nodes.reduce((a, b) => (b.x < a.x ? b : a));
		expect(container.querySelector(`.btoc-node[data-id="${far.id}"]`)).toBeNull();
		canvas.setHere(far.id);
		expect(mark()).toEqual([far.id]);
		const t = transformOf(container);
		expect(t.scale).toBe(before.scale);
		expect(t.tx + far.x * t.scale).toBeCloseTo(200, 0);
		expect(container.querySelector("svg")).toBe(svg);

		// A note that is not in the tree just removes the mark.
		canvas.setHere("not-in-the-tree.md");
		expect(mark()).toEqual([]);
		expect(transformOf(container)).toEqual(t);
		canvas.unload();
	});

	it("ignores setHere in a family tree, which has its own centre", () => {
		const container = sized();
		const canvas = new TreeCanvas(container, layout(small, neighborhood(small, "P", 1, 1)), noop, "P", { here: "a" });
		canvas.load();
		canvas.setHere("b");
		expect(Array.from(container.querySelectorAll(".btoc-node.is-focus")).map((el) => el.getAttribute("data-id"))).toEqual(["P"]);
		canvas.unload();
	});
});
