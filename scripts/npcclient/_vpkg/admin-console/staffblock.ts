// nc/staffblock — draws what a staff block was set to: text above it
// (clientR.text) or an image over it (clientR.image). An unset block, and one
// set to an animation, is drawn by its skeleton alone.

interface BlockView {
    doc?: RmlDocument;
    text?: RmlElement;
    image?: RmlElement;
    shownText: string;
    shownImage: string;
}

const blockViews = new Map<number, BlockView>();

function escapeBlockText(text: string): string {
    return text.replace(/&/g, "&#38;").replace(/</g, "&#60;").replace(/>/g, "&#62;");
}

function onLoad(npc: NetworkedNpc): void {
    const id = npc.npcId;
    blockViews.get(id)?.doc?.close();
    const view: BlockView = { shownText: "", shownImage: "" };
    blockViews.set(id, view);
    rml.loadDocument("_vpkg/admin-console/staffblock.rml").then(doc => {
        if (blockViews.get(id) !== view) { doc.close(); return; }
        view.doc = doc;
        view.text = doc.getElementById("staffBlockText") || undefined;
        view.image = doc.getElementById("staffBlockImage") || undefined;
        doc.show();
    }).catch(error => console.warn("[staffblock] " + error));
}

function onUpdate(npc: NetworkedNpc): void {
    const view = blockViews.get(npc.npcId);
    if (!view || !view.text || !view.image) return;

    const text = typeof npc.clientR.text === "string" ? npc.clientR.text : "";
    if (text !== view.shownText) {
        view.shownText = text;
        view.text.innerRML = "<span>" + escapeBlockText(text) + "</span>";
    }
    const image = typeof npc.clientR.image === "string" ? npc.clientR.image : "";
    if (image !== view.shownImage) {
        view.shownImage = image;
        if (image) view.image.setAttribute("src", "/" + image);
    }

    const el = view.text;
    const above = worldToScreen(npc.renderX, npc.renderY - 20);
    const left = Math.round(above.x - el.offsetWidth / 2), top = Math.round(above.y - el.offsetHeight);
    const textOn = text !== "" && el.offsetWidth > 0 && left + el.offsetWidth > 0 && left < getScreenWidth()
        && above.y > 0 && top < getScreenHeight();
    if (textOn) {
        el.setProperty("left", left + "px");
        el.setProperty("top", top + "px");
    }
    el.setProperty("visibility", textOn ? "visible" : "hidden");

    const corner = worldToScreen(npc.renderX - 16, npc.renderY - 16);
    const far = worldToScreen(npc.renderX + 16, npc.renderY + 16);
    const width = Math.round(far.x - corner.x), height = Math.round(far.y - corner.y);
    const imageOn = image !== "" && width > 0 && corner.x + width > 0 && corner.y + height > 0
        && corner.x < getScreenWidth() && corner.y < getScreenHeight();
    if (imageOn) {
        view.image.setProperty("left", Math.round(corner.x) + "px");
        view.image.setProperty("top", Math.round(corner.y) + "px");
        view.image.setProperty("width", width + "px");
        view.image.setProperty("height", height + "px");
    }
    view.image.setProperty("visibility", imageOn ? "visible" : "hidden");
}

function onUnload(npc: NetworkedNpc): void {
    blockViews.get(npc.npcId)?.doc?.close();
    blockViews.delete(npc.npcId);
}
