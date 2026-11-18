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
	/** Changes a note's tags and fires the metadata cache's "changed" event for it. */
	setTags(path: string, tags: string[]): void;
	/** Makes another note the active one and fires the workspace's "file-open" event. */
	openFile(path: string): void;
}

const TAGS: Record<string, string[]> = {
	"Courses/Physics.md": ["#course"],
	"Courses/Mechanics.md": ["#course/physics"],
	"Lab/Chemistry.md": ["#lab"],
	"Lab/Kinetics.md": ["#lab", "#exam"],
};

async function openView(overrides: Partial<Settings> = {}, active: string | null = "Courses/Mechanics.md"): Promise<Harness> {
	const settings: Settings = { ...DEFAULT_SETTINGS, ...overrides };
	const listeners: (() => void)[] = [];
	const metaListeners: ((file: { path: string }) => void)[] = [];
	const fileOpenListeners: ((file: { path: string } | null) => void)[] = [];
	let current = active;
	const tags: Record<string, string[]> = { ...TAGS };
	const open = vi.fn();
	const graph = {
		graph: sampleGraph(),
		on: (_name: string, cb: () => void) => {
			listeners.push(cb);
			return {};
		},
		fileOf: () => null,
		tagsOf: (id: string) => tags[id] ?? [],
	};
	const app = {
		metadataCache: {
			on: (_name: string, cb: (file: { path: string }) => void) => {
				metaListeners.push(cb);
				return {};
			},
		},
		workspace: {
			getActiveFile: () => (current ? { path: current } : null),
			on: (name: string, cb: (file: { path: string } | null) => void) => {
				if (name === "file-open") fileOpenListeners.push(cb);
				return {};
			},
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
		setTags: (path, next) => {
			tags[path] = next;
			for (const cb of metaListeners) cb({ path });
		},
		openFile: (path) => {
			current = path;
			for (const cb of fileOpenListeners) cb({ path });
		},
	};
}

/** Gives the view's drawing area a size, which jsdom does not lay out by itself. */
function sizeBody(h: Harness, w = 400, height = 300): HTMLElement {
	const body = h.el.querySelector<HTMLElement>(".btoc-body") as HTMLElement;
	Object.defineProperty(body, "clientWidth", { value: w, configurable: true });
	Object.defineProperty(body, "clientHeight", { value: height, configurable: true });
	return body;
}

const viewTransform = (h: Harness) => h.el.querySelector(".btoc-viewport")?.getAttribute("transform") ?? null;
const marked = (h: Harness) => Array.from(h.el.querySelectorAll(".btoc-node.is-focus")).map((el) => el.getAttribute("data-id"));
const zoomIn = (h: Harness) =>
	h.el.querySelector("svg")?.dispatchEvent(new WheelEvent("wheel", { deltaY: -300, clientX: 120, clientY: 90, bubbles: true, cancelable: true }));

function change(input: HTMLInputElement, value: string | boolean): void {
	if (typeof value === "boolean") input.checked = value;
	else input.value = value;
	input.dispatchEvent(new Event("change", { bubbles: true }));
}

const filterButton = (h: Harness) => h.el.querySelector<HTMLButtonElement>(".btoc-searchbar button[aria-expanded]") as HTMLButtonElement;
const filterPanel = (h: Harness) => h.el.querySelector<HTMLElement>(".btoc-filter") as HTMLElement;
const filterInputs = (h: Harness) => {
	const [folders, tags] = Array.from(filterPanel(h).querySelectorAll<HTMLInputElement>("input[type=text]"));
	const [attachments, unlinked] = Array.from(filterPanel(h).querySelectorAll<HTMLInputElement>("input[type=checkbox]"));
	return { folders, tags, attachments, unlinked };
};
const filterStatus = (h: Harness) => filterPanel(h).querySelector(".btoc-filter-status")?.textContent ?? "";
const buttonNamed = (root: Element, text: string) => Array.from(root.querySelectorAll("button")).find((b) => b.textContent === text);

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
		const buttons = Array.from(h.el.querySelectorAll<HTMLButtonElement>(".btoc-searchbar button[aria-label*='match']"));
		expect(buttons).toHaveLength(2);
		expect(buttons.every((b) => b.disabled)).toBe(true);
		// The filter button next to them stays usable.
		expect(filterButton(h).disabled).toBe(false);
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

	it("counts notes the filter left out as matches elsewhere", async () => {
		const h = await openView({ defaultScope: "all" });
		change(filterInputs(h).folders, "Courses");
		type(searchInput(h), "kinetics");
		expect(status(h)).toBe("Not drawn, 1 in vault");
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

describe("tree view filters", () => {
	it("opens the panel from the filter button and draws only the chosen folder", async () => {
		const h = await openView({ defaultScope: "all" });
		expect(drawnIds(h)).toHaveLength(7);
		const button = filterButton(h);
		expect(filterPanel(h).classList.contains("is-hidden")).toBe(true);
		expect(button.getAttribute("aria-expanded")).toBe("false");
		expect(button.classList.contains("is-active")).toBe(false);
		button.click();
		expect(filterPanel(h).classList.contains("is-hidden")).toBe(false);
		expect(button.getAttribute("aria-expanded")).toBe("true");
		expect(filterStatus(h)).toBe("No filter: every linked note is drawn");

		change(filterInputs(h).folders, "Lab");
		expect(drawnIds(h).sort()).toEqual(["Lab/Chemistry.md", "Lab/Kinetics.md"]);
		expect(filterStatus(h)).toBe("2 of 7 linked notes pass");
		expect(button.classList.contains("is-active")).toBe(true);
		expect(button.getAttribute("aria-label")).toContain("on");
		expect((h.view.getState().filter as { folders: string }).folders).toBe("Lab");

		// Closing the panel keeps the filter, and the button still shows that one is on.
		button.click();
		expect(filterPanel(h).classList.contains("is-hidden")).toBe(true);
		expect(button.classList.contains("is-active")).toBe(true);
		expect(drawnIds(h)).toHaveLength(2);

		buttonNamed(filterPanel(h), "Clear filters")?.click();
		expect(drawnIds(h)).toHaveLength(7);
		expect(filterInputs(h).folders.value).toBe("");
		expect(button.classList.contains("is-active")).toBe(false);
	});

	it("redraws shortly after typing stops", async () => {
		vi.useFakeTimers();
		try {
			const h = await openView({ defaultScope: "all" });
			const { folders } = filterInputs(h);
			folders.value = "Courses";
			folders.dispatchEvent(new Event("input", { bubbles: true }));
			expect(drawnIds(h)).toHaveLength(7);
			vi.advanceTimersByTime(350);
			expect(drawnIds(h)).toHaveLength(5);
			expect(folders.value).toBe("Courses");
		} finally {
			vi.useRealTimers();
		}
	});

	it("restores a view's own filter from the saved workspace", async () => {
		const h = await openView();
		await h.view.setState({ scope: "all", filter: { folders: "Courses", tags: 7, hideUnlinked: true } }, {} as never);
		expect(drawnIds(h)).toHaveLength(5);
		expect(drawnIds(h).every((id) => id?.startsWith("Courses/"))).toBe(true);
		const inputs = filterInputs(h);
		expect(inputs.folders.value).toBe("Courses");
		expect(inputs.tags.value).toBe("");
		expect(inputs.unlinked.checked).toBe(true);
		expect(inputs.attachments.checked).toBe(false);
		expect(filterButton(h).classList.contains("is-active")).toBe(true);
		expect(h.view.getState().filter).toEqual({ folders: "Courses", tags: "", hideAttachments: false, hideUnlinked: true });
	});

	it("filters by tag and notices when a note's tags change", async () => {
		vi.useFakeTimers();
		try {
			const h = await openView({ defaultScope: "all" });
			change(filterInputs(h).tags, "#course");
			expect(drawnIds(h).sort()).toEqual(["Courses/Mechanics.md", "Courses/Physics.md"]);

			h.setTags("Courses/Dynamics.md", ["#course"]);
			expect(drawnIds(h)).toHaveLength(2); // coalesced: not redrawn on the event itself
			vi.advanceTimersByTime(200);
			expect(drawnIds(h).sort()).toEqual(["Courses/Dynamics.md", "Courses/Mechanics.md", "Courses/Physics.md"]);

			h.setTags("Courses/Physics.md", []);
			vi.advanceTimersByTime(200);
			expect(drawnIds(h).sort()).toEqual(["Courses/Dynamics.md", "Courses/Mechanics.md"]);
		} finally {
			vi.useRealTimers();
		}
	});

	it("keeps the note the family tree is centred on, whatever the filter", async () => {
		const h = await openView({}, "Lab/Kinetics.md");
		change(filterInputs(h).folders, "Courses");
		expect(h.el.querySelector(".btoc-node.is-focus")?.getAttribute("data-id")).toBe("Lab/Kinetics.md");
		// Its parent is in Lab too, so the filter leaves it out.
		expect(drawnIds(h)).toEqual(["Lab/Kinetics.md"]);
	});

	it("says so when nothing passes, with a way back", async () => {
		const h = await openView({ defaultScope: "all" });
		change(filterInputs(h).tags, "#no-such-tag");
		expect(drawnIds(h)).toHaveLength(0);
		const empty = h.el.querySelector(".btoc-empty");
		expect(empty?.textContent).toContain("No notes pass the filters.");
		expect(empty?.textContent).toContain("7 linked notes are left out.");
		if (!empty) throw new Error("no message");
		buttonNamed(empty, "Clear filters")?.click();
		expect(drawnIds(h)).toHaveLength(7);
	});

	it("filters the outline as well", async () => {
		const h = await openView({ defaultScope: "all", defaultMode: "outline" });
		change(filterInputs(h).folders, "Lab");
		const rows = Array.from(h.el.querySelectorAll(".btoc-link")).map((el) => el.textContent);
		expect(rows).toEqual(["Chemistry", "Kinetics"]);
	});
});

describe("tree view keeps its place", () => {
	it("keeps the pan and zoom when the same picture is redrawn, and fits afresh for a new one", async () => {
		const h = await openView({ defaultScope: "all" });
		sizeBody(h);
		h.setGraph(sampleGraph()); // first drawing with a size: fitted
		const fitted = viewTransform(h);
		expect(fitted).not.toBeNull();

		// Untouched, a redraw fits again (a note added to a small tree must not end up off screen).
		h.setGraph(sampleGraph());
		expect(viewTransform(h)).toBe(fitted);

		zoomIn(h);
		const zoomed = viewTransform(h);
		expect(zoomed).not.toBe(fitted);
		h.setGraph(sampleGraph()); // a link edit somewhere in the vault
		expect(viewTransform(h)).toBe(zoomed);
		h.setGraph(sampleGraph());
		expect(viewTransform(h)).toBe(zoomed);

		// Wherever a search took the view, a redraw leaves it there.
		type(searchInput(h), "physics");
		const searched = viewTransform(h);
		h.setGraph(sampleGraph());
		expect(viewTransform(h)).toBe(searched);
		expect(status(h)).toBe("1 of 1");

		// Another picture (the family tree of a note) starts from its own fit.
		await h.view.setState({ scope: "focus" }, {} as never);
		expect(viewTransform(h)).not.toBe(searched);
	});

	it("marks the note being read in the whole-vault tree and follows it without redrawing", async () => {
		const h = await openView({ defaultScope: "all" });
		sizeBody(h);
		h.setGraph(sampleGraph());
		expect(marked(h)).toEqual(["Courses/Mechanics.md"]);
		expect(h.el.querySelector(".btoc-node.is-focus")?.getAttribute("aria-label")).toBe("Mechanics, current note");
		const svg = h.el.querySelector("svg");

		h.openFile("Lab/Kinetics.md");
		expect(marked(h)).toEqual(["Lab/Kinetics.md"]);
		expect(h.el.querySelector("svg")).toBe(svg); // the same drawing: nothing was laid out again
		expect(h.view.getState().focus).toBe("Lab/Kinetics.md");
		expect(h.el.querySelector('.btoc-node[data-id="Courses/Mechanics.md"]')?.getAttribute("aria-label")).toBe("Mechanics, level 2");

		// A note with no links has no box: the mark goes away, the drawing stays.
		h.openFile("Inbox/Loose.md");
		expect(marked(h)).toEqual([]);
		expect(h.el.querySelector("svg")).toBe(svg);

		// A later redraw still knows where you are.
		h.openFile("Courses/Dynamics.md");
		h.setGraph(sampleGraph());
		expect(marked(h)).toEqual(["Courses/Dynamics.md"]);
	});

	it("stays on its note when pinned", async () => {
		const h = await openView({ defaultScope: "all", followActiveNote: false });
		expect(marked(h)).toEqual(["Courses/Mechanics.md"]);
		h.openFile("Lab/Kinetics.md");
		expect(marked(h)).toEqual(["Courses/Mechanics.md"]);
	});

	it("still redraws the family tree around each note that is opened", async () => {
		const h = await openView();
		expect(marked(h)).toEqual(["Courses/Mechanics.md"]);
		const svg = h.el.querySelector("svg");
		h.openFile("Lab/Kinetics.md");
		expect(marked(h)).toEqual(["Lab/Kinetics.md"]);
		expect(h.el.querySelector("svg")).not.toBe(svg);
		expect(drawnIds(h).sort()).toEqual(["Lab/Chemistry.md", "Lab/Kinetics.md"]);
	});

	it("marks the note being read in the whole-vault outline and keeps the scroll position on a redraw", async () => {
		const h = await openView({ defaultScope: "all", defaultMode: "outline" });
		const current = () => Array.from(h.el.querySelectorAll(".btoc-row.is-focus .btoc-link")).map((el) => el.textContent);
		expect(current()).toEqual(["Mechanics"]);
		const body = sizeBody(h);
		body.scrollTop = 120;
		h.setGraph(sampleGraph());
		expect(body.scrollTop).toBe(120);
		h.openFile("Lab/Kinetics.md");
		expect(current()).toEqual(["Kinetics"]);
		expect(body.scrollTop).toBe(120);

		// Switching to the family tree is another picture: it starts at the top.
		await h.view.setState({ scope: "focus" }, {} as never);
		expect(body.scrollTop).toBe(0);
	});
});
