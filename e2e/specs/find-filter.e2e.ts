import { browser, expect } from "@wdio/globals";
import { obsidianPage } from "wdio-obsidian-service";

// The search box, the per-view filters and the whole-vault "you are here" mark, in a real
// Obsidian. Everything is driven and read through the page (events dispatched on the elements,
// text read from the DOM) rather than with clicks and getText(), so the specs do not depend on
// the sidebar being laid out on screen.

const PLUGIN = "branching-table-of-contents";
const VIEW = "branching-toc-tree";

async function pluginLoaded(): Promise<boolean> {
	return browser.executeObsidian(({ app }) => {
		const plugins = (app as unknown as { plugins: { plugins: Record<string, unknown> } }).plugins;
		return plugins.plugins["branching-table-of-contents"] !== undefined;
	});
}

async function openNote(path: string): Promise<void> {
	await obsidianPage.openFile(path);
	// The graph updates 150 ms after metadata events; let it settle.
	await browser.pause(500);
}

/** Merges into the tree view's saved state, the way restoring a workspace does. */
async function setViewState(state: Record<string, unknown>): Promise<void> {
	await browser.executeObsidian(
		async ({ app }, viewType, patch) => {
			const leaf = app.workspace.getLeavesOfType(viewType)[0];
			if (!leaf) throw new Error("the tree view is not open");
			await leaf.setViewState({ type: viewType, state: { ...leaf.view.getState(), ...patch } });
		},
		VIEW,
		state,
	);
}

async function viewState(): Promise<Record<string, unknown>> {
	return browser.executeObsidian(({ app }, viewType) => {
		const leaf = app.workspace.getLeavesOfType(viewType)[0];
		return (leaf?.view.getState() ?? {}) as Record<string, unknown>;
	}, VIEW);
}

async function typeSearch(text: string): Promise<void> {
	await browser.execute((value) => {
		const input = document.querySelector<HTMLInputElement>(".btoc-view .btoc-search-input");
		if (!input) throw new Error("no search box");
		input.value = value;
		input.dispatchEvent(new Event("input", { bubbles: true }));
	}, text);
}

async function pressInSearch(key: string, shiftKey = false): Promise<void> {
	await browser.execute(
		(k, shift) => {
			const input = document.querySelector<HTMLInputElement>(".btoc-view .btoc-search-input");
			if (!input) throw new Error("no search box");
			input.dispatchEvent(new KeyboardEvent("keydown", { key: k, shiftKey: shift, bubbles: true, cancelable: true }));
		},
		key,
		shiftKey,
	);
}

/** Text of the first element matching a selector, read from the DOM; "" when there is none. */
async function textOf(selector: string): Promise<string> {
	return browser.execute((sel) => document.querySelector(sel)?.textContent ?? "", selector);
}

async function count(selector: string): Promise<number> {
	return browser.execute((sel) => document.querySelectorAll(sel).length, selector);
}

async function attr(selector: string, name: string): Promise<string | null> {
	return browser.execute((sel, n) => document.querySelector(sel)?.getAttribute(n) ?? null, selector, name);
}

describe("Find, filter and follow in the tree view", function () {
	before(async function () {
		await browser.waitUntil(pluginLoaded, { timeout: 30000, timeoutMsg: "the plugin did not load" });
		await openNote("Physics tree/Mechanics.md");
		await browser.executeObsidianCommand(`${PLUGIN}:open-tree-view`);
		await browser.waitUntil(async () => (await count(".btoc-view .btoc-node")) > 0, { timeout: 10000, timeoutMsg: "the tree was not drawn" });
	});

	after(async function () {
		await typeSearch("");
		await setViewState({ scope: "focus", mode: "tree", filter: {} });
	});

	it("finds notes by name in the whole-vault tree and steps through them", async function () {
		await setViewState({ scope: "all", mode: "tree", filter: {} });
		const all = await count(".btoc-view .btoc-node");
		expect(all).toBeGreaterThan(10);

		await typeSearch("mechanics");
		const status = await textOf(".btoc-view .btoc-search-status");
		const total = Number(/^1 of (\d+)$/.exec(status)?.[1] ?? 0);
		expect(total).toBeGreaterThanOrEqual(3); // Mechanics, Lagrangian, Quantum, Statistical
		expect(await count(".btoc-view .btoc-node.is-match")).toBe(total);
		expect(await count(".btoc-view .btoc-node.is-active-match")).toBe(1);
		expect(((await attr(".btoc-view svg.btoc-svg", "class")) ?? "").includes("is-searching")).toBe(true);
		const first = await attr(".btoc-view .btoc-node.is-active-match", "data-id");

		await pressInSearch("Enter");
		expect(await textOf(".btoc-view .btoc-search-status")).toBe(`2 of ${total}`);
		expect(await attr(".btoc-view .btoc-node.is-active-match", "data-id")).not.toBe(first);
		await pressInSearch("Enter", true);
		expect(await textOf(".btoc-view .btoc-search-status")).toBe(`1 of ${total}`);
		expect(await attr(".btoc-view .btoc-node.is-active-match", "data-id")).toBe(first);

		// The outline shows the same matches.
		await setViewState({ mode: "outline" });
		expect(await count(".btoc-view .btoc-row.is-match")).toBeGreaterThanOrEqual(total);
		expect(await count(".btoc-view .btoc-row.is-active-match")).toBe(1);
		await setViewState({ mode: "tree" });

		await pressInSearch("Escape");
		expect(await textOf(".btoc-view .btoc-search-status")).toBe("");
		expect(await count(".btoc-view .is-match")).toBe(0);
	});

	it("puts the cursor in the search box with the Find a note in the tree command", async function () {
		await browser.executeObsidianCommand(`${PLUGIN}:find-in-tree`);
		await browser.waitUntil(async () => browser.execute(() => document.activeElement?.classList.contains("btoc-search-input") ?? false), {
			timeout: 5000,
			timeoutMsg: "the search box did not get the cursor",
		});
	});

	it("offers a note outside the family tree and moves the tree to it on Enter", async function () {
		await openNote("Physics tree/Mechanics.md");
		await setViewState({ scope: "focus", mode: "tree", filter: {}, focus: "Physics tree/Mechanics.md" });
		expect(await attr(".btoc-view .btoc-node.is-focus", "data-id")).toBe("Physics tree/Mechanics.md");
		await typeSearch("sourdough");
		expect(await textOf(".btoc-view .btoc-search-status")).toBe("Not drawn, 1 in vault");
		await pressInSearch("Enter");
		expect(await attr(".btoc-view .btoc-node.is-focus", "data-id")).toBe("Physics tree/Sourdough.md");
		expect(await textOf(".btoc-view .btoc-search-status")).toBe("1 of 1");
		await typeSearch("");
	});

	it("draws only what the view's filter lets through, and remembers it", async function () {
		await setViewState({ scope: "all", mode: "tree", filter: {} });
		const all = await count(".btoc-view .btoc-node");

		await setViewState({ filter: { folders: "No such folder" } });
		expect(await count(".btoc-view .btoc-node")).toBe(0);
		expect(await textOf(".btoc-view .btoc-empty p")).toBe("No notes pass the filters.");
		expect(((await attr(".btoc-view .btoc-searchbar button[aria-expanded]", "class")) ?? "").includes("is-active")).toBe(true);
		expect((await viewState()).filter).toEqual({ folders: "No such folder", tags: "", hideAttachments: false, hideUnlinked: false });

		// No note in the sample vault has this tag, so the tag filter (which reads Obsidian's
		// metadata cache) also leaves nothing.
		await setViewState({ filter: { tags: "#no-such-tag" } });
		expect(await count(".btoc-view .btoc-node")).toBe(0);

		await setViewState({ filter: { folders: "Physics tree", hideAttachments: true } });
		expect(await count(".btoc-view .btoc-node")).toBe(all);

		await setViewState({ filter: {} });
		expect(await count(".btoc-view .btoc-node")).toBe(all);
		expect(((await attr(".btoc-view .btoc-searchbar button[aria-expanded]", "class")) ?? "").includes("is-active")).toBe(false);
	});

	it("marks the note being read in the whole-vault tree without drawing it again", async function () {
		await openNote("Physics tree/Mechanics.md");
		await setViewState({ scope: "all", mode: "tree", filter: {}, pinned: false, focus: "Physics tree/Mechanics.md" });
		await browser.waitUntil(async () => ((await attr(".btoc-view .btoc-node.is-focus", "aria-label")) ?? "").startsWith("Mechanics, current note"), {
			timeout: 5000,
			timeoutMsg: "Mechanics was not marked as the current note",
		});
		// Tag the drawing: if it is still tagged afterwards, it was not replaced.
		await browser.execute(() => document.querySelector(".btoc-view svg.btoc-svg")?.setAttribute("data-e2e", "same"));

		await openNote("Physics tree/Sourdough.md");
		await browser.waitUntil(async () => ((await attr(".btoc-view .btoc-node.is-focus", "aria-label")) ?? "").startsWith("Sourdough, current note"), {
			timeout: 5000,
			timeoutMsg: "the mark did not move to Sourdough",
		});
		expect(await count(".btoc-view .btoc-node.is-focus")).toBe(1);
		expect(await attr(".btoc-view svg.btoc-svg", "data-e2e")).toBe("same");
	});
});
