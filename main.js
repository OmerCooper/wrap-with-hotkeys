const { Plugin, PluginSettingTab, Setting, Modal, Notice, Platform, FuzzySuggestModal, setIcon, addIcon, removeIcon, getIconIds, getIcon } = require("obsidian");

const DEFAULT_SETTINGS = {
	wrappers: [{ id: "underline", name: "Underline", startTag: "<u>", endTag: "</u>", icon: { id: "lucide-underline" } }],
};
const MODIFIER_KEYS = ["Control", "Shift", "Alt", "Meta"];
const OLD_PLUGIN_ID = "obsidian-wrap-with-shortcuts";

// ---------- icon helpers ----------

const ICON_PREFIX = "wwh-";

function escapeXml(s) {
	return String(s)
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;")
		.replace(/"/g, "&quot;")
		.replace(/'/g, "&apos;");
}

function randomIconSuffix() {
	let suffix;
	do {
		suffix = Math.random().toString(36).slice(2, 8);
	} while (getIcon(ICON_PREFIX + suffix));
	return suffix;
}

function isCustomIcon(icon) {
	return !!(icon && (icon.text || icon.svg));
}

function iconSuffixError(suffix, currentId) {
	if (!suffix) return "Icon ID is required.";
	if (!/^[a-z0-9_-]+$/.test(suffix)) return "Use lowercase letters, numbers, _ and -.";
	const id = ICON_PREFIX + suffix;
	if (id === currentId) return null;
	if (getIcon(id)) return `Icon ID "${id}" already exists.`;
	return null;
}

function textIconSvg(text) {
	const t = escapeXml(Array.from(String(text).trim()).slice(0, 2).join(""));
	return `<text x="50" y="50" text-anchor="middle" dominant-baseline="central" font-size="72" fill="currentColor">${t}</text>`;
}

function sanitizeSvg(input) {
	const raw = String(input || "").trim();
	if (!raw || raw.length > 20000) return null;
	const wrapped = raw.includes("<svg") ? raw : `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">${raw}</svg>`;
	const doc = new DOMParser().parseFromString(wrapped, "image/svg+xml");
	if (doc.querySelector("parsererror")) return null;
	const svg = doc.querySelector("svg");
	if (!svg) return null;
	const allowedTags = new Set(["svg", "g", "path", "circle", "rect", "line", "polyline", "polygon", "ellipse", "defs", "clippath", "mask", "lineargradient", "radialgradient", "stop"]);
	const allowedAttrs = new Set(["viewbox", "d", "fill", "stroke", "stroke-width", "stroke-linecap", "stroke-linejoin", "fill-rule", "clip-rule", "opacity", "cx", "cy", "r", "rx", "ry", "x", "y", "x1", "y1", "x2", "y2", "points", "transform", "width", "height", "offset", "stop-color", "stop-opacity", "gradientunits", "gradienttransform", "id", "clip-path", "mask"]);
	const walk = (node) => {
		for (const child of Array.from(node.children)) {
			const tag = child.tagName.toLowerCase();
			if (!allowedTags.has(tag)) {
				child.remove();
				continue;
			}
			for (const attr of Array.from(child.attributes)) {
				const name = attr.name.toLowerCase();
				const value = attr.value.trim();
				if (name.startsWith("on") || name === "style" || name === "href" || name === "xlink:href" || name === "src") {
					child.removeAttribute(attr.name);
					continue;
				}
				if (/javascript:/i.test(value) || ((name === "fill" || name === "stroke" || name === "clip-path" || name === "mask") && /url\(\s*['"]?(?!#)/i.test(value))) {
					child.removeAttribute(attr.name);
					continue;
				}
				if (!allowedAttrs.has(name) && name !== "xmlns") child.removeAttribute(attr.name);
			}
			walk(child);
		}
	};
	walk(svg);
	let content = svg.innerHTML.trim();
	const vb = (svg.getAttribute("viewBox") || "").trim().match(/^0\s+0\s+([\d.]+)\s+([\d.]+)$/);
	if (content && vb) {
		const w = parseFloat(vb[1]);
		const h = parseFloat(vb[2]);
		if (w > 0 && h > 0 && (w !== 100 || h !== 100)) {
			const s = 100 / Math.max(w, h);
			const tx = (100 - w * s) / 2;
			const ty = (100 - h * s) / 2;
			content = `<g transform="translate(${tx.toFixed(3)} ${ty.toFixed(3)}) scale(${s.toFixed(5)})">${content}</g>`;
		}
	}
	return content || null;
}

function normalizeIcon(icon) {
	if (!icon || typeof icon !== "object" || typeof icon.id !== "string" || !icon.id.trim()) return null;
	const id = icon.id.trim();
	if (typeof icon.text === "string" && icon.text.trim()) {
		return { id, text: Array.from(icon.text.trim()).slice(0, 2).join("") };
	}
	if (typeof icon.svg === "string" && icon.svg.trim()) {
		const svg = sanitizeSvg(icon.svg);
		return svg ? { id, svg } : null;
	}
	return { id };
}

// ---------- hotkey helpers (Obsidian's format: { modifiers: ["Mod", "Shift"], key: "U" }) ----------

function hotkeyFromEvent(e) {
	if (MODIFIER_KEYS.includes(e.key)) return null;
	let key;
	if (/^Key[A-Z]$/.test(e.code)) key = e.code.slice(3);
	else if (/^Digit\d$/.test(e.code)) key = e.code.slice(5);
	else key = e.key.length === 1 ? e.key.toUpperCase() : e.key;
	const modifiers = [];
	// "Mod" is Ctrl on Windows/Linux and Cmd on macOS, like Obsidian's own hotkeys
	if (Platform.isMacOS ? e.metaKey : e.ctrlKey) modifiers.push("Mod");
	if (Platform.isMacOS && e.ctrlKey) modifiers.push("Ctrl");
	if (!Platform.isMacOS && e.metaKey) modifiers.push("Meta");
	if (e.altKey) modifiers.push("Alt");
	if (e.shiftKey) modifiers.push("Shift");
	return { modifiers, key };
}

function hotkeyToString(hk) {
	if (!hk) return "";
	const names = Platform.isMacOS
		? { Mod: "Cmd", Ctrl: "Ctrl", Meta: "Cmd", Alt: "Option", Shift: "Shift" }
		: { Mod: "Ctrl", Ctrl: "Ctrl", Meta: "Win", Alt: "Alt", Shift: "Shift" };
	return [...hk.modifiers.map((m) => names[m] || m), hk.key].join("+");
}

function sameHotkey(a, b) {
	if (!a || !b || a.key.toLowerCase() !== b.key.toLowerCase()) return false;
	const sa = [...a.modifiers].sort().join(",");
	const sb = [...b.modifiers].sort().join(",");
	return sa === sb;
}

module.exports = class WrapWithHotkeysPlugin extends Plugin {
	async onload() {
		const saved = await this.loadData();
		this.settings = Object.assign({}, DEFAULT_SETTINGS, saved);
		this.settings.wrappers = (this.settings.wrappers || []).map((w) => ({ ...w, icon: normalizeIcon(w.icon) }));
		this.registeredIds = new Set();
		for (const w of this.settings.wrappers) this.registerWrapperCommand(w);
		this.addSettingTab(new WrapSettingTab(this.app, this));
		// First run: take over the wrappers (and their hotkeys) from "Wrap with shortcuts" if it is installed
		if (!saved) this.app.workspace.onLayoutReady(() => this.importFromOldPlugin());
	}

	async saveSettings() {
		await this.saveData(this.settings);
	}

	commandId(wrapper) {
		return `wrap-${wrapper.id}`;
	}

	fullCommandId(wrapper) {
		return `${this.manifest.id}:${this.commandId(wrapper)}`;
	}

	syncIcon(wrapper, previousIcon) {
		const prev = normalizeIcon(previousIcon);
		const icon = normalizeIcon(wrapper.icon);
		if (prev && isCustomIcon(prev) && (!icon || prev.id !== icon.id)) removeIcon(prev.id);
		if (!icon) return undefined;
		if (isCustomIcon(icon)) {
			addIcon(icon.id, icon.text ? textIconSvg(icon.text) : icon.svg);
			return icon.id;
		}
		return getIcon(icon.id) ? icon.id : undefined;
	}

	// Commands are added and removed live, so no restart is needed
	registerWrapperCommand(wrapper, previousIcon) {
		const id = this.commandId(wrapper);
		if (this.registeredIds.has(id)) this.unregisterWrapperCommand(wrapper);
		const icon = this.syncIcon(wrapper, previousIcon);
		const cmd = {
			id,
			name: `Toggle ${wrapper.name}`,
			editorCallback: (editor) => {
				// Look the wrapper up at call time so edits to its tags apply right away
				const current = this.settings.wrappers.find((w) => w.id === wrapper.id);
				if (current) this.wrapSelection(editor, current.startTag, current.endTag);
			},
		};
		if (icon) cmd.icon = icon;
		this.addCommand(cmd);
		this.registeredIds.add(id);
	}

	unregisterWrapperCommand(wrapper) {
		const id = this.commandId(wrapper);
		if (typeof this.removeCommand === "function") this.removeCommand(id);
		else this.app.commands.removeCommand(`${this.manifest.id}:${id}`);
		this.registeredIds.delete(id);
	}

	// ---------- hotkeys, stored in Obsidian's hotkey manager so they show in Settings > Hotkeys ----------

	get hotkeyManager() {
		return this.app.hotkeyManager;
	}

	getHotkey(wrapper) {
		const hm = this.hotkeyManager;
		if (!hm) return null;
		const id = this.fullCommandId(wrapper);
		const keys = (hm.customKeys && hm.customKeys[id]) || (hm.getHotkeys && hm.getHotkeys(id)) || [];
		return keys[0] || null;
	}

	async setHotkey(wrapper, hotkey) {
		const hm = this.hotkeyManager;
		if (!hm) {
			new Notice("Could not reach Obsidian's hotkey settings; set it in Settings > Hotkeys.");
			return;
		}
		const id = this.fullCommandId(wrapper);
		hm.setHotkeys(id, hotkey ? [hotkey] : []);
		if (typeof hm.bake === "function") hm.bake();
		if (typeof hm.save === "function") await hm.save();
	}

	async clearHotkeyRecord(wrapper) {
		const hm = this.hotkeyManager;
		if (!hm) return;
		if (typeof hm.removeHotkeys === "function") hm.removeHotkeys(this.fullCommandId(wrapper));
		else delete hm.customKeys[this.fullCommandId(wrapper)];
		if (typeof hm.bake === "function") hm.bake();
		if (typeof hm.save === "function") await hm.save();
	}

	// Names of other commands that already use this hotkey
	findHotkeyConflicts(hotkey, exceptCommandId) {
		const hm = this.hotkeyManager;
		if (!hm || !hotkey) return [];
		const conflicts = [];
		const commands = this.app.commands.commands || {};
		for (const id of Object.keys(commands)) {
			if (id === exceptCommandId) continue;
			const keys = (hm.customKeys && hm.customKeys[id]) || (hm.defaultKeys && hm.defaultKeys[id]) || [];
			if (keys.some((k) => sameHotkey(k, hotkey))) conflicts.push(commands[id].name);
		}
		return conflicts;
	}

	// ---------- wrappers ----------

	async saveWrapper(wrapper, hotkey, previousIcon) {
		const list = this.settings.wrappers;
		const index = list.findIndex((w) => w.id === wrapper.id);
		if (index === -1) list.push(wrapper);
		else list[index] = wrapper;
		list.sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()));
		await this.saveSettings();
		this.registerWrapperCommand(wrapper, previousIcon);
		await this.setHotkey(wrapper, hotkey);
	}

	async deleteWrapper(wrapper) {
		this.settings.wrappers = this.settings.wrappers.filter((w) => w.id !== wrapper.id);
		await this.saveSettings();
		this.unregisterWrapperCommand(wrapper);
		await this.clearHotkeyRecord(wrapper);
		const icon = normalizeIcon(wrapper.icon);
		if (icon && isCustomIcon(icon)) removeIcon(icon.id);
	}

	async importFromOldPlugin() {
		try {
			const path = `${this.app.vault.configDir}/plugins/${OLD_PLUGIN_ID}/data.json`;
			if (!(await this.app.vault.adapter.exists(path))) return;
			const old = JSON.parse(await this.app.vault.adapter.read(path));
			const tags = (old && old.wrapperTags) || [];
			if (!tags.length) return;
			const hm = this.hotkeyManager;
			for (const w of this.settings.wrappers) this.unregisterWrapperCommand(w);
			this.settings.wrappers = [];
			for (const t of tags) {
				const wrapper = { id: String(t.id || Date.now()), name: t.name || "Wrapper", startTag: t.startTag || "", endTag: t.endTag || "" };
				const oldKeys = hm && hm.customKeys && hm.customKeys[`${OLD_PLUGIN_ID}:wrap-with-shortcut-${t.id}`];
				await this.saveWrapper(wrapper, oldKeys && oldKeys[0]);
			}
			new Notice(`Wrap with hotkeys: imported ${tags.length} wrapper(s) from "Wrap with shortcuts".`);
		} catch (e) {
			console.error("Wrap with hotkeys: import failed", e);
		}
	}

	// Wraps the selection, or unwraps it if the tags are already around or inside it
	wrapSelection(editor, startTag, endTag) {
		if (!startTag && !endTag) return;
		const selected = editor.getSelection();
		const pos = (o) => editor.offsetToPos(o);
		const range = (a, b) => {
			try {
				return a < 0 ? "" : editor.getRange(pos(a), pos(b));
			} catch (_) {
				return "";
			}
		};
		const from = editor.posToOffset(editor.getCursor("from"));
		const to = editor.posToOffset(editor.getCursor("to"));
		const sl = startTag.length;
		const el = endTag.length;

		if (range(from - sl, from) === startTag && range(to, to + el) === endTag) {
			// Tags just outside the selection: remove them
			editor.replaceRange(selected, pos(from - sl), pos(to + el));
			editor.setSelection(pos(from - sl), pos(to - sl));
		} else if (to - from >= sl + el && range(from, from + sl) === startTag && range(to - el, to) === endTag) {
			// Tags at the edges of the selection: remove them
			editor.replaceSelection(selected.slice(sl, selected.length - el));
			editor.setSelection(pos(from), pos(to - sl - el));
		} else {
			editor.replaceSelection(`${startTag}${selected}${endTag}`);
			editor.setSelection(pos(from + sl), pos(to + sl));
		}
	}
};

function renderIconGlyph(el, icon) {
	const normalized = normalizeIcon(icon);
	if (!normalized) return false;
	if (isCustomIcon(normalized)) {
		const svg = normalized.text ? textIconSvg(normalized.text) : normalized.svg;
		if (!svg) return false;
		const id = `wrap-with-hotkeys-preview-${Math.random().toString(36).slice(2)}`;
		addIcon(id, svg);
		setIcon(el, id);
		removeIcon(id);
		return true;
	}
	if (!getIcon(normalized.id)) return false;
	setIcon(el, normalized.id);
	return true;
}

function renderIconPreview(el, icon) {
	el.empty();
	return renderIconGlyph(el, icon);
}

function renderIconButton(btn, icon) {
	btn.empty();
	const normalized = normalizeIcon(icon);
	if (!normalized) {
		btn.createSpan({ cls: "wwh-icon-button-label", text: "No icon" });
		return;
	}
	const iconEl = btn.createSpan({ cls: "wwh-icon-button-glyph" });
	if (!renderIconGlyph(iconEl, normalized)) {
		iconEl.remove();
		btn.createSpan({ cls: "wwh-icon-button-label", text: "No icon" });
	}
}

class IconSuggestModal extends FuzzySuggestModal {
	constructor(app, wrapper, onChoose) {
		super(app);
		this.wrapper = wrapper;
		this.onChoose = onChoose;
		this.setPlaceholder("Search icons...");
		this.items = [
			{ kind: "none", label: "No icon" },
			{ kind: "text", label: "Custom text icon..." },
			{ kind: "svg", label: "Custom SVG icon..." },
			...getIconIds().map((id) => ({ kind: "builtin", id, label: id })),
		];
	}

	getItems() {
		return this.items;
	}

	getItemText(item) {
		return item.label;
	}

	renderSuggestion(value, el) {
		const item = value.item ?? value;
		el.addClass("wwh-icon-suggestion");
		const iconEl = el.createSpan({ cls: "wwh-icon-suggestion-glyph" });
		const iconName = item.kind === "builtin" ? item.id : item.kind === "text" ? "type" : item.kind === "svg" ? "code-xml" : "circle-off";
		if (getIcon(iconName)) setIcon(iconEl, iconName);
		else iconEl.setText(item.kind === "none" ? "—" : item.kind === "text" ? "T" : "<>");
		el.createSpan({ cls: "wwh-icon-suggestion-label", text: item.label || "" });
	}

	onChooseItem(item) {
		if (item.kind === "none") return this.onChoose(null);
		if (item.kind === "builtin") {
			const current = normalizeIcon(this.wrapper.icon);
			if (current && current.id === item.id) return this.onChoose(current);
			return this.onChoose({ id: item.id });
		}
		if (item.kind === "text" || item.kind === "svg") {
			const current = normalizeIcon(this.wrapper.icon);
			const currentCustom = current && isCustomIcon(current);
			const sameKind = currentCustom && ((item.kind === "text" && !!current.text) || (item.kind === "svg" && !!current.svg));
			const currentId = currentCustom ? current.id : "";
			const suffix = currentId.startsWith(ICON_PREFIX) ? currentId.slice(ICON_PREFIX.length) : randomIconSuffix();
			new CustomIconModal(this.app, {
				kind: item.kind,
				suffix,
				initialId: currentCustom ? current.id : "",
				value: sameKind ? (current.text || current.svg || "") : "",
			}, (icon) => this.onChoose(icon)).open();
		}
	}
}

class CustomIconModal extends Modal {
	constructor(app, opts, onSubmit) {
		super(app);
		this.kind = opts.kind;
		this.suffix = opts.suffix || "";
		this.initialId = opts.initialId || "";
		this.value = opts.value || "";
		this.onSubmit = onSubmit;
	}

	onOpen() {
		this.titleEl.setText(this.kind === "text" ? "Custom text icon" : "Custom SVG icon");
		const { contentEl } = this;
		contentEl.empty();
		const idSetting = new Setting(contentEl).setName("Icon ID").setDesc("Prefix is fixed to avoid conflicts.");
		idSetting.controlEl.createSpan({ cls: "wwh-icon-prefix", text: ICON_PREFIX });
		idSetting.addText((t) =>
			t
				.setPlaceholder("my-icon")
				.setValue(this.suffix)
				.onChange((v) => {
					this.suffix = v.trim().toLowerCase();
				})
		);

		const desc = this.kind === "text" ? "Enter 1-2 characters (emoji/letter)." : "Paste SVG markup or inner SVG content (uses 100x100 viewBox).";
		contentEl.createEl("p", { text: desc, cls: "wwh-muted" });
		if (this.kind === "svg") {
			const ta = contentEl.createEl("textarea", { cls: "wwh-icon-textarea" });
			ta.value = this.value;
			ta.placeholder = '<path d="..." />';
			ta.addEventListener("input", () => (this.value = ta.value));
		} else {
			const input = contentEl.createEl("input", { type: "text", cls: "wwh-icon-input" });
			input.value = this.value;
			input.placeholder = "A";
			input.addEventListener("input", () => (this.value = input.value));
		}

		new Setting(contentEl)
			.addButton((b) => b.setButtonText("Cancel").onClick(() => this.close()))
			.addButton((b) =>
				b
					.setButtonText("Save")
					.setCta()
					.onClick(() => {
						const suffix = this.suffix.trim().toLowerCase();
						const err = iconSuffixError(suffix, this.initialId);
						if (err) {
							new Notice(err);
							return;
						}
						const id = ICON_PREFIX + suffix;
						if (this.kind === "text") {
							const text = Array.from((this.value || "").trim()).slice(0, 2).join("");
							if (!text) return;
							this.close();
							this.onSubmit({ id, text });
							return;
						}
						const svg = sanitizeSvg(this.value);
						if (!svg) {
							new Notice("Invalid or unsafe SVG.");
							return;
						}
						this.close();
						this.onSubmit({ id, svg });
					})
			);
	}

	onClose() {
		this.contentEl.empty();
	}
}

// ---------- add / edit dialog ----------

class WrapperModal extends Modal {
	constructor(plugin, wrapper, onDone) {
		super(plugin.app);
		this.plugin = plugin;
		this.onDone = onDone;
		this.editMode = !!wrapper;
		this.wrapper = wrapper ? { ...wrapper } : { id: `w${Date.now()}`, name: "", startTag: "", endTag: "" };
		this.originalIcon = this.wrapper.icon ? { ...this.wrapper.icon } : null;
		this.hotkey = wrapper ? plugin.getHotkey(wrapper) : null;
		this.stopCapture = null;
	}

	onOpen() {
		this.titleEl.setText(this.editMode ? "Edit wrapper" : "Add a new wrapper");
		this.draw();
	}

	onClose() {
		if (this.stopCapture) this.stopCapture();
		this.contentEl.empty();
	}

	draw() {
		const el = this.contentEl;
		el.empty();

		new Setting(el).setName("Name").setDesc("Shown in the command palette as \"Toggle <name>\".").addText((t) =>
			t
				.setPlaceholder("e.g. Underline")
				.setValue(this.wrapper.name)
				.onChange((v) => {
					this.wrapper.name = v.trim();
					this.updatePreview();
				})
		);
		new Setting(el).setName("Start tag").addTextArea((t) =>
			t
				.setPlaceholder("<u>")
				.setValue(this.wrapper.startTag)
				.onChange((v) => {
					this.wrapper.startTag = v;
					this.updatePreview();
				})
		);
		new Setting(el).setName("End tag").addTextArea((t) =>
			t
				.setPlaceholder("</u>")
				.setValue(this.wrapper.endTag)
				.onChange((v) => {
					this.wrapper.endTag = v;
					this.updatePreview();
				})
		);

		const icon = normalizeIcon(this.wrapper.icon);
		const iconSetting = new Setting(el).setName("Icon").setDesc(icon ? `ID: ${icon.id}` : "Used for command icons, e.g. in toolbars.");
		const iconBtn = iconSetting.controlEl.createEl("button", { cls: "wwh-icon-button" });
		renderIconButton(iconBtn, this.wrapper.icon);
		iconBtn.addEventListener("click", () => {
			new IconSuggestModal(this.app, this.wrapper, (icon) => {
				this.wrapper.icon = icon;
				this.draw();
			}).open();
		});
		if (this.wrapper.icon) {
			iconSetting.addExtraButton((b) =>
				b
					.setIcon("x")
					.setTooltip("Remove icon")
					.onClick(() => {
						this.wrapper.icon = null;
						this.draw();
					})
			);
		}

		const hotkeySetting = new Setting(el)
			.setName("Hotkey")
			.setDesc("Click the button, then press a key combination. Esc cancels, Backspace removes.")
			.addButton((b) => {
				b.buttonEl.addClass("wwh-hotkey-button");
				b.setButtonText(hotkeyToString(this.hotkey) || "No hotkey").onClick(() => this.captureHotkey(b));
			});
		if (this.hotkey) {
			hotkeySetting.addExtraButton((b) =>
				b
					.setIcon("x")
					.setTooltip("Remove hotkey")
					.onClick(() => {
						this.hotkey = null;
						this.draw();
					})
			);
		}
		const conflicts = this.plugin.findHotkeyConflicts(this.hotkey, this.plugin.fullCommandId(this.wrapper));
		if (conflicts.length) {
			el.createDiv({
				cls: "wwh-warning",
				text: `${hotkeyToString(this.hotkey)} is also used by: ${conflicts.join(", ")}`,
			});
		}

		this.previewEl = el.createDiv({ cls: "wwh-preview" });
		this.updatePreview();

		new Setting(el)
			.addButton((b) => b.setButtonText("Cancel").onClick(() => this.close()))
			.addButton((b) => {
				this.saveBtn = b;
				b.setButtonText("Save")
					.setCta()
					.onClick(async () => {
						if (!this.isValid()) return;
						await this.plugin.saveWrapper(this.wrapper, this.hotkey, this.originalIcon);
						this.close();
						this.onDone();
					});
			});
		this.updatePreview();
	}

	isValid() {
		return this.wrapper.name !== "" && (this.wrapper.startTag !== "" || this.wrapper.endTag !== "");
	}

	updatePreview() {
		if (this.previewEl) this.previewEl.setText(`${this.wrapper.startTag}selected text${this.wrapper.endTag}`);
		if (this.saveBtn) this.saveBtn.setDisabled(!this.isValid());
	}

	captureHotkey(btn) {
		if (this.stopCapture) return;
		btn.setButtonText("Press keys...");
		const win = btn.buttonEl.win || window;
		const onKey = (e) => {
			e.preventDefault();
			e.stopPropagation();
			if (e.key === "Escape") return finish();
			if (e.key === "Backspace" || e.key === "Delete") {
				this.hotkey = null;
				return finish();
			}
			const hk = hotkeyFromEvent(e);
			if (!hk) return; // wait for a non-modifier key
			this.hotkey = hk;
			finish();
		};
		const stop = () => {
			win.removeEventListener("keydown", onKey, true);
			this.stopCapture = null;
		};
		const finish = () => {
			stop();
			this.draw();
		};
		this.stopCapture = stop;
		win.addEventListener("keydown", onKey, true);
	}
}

// ---------- settings tab ----------

class WrapSettingTab extends PluginSettingTab {
	constructor(app, plugin) {
		super(app, plugin);
		this.plugin = plugin;
	}

	display() {
		const { containerEl } = this;
		containerEl.empty();

		new Setting(containerEl)
			.setName("Add a new wrapper")
			.setDesc("Wraps the selected text in your tags. Press the hotkey again to unwrap.")
			.addButton((b) =>
				b
					.setIcon("plus")
					.setCta()
					.setTooltip("Add wrapper")
					.onClick(() => new WrapperModal(this.plugin, null, () => this.display()).open())
			);

		for (const wrapper of this.plugin.settings.wrappers) {
			const hk = hotkeyToString(this.plugin.getHotkey(wrapper));
			const s = new Setting(containerEl)
				.setName(wrapper.name)
				.setDesc(`${wrapper.startTag}{selected text}${wrapper.endTag}`);
			s.controlEl.createSpan({ cls: "wwh-hotkey-label", text: hk || "No hotkey" });
			if (wrapper.icon) {
				const iconEl = s.controlEl.createSpan({ cls: "wwh-icon-label" });
				if (!renderIconPreview(iconEl, wrapper.icon)) iconEl.remove();
			}
			s.addExtraButton((b) =>
				b
					.setIcon("pencil")
					.setTooltip("Edit")
					.onClick(() => new WrapperModal(this.plugin, wrapper, () => this.display()).open())
			).addExtraButton((b) =>
				b
					.setIcon("trash")
					.setTooltip("Delete")
					.onClick(async () => {
						await this.plugin.deleteWrapper(wrapper);
						this.display();
					})
			);
		}
	}
}
