// @vitest-environment jsdom
import { beforeAll, describe, expect, it, vi } from "vitest";
import { buildGraph, type Graph, type GraphNode } from "../src/graph";
import type BtocPlugin from "../src/main";
import { DEFAULT_SETTINGS, type Settings } from "../src/settings";
import { TreeView } from "../src/tree-view";
import { installObsidianDom } from "./dom";

const node = (id: string, name: string): GraphNode => ({ id, name, missing: false });

/** Physics → Mechanics → (Kinematics, Dynamics); Physics → Thermodynamics; Chemistry → Kinetics. */
function sampleGraph(): Graph {
	return buildGraph(
		[
			node("Courses/Physics.md", "Physics"),
			node("Courses/Mechanics.md", "Mechanics"),
			node("Courses/Kinematics.md", "Kinematics"),
			node("Courses/Dynamics.md", "Dynamics"),
			node("Courses/Thermodynamics.md", "Thermodynamics"),
			node("Lab/Chemistry.md", "Chemistry"),
			node("Lab/Kinetics.md", "Kinetics"),
		],
		[
			{ parent: "Courses/Physics.md", child: "Courses/Mechanics.md" },
			{ parent: "Courses/Physics.md", child: "Courses/Thermodynamics.md" },
			{ parent: "Courses/Mechanics.md", child: "Courses/Kinematics.md" },
			{ parent: "Courses/Mechanics.md", child: "Courses/Dynamics.md" },
			{ parent: "Lab/Chemistry.md", child: "Lab/Kinetics.md" },
		],
	);
}

interface Harness {
	view: TreeView;
	el: HTMLElement;
	open: ReturnType<typeof vi.fn>;
	settings: Settings;
	/** Replaces the graph and fires the plugin's "changed" event. */
	setGraph(g: Graph): void;
}

async function openView(overrides: Partial<Settings> = {}, active: string | null = "Courses/Mechanics.md"): Promise<Harness> {
	const settings: Settings = { ...DEFAULT_SETTINGS, ...overrides };
	const listeners: (() => void)[] = [];
	const open = vi.fn();
	const graph = {
		graph: sampleGraph(),
		on: (_name: string, cb: () => void) => {
			listeners.push(cb);
			return {};
		},
		fileOf: () => null,
	};
	const app = {
		workspace: {
			getActiveFile: () => (active ? { path: active } : null),
			on: () => ({}),
			requestSaveLayout: () => undefined,
		},
	};
	const plugin = {
		app,
		settings,
		graph,
		guard: () => undefined,
		saveState: () => Promise.resolve(),
		saveSettings: () => Promise.resolve(),
		openNode: (id: string) => {
			open(id);
			return Promise.resolve();
		},
		hoverNode: () => undefined,
		nodeMenu: () => undefined,
		openFeedback: () => undefined,
		openReportModal: () => undefined,
	};
	const view = new TreeView({ app } as never, plugin as unknown as BtocPlugin);
	// Component.load() is what Obsidian calls before onOpen; it lets registerDomEvent work.
	(view as unknown as { load(): void }).load();
	await view.onOpen();
	const el = (view as unknown as { contentEl: HTMLElement }).contentEl;
	return {
		view,
		el,
		open,
		settings,
		setGraph: (g) => {
			graph.graph = g;
			for (const cb of listeners) cb();
		},
	};
}

function type(input: HTMLInputElement, value: string): void {
	input.value = value;
	input.dispatchEvent(new Event("input", { bubbles: true }));
}

const press = (el: Element, key: string, init: KeyboardEventInit = {}) =>
	el.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init }));

const searchInput = (h: Harness) => h.el.querySelector<HTMLInputElement>(".btoc-search-input") as HTMLInputElement;
const status = (h: Harness) => h.el.querySelector(".btoc-search-status")?.textContent ?? "";
const activeMatch = (h: Harness) => h.el.querySelector(".is-active-match")?.closest("[data-id]")?.getAttribute("data-id") ?? h.el.querySelector(".is-active-match")?.getAttribute("data-id") ?? null;
const drawnIds = (h: Harness) => Array.from(h.el.querySelectorAll(".btoc-node")).map((n) => n.getAttribute("data-id"));

beforeAll(() => installObsidianDom());

describe("tree view search box", () => {
	it("highlights matches as you type and steps through them with Enter and Shift+Enter", async () => {
		const h = await openView({ defaultScope: "all" });
		const input = searchInput(h);
		expect(input).not.toBeNull();
		expect(status(h)).toBe("");

		type(input, "kin");
		expect(status(h)).toBe("1 of 2");
		expect(h.el.querySelectorAll(".btoc-node.is-match")).toHaveLength(2);
		expect(h.el.querySelector("svg")?.classList.contains("is-searching")).toBe(true);
		const first = activeMatch(h);
		expect(["Courses/Kinematics.md", "Lab/Kinetics.md"]).toContain(first);

		press(input, "Enter");
		expect(status(h)).toBe("2 of 2");
		const second = activeMatch(h);
		expect(second).not.toBe(first);
		press(input, "Enter"); // wraps round
		expect(status(h)).toBe("1 of 2");
		expect(activeMatch(h)).toBe(first);
		press(input, "Enter", { shiftKey: true });
		expect(status(h)).toBe("2 of 2");
		expect(activeMatch(h)).toBe(second);

		// Ctrl+Enter opens the match the search is on.
		press(input, "Enter", { ctrlKey: true });
		expect(h.open).toHaveBeenCalledWith(second);

		// A longer query that the current match still fits keeps it selected.
		type(input, second === "Lab/Kinetics.md" ? "kinet" : "kinem");
		expect(status(h)).toBe("1 of 1");
		expect(activeMatch(h)).toBe(second);

		press(input, "Escape");
		expect(input.value).toBe("");
		expect(status(h)).toBe("");
		expect(h.el.querySelectorAll(".is-match, .is-active-match")).toHaveLength(0);
		expect(h.el.querySelector("svg")?.classList.contains("is-searching")).toBe(false);
	});

	it("keeps the search across a redraw, and the buttons step too", async () => {
		const h = await openView({ defaultScope: "all" });
		type(searchInput(h), "dynamics");
		expect(status(h)).toBe("1 of 2");
		const next = h.el.querySelector<HTMLButtonElement>(".btoc-searchbar button[aria-label^='Next match']");
		const prev = h.el.querySelector<HTMLButtonElement>(".btoc-searchbar button[aria-label^='Previous match']");
		if (!next || !prev) throw new Error("missing search buttons");
		expect(next.disabled).toBe(false);
		next.click();
		expect(status(h)).toBe("2 of 2");
		const before = activeMatch(h);

		h.setGraph(sampleGraph()); // what a link edit anywhere in the vault does
		expect(status(h)).toBe("2 of 2");
		expect(activeMatch(h)).toBe(before);
		expect(h.el.querySelectorAll(".btoc-node.is-match")).toHaveLength(2);

		prev.click();
		expect(status(h)).toBe("1 of 2");
	});

	it("says when nothing matches and disables the buttons", async () => {
		const h = await openView({ defaultScope: "all" });
		type(searchInput(h), "zzz");
		expect(status(h)).toBe("No matches");
		const buttons = Array.from(h.el.querySelectorAll<HTMLButtonElement>(".btoc-searchbar button"));
		expect(buttons).toHaveLength(2);
		expect(buttons.every((b) => b.disabled)).toBe(true);
	});

	it("offers a match that lies outside the family tree, and Enter moves the tree to it", async () => {
		const h = await openView(); // family tree of Mechanics: Kinetics is in another tree
		expect(drawnIds(h)).not.toContain("Lab/Kinetics.md");
		const input = searchInput(h);
		type(input, "kinetics");
		expect(status(h)).toBe("Not drawn, 1 in vault");
		const next = h.el.querySelector<HTMLButtonElement>(".btoc-searchbar button[aria-label^='Show Kinetics']");
		expect(next?.disabled).toBe(false);

		press(input, "Enter");
		expect(drawnIds(h)).toContain("Lab/Kinetics.md");
		expect(h.el.querySelector(".btoc-node.is-focus")?.getAttribute("data-id")).toBe("Lab/Kinetics.md");
		expect(status(h)).toBe("1 of 1");
		expect(activeMatch(h)).toBe("Lab/Kinetics.md");
		expect(h.view.getState().focus).toBe("Lab/Kinetics.md");
	});

	it("works in the outline, opening the branch that holds the match", async () => {
		const h = await openView({ defaultScope: "all", defaultMode: "outline" });
		const physics = h.el.querySelector<HTMLElement>('[role=treeitem][data-id="Courses/Physics.md"]');
		physics?.querySelector<HTMLElement>(".btoc-chevron")?.click();
		expect(physics?.classList.contains("is-collapsed")).toBe(true);

		type(searchInput(h), "kinem");
		expect(status(h)).toBe("1 of 1");
		expect(physics?.classList.contains("is-collapsed")).toBe(false);
		expect(h.el.querySelector(".btoc-row.is-active-match .btoc-link")?.textContent).toBe("Kinematics");
		expect(h.el.querySelector(".btoc-outline")?.classList.contains("is-searching")).toBe(true);
	});

	it("goes to the search box on / and Ctrl+F, but lets / be typed in the box", async () => {
		const h = await openView({ defaultScope: "all" });
		const input = searchInput(h);
		const nodeEl = h.el.querySelector(".btoc-node");
		if (!nodeEl) throw new Error("no node");
		press(nodeEl, "/");
		expect(document.activeElement).toBe(input);
		input.blur();
		press(nodeEl, "f", { ctrlKey: true });
		expect(document.activeElement).toBe(input);
		// Typing "/" inside the box is not intercepted.
		const evt = new KeyboardEvent("keydown", { key: "/", bubbles: true, cancelable: true });
		input.dispatchEvent(evt);
		expect(evt.defaultPrevented).toBe(false);
	});
});
