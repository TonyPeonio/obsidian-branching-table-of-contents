import { ItemView, setIcon, type HoverPopover, type ViewStateResult, type WorkspaceLeaf } from "obsidian";
import type { NodeActions } from "./actions";
import { NO_FILTER, filterGraph, filterSummary, isFilterActive, normalizeFilter, parseTags, type ViewFilter } from "./filter";
import { compareNodes, forest, nameOf, neighborhood, outline, type Graph, type OutlineItem, type Subgraph } from "./graph";
import { layout } from "./layout";
import { log } from "./log";
import type BtocPlugin from "./main";
import { LARGE_OUTLINE, countItems, renderOutline, type OutlineHandle } from "./render-outline";
import { shouldAskForFeedback } from "./report";
import { TreeCanvas } from "./render-tree";
import type { Place } from "./viewport";
import { findMatches, keepMatch, nameMatches, outlineOrder, outlinePath, queryTerms, readingOrder, searchStatus, stepMatch, type Searchable } from "./search";
import { clampLevels, firstProperty, type ViewMode, type ViewScope } from "./settings";

export const VIEW_TYPE = "branching-toc-tree";

interface TreeViewState {
	mode: ViewMode;
	scope: ViewScope;
	up: number;
	down: number;
	/** When pinned the view stays on its note instead of following the active one. */
	pinned: boolean;
	focus: string | null;
	/** Which notes this view draws; saved with the workspace, so each view remembers its own. */
	filter: ViewFilter;
}

/** The sidebar view: a toolbar over either the drawn tree or the outline. */
export class TreeView extends ItemView {
	hoverPopover: HoverPopover | null = null;
	private state: TreeViewState;
	private toolbarEl: HTMLElement | null = null;
	private bodyEl: HTMLElement | null = null;
	private canvas: TreeCanvas | null = null;
	private collapsed = new Set<string>();
	private expanded = new Set<string>();
	private buttons = new Map<string, HTMLElement>();
	private upInput: HTMLInputElement | null = null;
	private downInput: HTMLInputElement | null = null;
	private outlineHandle: OutlineHandle | null = null;
	private outlineItems: OutlineItem[] = [];
	/** The notes the body shows right now, in reading order: what the search box looks through. */
	private drawn: Searchable[] = [];
	private searchInput: HTMLInputElement | null = null;
	private searchStatusEl: HTMLElement | null = null;
	private query = "";
	private matches: string[] = [];
	private matchIndex = -1;
	/** Matches in the vault that this tree does not show; only looked for when the tree has none. */
	private elsewhere: string[] = [];
	private filterEl: HTMLElement | null = null;
	private filterStatusEl: HTMLElement | null = null;
	private folderInput: HTMLInputElement | null = null;
	private tagInput: HTMLInputElement | null = null;
	private attachmentsCheck: HTMLInputElement | null = null;
	private unlinkedCheck: HTMLInputElement | null = null;
	private filterOpen = false;
	private filterTimer: number | null = null;
	/** The filtered graph, kept until the vault's graph or the filter changes. */
	private filtered: { source: Graph; key: string; graph: Graph } | null = null;
	/** The tags each note had when the tag filter last looked, to notice when a note's tags change. */
	private tagsSeen = new Map<string, string>();
	/** What the last drawing showed (see {@link pictureKey}); a redraw of the same picture keeps its place. */
	private lastPicture = "";
	private readTags = (id: string): string[] => {
		const tags = this.plugin.graph.tagsOf(id);
		this.tagsSeen.set(id, tags.join("\u0000"));
		return tags;
	};

	private actions: NodeActions = {
		open: (id, evt) => void this.plugin.openNode(id, evt),
		hover: (id, evt, el) => this.plugin.hoverNode(id, evt, el, this),
		menu: (id, evt) => this.plugin.nodeMenu(id, evt),
	};

	constructor(
		leaf: WorkspaceLeaf,
		private plugin: BtocPlugin,
	) {
		super(leaf);
		const s = plugin.settings;
		this.state = {
			mode: s.defaultMode,
			scope: s.defaultScope,
			up: s.levelsUp,
			down: s.levelsDown,
			pinned: !s.followActiveNote,
			focus: plugin.app.workspace.getActiveFile()?.path ?? null,
			filter: { ...NO_FILTER },
		};
	}

	getViewType(): string {
		return VIEW_TYPE;
	}

	getDisplayText(): string {
		return "Branching table of contents";
	}

	getIcon(): string {
		return "git-fork";
	}

	onOpen(): Promise<void> {
		this.contentEl.addClass("btoc-view");
		this.toolbarEl = this.contentEl.createDiv({ cls: "btoc-toolbar", attr: { role: "group", "aria-label": "Tree view controls" } });
		this.buildSearchBar(this.contentEl.createDiv({ cls: "btoc-searchbar" }));
		this.filterEl = this.contentEl.createDiv({ cls: "btoc-filter is-hidden", attr: { role: "group", "aria-label": "Filters" } });
		this.buildFilterPanel(this.filterEl);
		this.bodyEl = this.contentEl.createDiv({ cls: "btoc-body" });
		this.buildToolbar(this.toolbarEl);
		// "/" or Ctrl/Cmd+F anywhere in the view goes to the search box. Only while the view has focus.
		this.registerDomEvent(this.contentEl, "keydown", (evt) => {
			// By tag name, not instanceof: the view may live in a pop-out window with its own classes.
			const tag = (evt.target as Element | null)?.tagName;
			const typing = tag === "INPUT" || tag === "TEXTAREA";
			const find = (evt.ctrlKey || evt.metaKey) && !evt.altKey && evt.key.toLowerCase() === "f";
			if (!find && (typing || evt.key !== "/" || evt.ctrlKey || evt.metaKey || evt.altKey)) return;
			evt.preventDefault();
			evt.stopPropagation();
			this.focusSearch();
		});
		this.countOpenAndMaybeAsk();

		this.registerEvent(this.plugin.graph.on("changed", () => this.render()));
		// Tags are not part of the graph, so a tag filter has to notice tag edits itself.
		this.registerEvent(this.app.metadataCache.on("changed", (file) => this.tagsMayHaveChanged(file.path)));
		this.register(() => {
			if (this.filterTimer !== null) window.clearTimeout(this.filterTimer);
		});
		this.registerEvent(this.app.workspace.on("file-open", (file) => this.followActive(file?.path ?? null)));
		this.registerEvent(
			this.app.workspace.on("active-leaf-change", () => this.followActive(this.app.workspace.getActiveFile()?.path ?? null)),
		);
		this.render();
		return Promise.resolve();
	}

	onClose(): Promise<void> {
		if (this.canvas) {
			this.removeChild(this.canvas);
			this.canvas = null;
		}
		return Promise.resolve();
	}

	getState(): Record<string, unknown> {
		return { ...this.state };
	}

	async setState(state: unknown, result: ViewStateResult): Promise<void> {
		if (state && typeof state === "object") {
			const s = state as Partial<Record<keyof TreeViewState, unknown>>;
			if (s.mode === "tree" || s.mode === "outline") this.state.mode = s.mode;
			if (s.scope === "focus" || s.scope === "all") this.state.scope = s.scope;
			if (s.up !== undefined) this.state.up = clampLevels(s.up, this.state.up);
			if (s.down !== undefined) this.state.down = clampLevels(s.down, this.state.down);
			if (typeof s.pinned === "boolean") this.state.pinned = s.pinned;
			if (typeof s.focus === "string") this.state.focus = s.focus;
			if (s.filter !== undefined) this.state.filter = normalizeFilter(s.filter);
		}
		if (this.bodyEl) this.render();
		await super.setState(state, result);
	}

	/** Centres the view on a note (used by "Reveal in tree"); keeps the pin as it is. */
	setFocus(id: string): void {
		this.state.scope = "focus";
		this.state.focus = id;
		this.render();
		this.app.workspace.requestSaveLayout();
	}

	private followActive(path: string | null): void {
		if (!path || this.state.pinned || path === this.state.focus) return;
		this.state.focus = path;
		// The whole-vault tree is the same whichever note is being read: move the "you are here"
		// mark and pan to it, instead of laying the whole vault out again on every note switch.
		if (this.state.scope === "all" && this.state.mode === "tree" && this.canvas) this.canvas.setHere(path);
		else this.render();
		this.app.workspace.requestSaveLayout();
	}

	/**
	 * Names the picture being drawn. While it stays the same (a link was edited somewhere, the
	 * tree style changed, a tag came or went), a redraw keeps the pan, zoom and scroll position;
	 * when it changes (another note, scope, mode, number of levels, direction or filter) the new
	 * tree is fitted afresh.
	 */
	private pictureKey(): string {
		const st = this.state;
		const centre = st.scope === "focus" ? [st.focus, st.up, st.down] : [];
		return JSON.stringify([st.mode, st.scope, centre, this.plugin.settings.orientation, st.filter]);
	}

	/** Counts tree-view opens for the one-time feedback prompt, and shows it when it is due. */
	private countOpenAndMaybeAsk(): void {
		const s = this.plugin.settings;
		s.viewOpens++;
		this.plugin.guard("Could not save the plugin state.", this.plugin.saveState());
		if (!shouldAskForFeedback(s, Date.now())) return;
		const banner = this.contentEl.createDiv({ cls: "btoc-feedback", attr: { role: "region", "aria-label": "Feedback" } });
		this.contentEl.insertBefore(banner, this.bodyEl);
		banner.createSpan({ cls: "btoc-feedback-text", text: "What do you use Branching Table of Contents for? A two-line answer on GitHub helps decide what to build next." });
		const buttons = banner.createDiv({ cls: "btoc-feedback-buttons" });
		const answer = (state: "answered" | "snoozed" | "dismissed") => {
			banner.remove();
			if (state === "answered") {
				this.plugin.openFeedback();
				return;
			}
			s.feedbackPrompt = state;
			this.plugin.guard("Could not save the plugin state.", this.plugin.saveState());
		};
		buttons.createEl("button", { cls: "mod-cta", text: "Tell me on GitHub" }).addEventListener("click", () => answer("answered"));
		buttons.createEl("button", { text: "Not now" }).addEventListener("click", () => answer("snoozed"));
		buttons.createEl("button", { text: "Don't ask again" }).addEventListener("click", () => answer("dismissed"));
	}

	private buildToolbar(bar: HTMLElement): void {
		const group = (parent: HTMLElement, label: string) => parent.createDiv({ cls: "btoc-tb-group", attr: { role: "group", "aria-label": label } });
		const button = (parent: HTMLElement, key: string, icon: string, label: string, onClick: () => void) => {
			const el = parent.createEl("button", { cls: "btoc-tb-btn", attr: { "aria-label": label, title: label, type: "button" } });
			setIcon(el, icon);
			el.addEventListener("click", onClick);
			this.buttons.set(key, el);
			return el;
		};
		const set = <K extends keyof TreeViewState>(key: K, value: TreeViewState[K]) => {
			this.state[key] = value;
			this.render();
			this.app.workspace.requestSaveLayout();
		};

		const modes = group(bar, "View");
		button(modes, "mode:tree", "git-fork", "Drawn tree", () => set("mode", "tree"));
		button(modes, "mode:outline", "list-tree", "Outline", () => set("mode", "outline"));
		// Same switch as Settings → Tree style, one click away: family tree ⇄ phylogenetic tree.
		button(modes, "style", "workflow", "Phylogenetic tree", () => {
			const s = this.plugin.settings;
			s.treeStyle = s.treeStyle === "phylogenetic" ? "boxes" : "phylogenetic";
			if (s.treeStyle === "phylogenetic" && this.state.mode !== "tree") this.state.mode = "tree";
			this.plugin.guard("Could not save the tree style.", this.plugin.saveSettings().then(() => this.render()));
		});

		const scopes = group(bar, "Scope");
		button(scopes, "scope:focus", "crosshair", "Family tree of the current note", () => set("scope", "focus"));
		button(scopes, "scope:all", "network", "Whole vault", () => set("scope", "all"));

		const levels = bar.createDiv({ cls: "btoc-tb-levels" });
		const level = (icon: string, label: string, key: "up" | "down") => {
			const wrap = levels.createSpan({ cls: "btoc-tb-level", attr: { "aria-label": label, title: label } });
			setIcon(wrap.createSpan({ cls: "btoc-tb-level-icon" }), icon);
			const input = wrap.createEl("input", { type: "number", attr: { min: "0", max: "10", "aria-label": label } });
			input.addEventListener("change", () => set(key, clampLevels(input.value, this.state[key])));
			return input;
		};
		this.upInput = level("arrow-up", "Levels up", "up");
		this.downInput = level("arrow-down", "Levels down", "down");

		bar.createDiv({ cls: "btoc-tb-spacer" });
		const misc = group(bar, "Pin and fit");
		button(misc, "pinned", "pin", "Pin: stop following the active note", () => set("pinned", !this.state.pinned));
		button(misc, "fit", "maximize", "Fit to view", () => this.canvas?.fit());
	}

	private buildSearchBar(bar: HTMLElement): void {
		const box = bar.createDiv({ cls: "btoc-search", attr: { role: "search" } });
		setIcon(box.createSpan({ cls: "btoc-search-icon", attr: { "aria-hidden": "true" } }), "search");
		const label = "Find a note in this tree";
		const input = box.createEl("input", { type: "search", cls: "btoc-search-input", attr: { placeholder: label, "aria-label": label, spellcheck: "false" } });
		this.searchInput = input;
		this.searchStatusEl = bar.createSpan({ cls: "btoc-search-status", attr: { role: "status", "aria-live": "polite" } });
		const button = (key: string, icon: string, onClick: () => void) => {
			const el = bar.createEl("button", { cls: "btoc-tb-btn", attr: { type: "button" } });
			setIcon(el, icon);
			el.addEventListener("click", onClick);
			this.buttons.set(key, el);
		};
		button("search:prev", "chevron-up", () => this.stepSearch(-1));
		button("search:next", "chevron-down", () => this.stepSearch(1));
		button("filter", "filter", () => {
			this.filterOpen = !this.filterOpen;
			this.syncToolbar();
			if (this.filterOpen) this.folderInput?.focus();
		});

		input.addEventListener("input", () => {
			this.query = input.value;
			this.updateSearch(true);
		});
		input.addEventListener("keydown", (evt) => {
			if (evt.key === "Enter") {
				evt.preventDefault();
				const active = this.matches[this.matchIndex];
				if ((evt.ctrlKey || evt.metaKey) && active !== undefined) this.actions.open(active, new MouseEvent("click"));
				else this.stepSearch(evt.shiftKey ? -1 : 1);
			} else if (evt.key === "Escape") {
				evt.preventDefault();
				evt.stopPropagation();
				if (this.query) {
					input.value = "";
					this.query = "";
					this.updateSearch(false);
				} else {
					input.blur();
				}
			}
		});
	}

	private buildFilterPanel(panel: HTMLElement): void {
		const text = (label: string, placeholder: string, key: "folders" | "tags") => {
			const row = panel.createEl("label", { cls: "btoc-filter-row" });
			row.createSpan({ cls: "btoc-filter-label", text: label });
			const input = row.createEl("input", { type: "text", attr: { placeholder, spellcheck: "false" } });
			const commit = () => {
				if (this.filterTimer !== null) window.clearTimeout(this.filterTimer);
				this.filterTimer = null;
				this.setFilter({ [key]: input.value });
			};
			// Redraw shortly after typing stops, and at once on Enter or when the box is left.
			input.addEventListener("input", () => {
				if (this.filterTimer !== null) window.clearTimeout(this.filterTimer);
				this.filterTimer = window.setTimeout(commit, 300);
			});
			input.addEventListener("change", commit);
			return input;
		};
		this.folderInput = text("Folders", "Courses, Projects/2026", "folders");
		this.tagInput = text("Tags", "#course, #project", "tags");
		const checks = panel.createDiv({ cls: "btoc-filter-checks" });
		const check = (label: string, title: string, key: "hideAttachments" | "hideUnlinked") => {
			const row = checks.createEl("label", { cls: "btoc-filter-check", attr: { title } });
			const input = row.createEl("input", { type: "checkbox" });
			row.createSpan({ text: label });
			input.addEventListener("change", () => this.setFilter({ [key]: input.checked }));
			return input;
		};
		this.attachmentsCheck = check("Hide attachments", "Leave out linked files that are not notes, such as PDFs and images", "hideAttachments");
		this.unlinkedCheck = check("Hide notes left on their own", "Leave out notes whose parents and children were all filtered out", "hideUnlinked");
		const foot = panel.createDiv({ cls: "btoc-filter-foot" });
		this.filterStatusEl = foot.createSpan({ cls: "btoc-filter-status", attr: { role: "status", "aria-live": "polite" } });
		foot.createEl("button", { text: "Clear filters", attr: { type: "button" } }).addEventListener("click", () => this.setFilter({ ...NO_FILTER }));
	}

	/** Changes this view's filter, redraws, and has the workspace remember it. */
	private setFilter(change: Partial<ViewFilter>): void {
		const next = { ...this.state.filter, ...change };
		if (JSON.stringify(next) === JSON.stringify(this.state.filter)) return;
		this.state.filter = next;
		this.render();
		this.app.workspace.requestSaveLayout();
	}

	/**
	 * The graph this view draws from: the vault's graph with this view's filter applied. The note
	 * the view is centred on is never filtered out.
	 */
	private visibleGraph(all: Graph, focus: string | null): Graph {
		const filter = this.state.filter;
		if (!isFilterActive(filter)) return all;
		const key = JSON.stringify(filter);
		if (!this.filtered || this.filtered.source !== all || this.filtered.key !== key) {
			this.tagsSeen.clear();
			this.filtered = { source: all, key, graph: filterGraph(all, filter, { tagsOf: this.readTags }) };
		}
		if (focus !== null && all.nodes.has(focus) && !this.filtered.graph.nodes.has(focus)) {
			return filterGraph(all, filter, { tagsOf: this.readTags, keep: focus });
		}
		return this.filtered.graph;
	}

	/** Redraws when a tag filter is on and a note it looked at now has different tags. */
	private tagsMayHaveChanged(path: string): void {
		if (parseTags(this.state.filter.tags).length === 0) return;
		const before = this.tagsSeen.get(path);
		if (before === undefined || before === this.plugin.graph.tagsOf(path).join("\u0000")) return;
		this.filtered = null;
		if (this.filterTimer !== null) window.clearTimeout(this.filterTimer);
		this.filterTimer = window.setTimeout(() => {
			this.filterTimer = null;
			this.render();
		}, 150);
	}

	/** Puts the cursor in the search box (the "Find a note in the tree" command, "/" and Ctrl/Cmd+F). */
	focusSearch(): void {
		this.searchInput?.focus();
		this.searchInput?.select();
	}

	/** Goes to the next or previous match; with no match in this tree, shows the first one found elsewhere. */
	private stepSearch(delta: 1 | -1): void {
		if (this.matches.length === 0) {
			if (delta === 1 && this.elsewhere.length) this.setFocus(this.elsewhere[0]);
			return;
		}
		this.matchIndex = stepMatch(this.matchIndex, this.matches.length, delta);
		this.updateSearch(true);
	}

	/**
	 * Recomputes the matches for the current query against what is drawn, marks them, and (when
	 * `reveal`) brings the match the search is on into view. That match stays the same one for as
	 * long as it still matches, so a redraw or a longer query does not jump elsewhere.
	 */
	private updateSearch(reveal: boolean): void {
		const terms = queryTerms(this.query);
		const searching = terms.length > 0;
		const previous = this.matches[this.matchIndex] ?? null;
		this.matches = findMatches(this.drawn, this.query);
		this.matchIndex = keepMatch(this.matches, previous);
		const active = this.matches[this.matchIndex] ?? null;
		const ids = searching ? new Set(this.matches) : null;
		this.canvas?.setHighlight(ids, active);
		this.outlineHandle?.setHighlight(ids);
		if (active !== null) {
			if (this.canvas && reveal) this.canvas.reveal(active);
			// An outline row has to be opened to be marked; it is only scrolled to when asked.
			const path = this.outlineHandle ? outlinePath(this.outlineItems, active) : null;
			if (path) this.outlineHandle?.reveal(path, reveal);
		}

		this.elsewhere = [];
		if (searching && this.matches.length === 0) {
			const shown = new Set(this.drawn.map((n) => n.id));
			const found = [...this.plugin.graph.graph.nodes.values()].filter((n) => !shown.has(n.id) && nameMatches(n.name, terms));
			this.elsewhere = found.sort(compareNodes).map((n) => n.id);
		}
		const more = this.elsewhere.length;
		this.searchStatusEl?.setText(searchStatus(this.query, this.matchIndex, this.matches.length, more));
		this.searchStatusEl?.toggleClass("is-empty", searching && this.matches.length === 0);
		const set = (key: string, label: string, enabled: boolean) => {
			const el = this.buttons.get(key);
			if (!el?.instanceOf(HTMLButtonElement)) return;
			el.disabled = !enabled;
			el.setAttribute("aria-label", label);
			el.setAttribute("title", label);
		};
		set("search:prev", "Previous match (Shift+Enter)", this.matches.length > 0);
		let next = "Next match (Enter)";
		if (more > 0) {
			const name = nameOf(this.plugin.graph.graph, this.elsewhere[0]);
			next = more > 1 ? `Show ${name}, the first of ${more} matches elsewhere in the vault (Enter)` : `Show ${name}, a match elsewhere in the vault (Enter)`;
		}
		set("search:next", next, this.matches.length > 0 || more > 0);
	}

	private syncToolbar(): void {
		const active = (key: string, on: boolean) => {
			const el = this.buttons.get(key);
			el?.toggleClass("is-active", on);
			el?.setAttribute("aria-pressed", String(on));
		};
		active("mode:tree", this.state.mode === "tree");
		active("mode:outline", this.state.mode === "outline");
		active("scope:focus", this.state.scope === "focus");
		active("scope:all", this.state.scope === "all");
		active("pinned", this.state.pinned);
		const phylo = this.plugin.settings.treeStyle === "phylogenetic";
		active("style", phylo && this.state.mode === "tree");
		const style = this.buttons.get("style");
		if (style) {
			const label = phylo ? "Phylogenetic tree (on): click for the family tree" : "Phylogenetic tree: draw the tree as a cladogram";
			style.setAttribute("aria-label", label);
			style.setAttribute("title", label);
		}
		const pin = this.buttons.get("pinned");
		if (pin) setIcon(pin, this.state.pinned ? "pin-off" : "pin");
		this.buttons.get("fit")?.toggleClass("is-hidden", this.state.mode !== "tree");
		if (this.upInput) this.upInput.value = String(this.state.up);
		if (this.downInput) this.downInput.value = String(this.state.down);
		const levelsVisible = this.state.scope === "focus";
		this.upInput?.parentElement?.parentElement?.toggleClass("is-hidden", !levelsVisible);

		const f = this.state.filter;
		const filtering = isFilterActive(f);
		const filterBtn = this.buttons.get("filter");
		if (filterBtn) {
			// Highlighted while a filter is on, so a closed panel cannot hide that notes are missing.
			filterBtn.toggleClass("is-active", filtering);
			filterBtn.setAttribute("aria-expanded", String(this.filterOpen));
			const label = filtering ? "Filters (on): some notes are not drawn" : "Filter which notes are drawn";
			filterBtn.setAttribute("aria-label", label);
			filterBtn.setAttribute("title", label);
		}
		this.filterEl?.toggleClass("is-hidden", !this.filterOpen);
		// Only when different: writing the same text back would move the cursor while typing.
		if (this.folderInput && this.folderInput.value !== f.folders) this.folderInput.value = f.folders;
		if (this.tagInput && this.tagInput.value !== f.tags) this.tagInput.value = f.tags;
		if (this.attachmentsCheck) this.attachmentsCheck.checked = f.hideAttachments;
		if (this.unlinkedCheck) this.unlinkedCheck.checked = f.hideUnlinked;
	}

	render(): void {
		const body = this.bodyEl;
		if (!body) return;
		this.syncToolbar();
		const picture = this.pictureKey();
		const same = picture === this.lastPicture;
		this.lastPicture = picture;
		const place = same && this.canvas ? this.canvas.place() : null;
		const scroll = same ? body.scrollTop : 0;
		if (this.canvas) {
			this.removeChild(this.canvas);
			this.canvas = null;
		}
		this.outlineHandle = null;
		this.outlineItems = [];
		this.drawn = [];
		body.empty();
		body.toggleClass("is-outline", this.state.mode === "outline");
		this.draw(body, place);
		if (this.state.mode === "outline") body.scrollTop = scroll;
		// The search survives a redraw: same query, same match, and the picture is not moved.
		this.updateSearch(false);
	}

	private draw(body: HTMLElement, place: Place | null): void {
		const all = this.plugin.graph.graph;
		const s = this.plugin.settings;
		const filtering = isFilterActive(this.state.filter);
		const g = this.visibleGraph(all, this.state.scope === "focus" ? this.state.focus : null);
		this.filterStatusEl?.setText(filtering ? filterSummary(g.nodes.size, all.nodes.size) : "No filter: every linked note is drawn");
		const hint = `Add a "${firstProperty(s.parentProperties, "parent")}" or "${firstProperty(s.childProperties, "child")}" property holding a link to another note.`;
		let sub: Subgraph;
		if (this.state.scope === "focus") {
			const focus = this.state.focus;
			if (!focus) {
				this.message(body, "Open a note to see its family tree.", hint);
				return;
			}
			if (!g.nodes.has(focus)) {
				const name = this.plugin.graph.fileOf(focus)?.basename ?? focus;
				const el = this.message(body, `${name} has no parent or child links yet.`, hint);
				const btn = el.createEl("button", { text: "Show the whole vault" });
				btn.addEventListener("click", () => {
					this.state.scope = "all";
					this.render();
				});
				return;
			}
			sub = neighborhood(g, focus, this.state.up, this.state.down);
		} else {
			sub = forest(g);
			if (sub.ids.length === 0 && filtering && all.nodes.size > 0) {
				const count = all.nodes.size;
				const el = this.message(body, "No notes pass the filters.", `${count} linked ${count === 1 ? "note is" : "notes are"} left out.`);
				el.createEl("button", { text: "Clear filters" }).addEventListener("click", () => this.setFilter({ ...NO_FILTER }));
				return;
			}
			if (sub.ids.length === 0) {
				this.message(body, "No notes have parent or child properties yet.", hint);
				return;
			}
		}

		try {
			const label = sub.focus ? `Family tree of ${this.plugin.graph.graph.nodes.get(sub.focus)?.name ?? sub.focus}` : "All trees in the vault";
			if (this.state.mode === "tree") {
				const lay = layout(g, sub, { orientation: s.orientation, style: s.treeStyle });
				// In the whole vault no note is the centre, but the one being read is still marked.
				this.canvas = new TreeCanvas(body, lay, this.actions, sub.focus, { here: this.state.focus, restore: place });
				this.addChild(this.canvas);
				this.drawn = readingOrder(lay.nodes, s.orientation === "left-right");
			} else {
				const items = outline(g, sub);
				const large = countItems(items) > LARGE_OUTLINE;
				this.outlineItems = items;
				this.drawn = outlineOrder(items).map((id) => ({ id, name: nameOf(g, id) }));
				this.outlineHandle = renderOutline(body, g, items, this.actions, {
					focus: sub.focus ?? this.state.focus,
					collapsed: this.collapsed,
					expanded: this.expanded,
					collapseBelowLevel: large ? 2 : undefined,
					label,
				});
			}
		} catch (err) {
			log.error("Drawing the tree view failed", err);
			this.outlineHandle = null;
			this.drawn = [];
			body.empty();
			const el = this.message(body, "Something went wrong while drawing this tree.", "The error was recorded. You can send a report with the button below; you review it first.");
			el.createEl("button", { text: "Report a problem" }).addEventListener("click", () => this.plugin.openReportModal("Drawing the tree view failed"));
		}
	}

	private message(body: HTMLElement, text: string, hint: string): HTMLElement {
		const el = body.createDiv({ cls: "btoc-empty" });
		el.createEl("p", { text });
		el.createEl("p", { cls: "btoc-hint", text: hint });
		return el;
	}
}
