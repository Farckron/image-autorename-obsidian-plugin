'use strict';

var obsidian = require('obsidian');

/**
 * Filename template placeholders:
 *  - {index}      : numeric index (0,1,2...) if enabled
 *  - {folderName} : parent folder name of the active note / image file
 *  - {fileName}   : active note name (for new paste) OR original image stem (for rename existing)
 *
 * If {index} is NOT present, the plugin will create the file without an index and will
 * use Obsidian-like "same name handling" by appending " 1", " 2", ... when needed.
 *
 * Default: "{folderName}-{fileName}-{index}"
 */
const DEFAULT_SETTINGS = {
    mode: "same-folder",
    customFolder: "Attachments",
    filenameTemplate: "{folderName}-{fileName}-{index}",
    insertAsWikiEmbed: true
};

const VALID_MODES = new Set(["same-folder", "custom-folder"]);
const DEFAULT_STEM_FALLBACK = "attachment";

class FoldernameImageAutoNamePlugin extends obsidian.Plugin {
    async onload() {
        this.settings = normalizeSettings(await this.loadData());
        this.addSettingTab(new FoldernameImageSettingTab(this.app, this));
        this.addCommand({
            id: "open-settings",
            name: "Open plugin settings",
            callback: () => {
                this.app.setting.open();
                this.app.setting.openTabById(this.manifest.id);
            }
        });

        this.registerEvent(this.app.workspace.on("editor-paste", (evt, editor) => {
            void this.handlePaste(evt, editor);
        }));
        this.registerEvent(this.app.workspace.on("editor-drop", (evt, editor) => {
            void this.handleDrop(evt, editor);
        }));
    }

    onunload() { }

    async saveSettings() {
        this.settings = normalizeSettings(this.settings);
        await this.saveData(this.settings);
    }

    getActiveNote() {
        const view = this.app.workspace.getActiveViewOfType(obsidian.MarkdownView);
        return view?.file ?? null;
    }

    getFolderNameFromNote(note) {
        const parentName = note.parent?.name ?? "Root";
        return sanitizeFilePart(parentName);
    }

    async ensureFolder(path) {
        const normalized = obsidian.normalizePath(path);
        const existing = this.app.vault.getAbstractFileByPath(normalized);
        if (existing instanceof obsidian.TFolder) return existing;
        if (existing) throw new Error(`Path exists but is not a folder: ${normalized}`);

        // Create nested folders if needed
        const parts = normalized.split("/").filter(Boolean);
        let currentPath = "";
        for (const part of parts) {
            currentPath = obsidian.normalizePath(currentPath ? `${currentPath}/${part}` : part);
            const af = this.app.vault.getAbstractFileByPath(currentPath);
            if (!af) {
                await this.app.vault.createFolder(currentPath);
            } else if (!(af instanceof obsidian.TFolder)) {
                throw new Error(`Cannot create folder. A file exists at: ${currentPath}`);
            }
        }

        const created = this.app.vault.getAbstractFileByPath(normalized);
        if (!(created instanceof obsidian.TFolder)) {
            throw new Error(`Failed to create folder: ${normalized}`);
        }
        return created;
    }

    async getTargetFolder(note) {
        if (this.settings.mode === "same-folder") {
            const parent = note.parent;
            if (!parent) throw new Error("Note has no parent folder.");
            return parent;
        }
        return await this.ensureFolder(normalizeCustomFolderPath(this.settings.customFolder));
    }

    getImageExtension(mime) {
        if (mime === "image/png") return "png";
        if (mime === "image/jpeg") return "jpg";
        if (mime === "image/webp") return "webp";
        if (mime === "image/gif") return "gif";
        if (mime === "image/bmp") return "bmp";
        if (mime === "image/svg+xml") return "svg";
        return "png";
    }

    templateHasIndex(template) {
        return (template || "").includes("{index}");
    }

    /**
     * Build a regex to extract {index} from existing files based on the current template.
     * For indexing, {folderName} and {fileName} are captured so the caller can decide
     * whether to scope indexing per note or per folder.
     */
    buildIndexRegex(template, ext) {
        let t = (template || "").trim();
        if (!t) t = DEFAULT_SETTINGS.filenameTemplate;

        let reSrc = escapeRegExp(t);

        reSrc = reSrc
            .replace(/\\\{index\\\}/g, "(?<index>\\d+)")
            .replace(/\\\{folderName\\\}/g, "(?<folderName>.*?)")
            .replace(/\\\{fileName\\\}/g, "(?<fileName>.*?)");

        return new RegExp("^" + reSrc + "\\." + escapeRegExp(ext) + "$");
    }

    /** Render filename without extension using the user template. */
    renderFileStem(template, folderName, fileName, idxOrNull) {
        const safeFolder = sanitizeFilePart(folderName);
        const safeFile = sanitizeFilePart(fileName);

        let t = (template || "").trim();
        if (!t) t = DEFAULT_SETTINGS.filenameTemplate;

        let stem = t
            .replace(/\{folderName\}/g, safeFolder)
            .replace(/\{fileName\}/g, safeFile);

        if (stem.includes("{index}")) {
            const idx = (typeof idxOrNull === "number") ? idxOrNull : 0;
            stem = stem.replace(/\{index\}/g, String(idx));
        }

        return ensureNonEmptyStem(sanitizeFilePart(stem));
    }

    async nextIndex(folder, template, ext, folderName, fileName) {
        const re = this.buildIndexRegex(template, ext);

        const t = (template || "");
        const constrainByFileName = t.includes("{fileName}") && t.includes("{folderName}");

        const safeFolderName = sanitizeFilePart(folderName || "");
        const safeFileName = sanitizeFilePart(fileName || "");

        let max = -1;

        for (const child of folder.children) {
            if (!(child instanceof obsidian.TFile)) continue;

            const m = child.name.match(re);
            if (!m) continue;

            if (constrainByFileName) {
                // Compare against what would be rendered into the filename (sanitized parts).
                const gFolder = m.groups?.folderName ?? "";
                const gFile = m.groups?.fileName ?? "";
                if (gFolder !== safeFolderName || gFile !== safeFileName) continue;
            }

            const n = Number.parseInt(m.groups?.index ?? "", 10);
            if (!Number.isNaN(n)) max = Math.max(max, n);
        }

        return max + 1; // starts at 0 when none exist

    }

    async uniquePathInFolder(folderPath, desiredName) {
        const normalizedFolder = obsidian.normalizePath(folderPath);
        const ext = desiredName.includes(".") ? desiredName.split(".").pop() : "";
        const stem = ext ? desiredName.slice(0, -(ext.length + 1)) : desiredName;

        let candidate = desiredName;
        let i = 1;
        while (this.app.vault.getAbstractFileByPath(obsidian.normalizePath(`${normalizedFolder}/${candidate}`)) && i < 10000) {
            candidate = ext ? `${stem} ${i}.${ext}` : `${stem} ${i}`;
            i += 1;
        }
        return obsidian.normalizePath(`${normalizedFolder}/${candidate}`);
    }

    buildLink(note, imageFile) {
        if (this.settings.insertAsWikiEmbed) {
            return `![[${imageFile.path}]]`;
        }
        const rel = this.app.metadataCache.fileToLinktext(imageFile, note.path, true);
        return `![](${rel})`;
    }

    async saveImageAndInsert(editor, fileBlob) {
        const note = this.getActiveNote();
        if (!note) {
            new obsidian.Notice("No active note to paste into.");
            return;
        }

        const folderName = this.getFolderNameFromNote(note);
        const noteFileName = sanitizeFilePart(note.basename);

        const targetFolder = await this.getTargetFolder(note);
        const ext = this.getImageExtension(fileBlob.type);

        const template = this.settings.filenameTemplate;
        const hasIndex = this.templateHasIndex(template);

        const data = await fileBlob.arrayBuffer();
        let created;

        if (hasIndex) {
            let idx = await this.nextIndex(targetFolder, template, ext, folderName, noteFileName);
            let attempts = 0;

            while (attempts < 10000) {
                const stem = this.renderFileStem(template, folderName, noteFileName, idx);
                const fullPath = obsidian.normalizePath(`${targetFolder.path}/${stem}.${ext}`);

                if (this.app.vault.getAbstractFileByPath(fullPath)) {
                    idx += 1;
                    attempts += 1;
                    continue;
                }

                try {
                    created = await this.app.vault.createBinary(fullPath, data);
                    break;
                } catch (e) {
                    if (isFileAlreadyExistsError(e)) {
                        idx += 1;
                        attempts += 1;
                        continue;
                    }
                    throw e;
                }
            }

            if (!created) {
                throw new Error("Failed to create uniquely indexed attachment after many attempts.");
            }
        } else {
            const stem = this.renderFileStem(template, folderName, noteFileName, null);
            const desired = `${stem}.${ext}`;
            const fullPath = await this.uniquePathInFolder(targetFolder.path, desired);
            created = await this.app.vault.createBinary(fullPath, data);
        }

        const link = this.buildLink(note, created);
        editor.replaceSelection(link);

        new obsidian.Notice(`Saved image: ${created.name}`);
    }

    async handlePaste(evt, editor) {
        if (!editor) return;
        const items = evt.clipboardData?.items;
        if (!items || items.length === 0) return;

        const imageItem = Array.from(items).find((it) => it.type.startsWith("image/"));
        if (!imageItem) return;

        evt.preventDefault();

        const blob = imageItem.getAsFile();
        if (!blob) return;

        try {
            await this.saveImageAndInsert(editor, blob);
        } catch (e) {
            console.error(e);
            new obsidian.Notice(`Paste failed: ${getErrorMessage(e)}`);
        }
    }

    async handleDrop(evt, editor) {
        if (!editor) return;
        const files = evt.dataTransfer?.files;
        if (!files || files.length === 0) return;

        const imageFile = Array.from(files).find((f) => f.type.startsWith("image/"));
        if (!imageFile) return;

        evt.preventDefault();

        try {
            await this.saveImageAndInsert(editor, imageFile);
        } catch (e) {
            console.error(e);
            new obsidian.Notice(`Drop failed: ${getErrorMessage(e)}`);
        }
    }
}

class FoldernameImageSettingTab extends obsidian.PluginSettingTab {
    constructor(app, plugin) {
        super(app, plugin);
        this.plugin = plugin;
    }

    display() {
        const { containerEl } = this;
        containerEl.empty();
        containerEl.createEl("h2", { text: "Foldername Image Auto-Name" });

        new obsidian.Setting(containerEl)
            .setName("Save location")
            .setDesc("Where to store pasted images.")
            .addDropdown((dd) => {
                dd.addOption("same-folder", "Same folder as note");
                dd.addOption("custom-folder", "Custom folder (vault root path)");
                dd.setValue(this.plugin.settings.mode);
                dd.onChange(async (value) => {
                    this.plugin.settings.mode = VALID_MODES.has(value) ? value : DEFAULT_SETTINGS.mode;
                    await this.plugin.saveSettings();
                    this.display();
                });
            });

        if (this.plugin.settings.mode === "custom-folder") {
            new obsidian.Setting(containerEl)
                .setName("Custom folder path")
                .setDesc('Example: "Attachments" or "Assets/Images"')
                .addText((t) => {
                    t.setPlaceholder("Attachments");
                    t.setValue(this.plugin.settings.customFolder);
                    t.onChange(async (value) => {
                        this.plugin.settings.customFolder = normalizeCustomFolderPath(value);
                        await this.plugin.saveSettings();
                    });
                });
        }

        new obsidian.Setting(containerEl)
            .setName("Filename template")
            .setDesc(
                'Filename (without extension). Placeholders: {index}, {folderName}, {fileName}. ' +
                'Default: "{folderName}-{fileName}-{index}". ' +
                'If {index} is removed, Obsidian-style name collision handling is used (adds " 1", " 2"...).'
            )
            .addText((t) => {
                t.setPlaceholder("{folderName}-{fileName}-{index}");
                t.setValue(this.plugin.settings.filenameTemplate);
                t.onChange(async (value) => {
                    this.plugin.settings.filenameTemplate = normalizeTemplate(value);
                    await this.plugin.saveSettings();
                });
            });

        new obsidian.Setting(containerEl)
            .setName("Insert as wiki embed")
            .setDesc("If enabled: ![[path/to/image.png]]. If disabled: ![](relative/path.png)")
            .addToggle((tg) => {
                tg.setValue(this.plugin.settings.insertAsWikiEmbed);
                tg.onChange(async (value) => {
                    this.plugin.settings.insertAsWikiEmbed = value;
                    await this.plugin.saveSettings();
                });
            });
    }
}

/** Helpers */
function sanitizeFilePart(s) {
    return (s ?? "")
        .replace(/[\\/:*?"<>|]/g, "")
        .replace(/\s+/g, " ")
        .trim();
}

function ensureNonEmptyStem(stem) {
    return stem && stem.length > 0 ? stem : DEFAULT_STEM_FALLBACK;
}

function normalizeTemplate(value) {
    const normalized = (value ?? "").trim();
    return normalized.length > 0 ? normalized : DEFAULT_SETTINGS.filenameTemplate;
}

function normalizeCustomFolderPath(value) {
    const raw = String(value ?? "").trim();
    const withoutEdges = raw.replace(/^\/+|\/+$/g, "");
    return withoutEdges.length > 0 ? obsidian.normalizePath(withoutEdges) : DEFAULT_SETTINGS.customFolder;
}

function normalizeSettings(rawSettings) {
    const incoming = rawSettings && typeof rawSettings === "object" ? rawSettings : {};
    const mode = VALID_MODES.has(incoming.mode) ? incoming.mode : DEFAULT_SETTINGS.mode;
    const customFolder = normalizeCustomFolderPath(incoming.customFolder);
    const filenameTemplate = normalizeTemplate(incoming.filenameTemplate);
    const insertAsWikiEmbed = typeof incoming.insertAsWikiEmbed === "boolean"
        ? incoming.insertAsWikiEmbed
        : DEFAULT_SETTINGS.insertAsWikiEmbed;

    return {
        mode,
        customFolder,
        filenameTemplate,
        insertAsWikiEmbed
    };
}

function escapeRegExp(s) {
    return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function isFileAlreadyExistsError(error) {
    const message = getErrorMessage(error).toLowerCase();
    return message.includes("already exists") || message.includes("exist");
}

function getErrorMessage(error) {
    if (error instanceof Error && error.message) return error.message;
    return String(error ?? "Unknown error");
}

module.exports = FoldernameImageAutoNamePlugin;
module.exports.DEFAULT_SETTINGS = DEFAULT_SETTINGS;
module.exports.__test = {
    sanitizeFilePart,
    ensureNonEmptyStem,
    normalizeTemplate,
    normalizeCustomFolderPath,
    normalizeSettings,
    escapeRegExp,
    isFileAlreadyExistsError,
    getErrorMessage
};
