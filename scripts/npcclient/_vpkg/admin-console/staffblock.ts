// nc/staffblock — draws what a staff block was set to: text above it
// (clientR.text) and an image over it (clientR.image, drawn imageW x imageH).
// An unset block, and one set to an animation, is drawn by its skeleton alone.
//
// The image is one still particle that follows the block. A particle takes any
// image at any size, is drawn in the world with the NPCs, and draws nothing
// until its image has arrived. An RML <img> fails for good if its file is not
// downloaded yet, and a skeleton sprite cannot change size.

interface BlockView {
    doc?: RmlDocument;
    text?: RmlElement;
    shownText: string;
    image: string;              // "path|width|height" of the emitter below, or ""
    emitter?: ParticleEmitter;
    renewIn: number;            // seconds before a dead emitter may be replaced
}

const blockViews = new Map<number, BlockView>();
const IMAGE_LIFE_SECONDS = 600;

// Braces and "[" too: RmlUi reads {{...}} as a data binding and [[key]] as a
// translation, and an unpaired {{ or }} drops the whole string.
function escapeBlockText(text: string): string {
    return text.replace(/[&<>{}[]/g, ch => "&#" + ch.charCodeAt(0) + ";");
}

function onLoad(npc: NetworkedNpc): void {
    const id = npc.npcId;
    const old = blockViews.get(id);
    old?.doc?.close();
    old?.emitter?.kill();
    const view: BlockView = { shownText: "", image: "", renewIn: 0 };
    blockViews.set(id, view);
    rml.loadDocument("_vpkg/admin-console/staffblock.rml").then(doc => {
        if (blockViews.get(id) !== view) { doc.close(); return; }
        view.doc = doc;
        view.text = doc.getElementById("staffBlockText") || undefined;
        doc.show();
    }).catch(error => console.warn("[staffblock] " + error));
}

function updateBlockImage(npc: NetworkedNpc, view: BlockView): void {
    const path = typeof npc.clientR.image === "string" ? npc.clientR.image : "";
    const size = (value: unknown): number => typeof value === "number" && value > 0 && value <= 2048 ? value : 32;
    const width = size(npc.clientR.imageW), height = size(npc.clientR.imageH);
    const wanted = path ? path + "|" + width + "|" + height : "";
    if (wanted !== view.image) {
        view.emitter?.kill();
        view.emitter = undefined;
        view.image = wanted;
        view.renewIn = 0;
    }
    if (!wanted || view.emitter?.alive) return;
    // The particle's life ran out, or the client had no room for another emitter.
    // ponytail: one retry a second, so a full emitter budget cannot become a spawn per frame.
    view.renewIn -= typeof time !== "undefined" ? Math.max(0, time.dt) : 1;
    if (view.renewIn > 0) return;
    view.renewIn = 1;
    view.emitter = particles.spawn({
        texture: path, size: width, sizeY: height, life: IMAGE_LIFE_SECONDS, count: 1, speed: 0,
        alpha: 1, alphaEnd: 1, follow: { npc: npc.npcId }, layer: "above",
    });
}

function onUpdate(npc: NetworkedNpc): void {
    const view = blockViews.get(npc.npcId);
    if (!view) return;
    updateBlockImage(npc, view);
    const el = view.text;
    if (!el) return;

    const text = typeof npc.clientR.text === "string" ? npc.clientR.text : "";
    if (text !== view.shownText) {
        view.shownText = text;
        el.innerRML = "<span>" + escapeBlockText(text) + "</span>";
    }
    // Above the block, or above its image when that is taller.
    const imageH = view.image && typeof npc.clientR.imageH === "number" ? npc.clientR.imageH : 0;
    const above = worldToScreen(npc.renderX, npc.renderY - Math.max(20, imageH / 2 + 4));
    const left = Math.round(above.x - el.offsetWidth / 2), top = Math.round(above.y - el.offsetHeight);
    const textOn = text !== "" && el.offsetWidth > 0 && left + el.offsetWidth > 0 && left < getScreenWidth()
        && above.y > 0 && top < getScreenHeight();
    if (textOn) {
        el.setProperty("left", left + "px");
        el.setProperty("top", top + "px");
    }
    el.setProperty("visibility", textOn ? "visible" : "hidden");
}

function onUnload(npc: NetworkedNpc): void {
    const view = blockViews.get(npc.npcId);
    view?.doc?.close();
    view?.emitter?.kill();
    blockViews.delete(npc.npcId);
}
