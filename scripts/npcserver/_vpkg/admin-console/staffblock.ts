// ns/staffblock — the server half of a staff block. It only reports a grab;
// every rule lives in the admin console's root script (onStaffBlockGrab).
//
// A grab is a touch from a collider tagged "grab", which a player's rig
// switches on for a moment when they press the grab key.

function onLoad(): void {
    npc.onColliderTouch("body", "grab", (touch: ColliderTouch): void => {
        if (touch.otherKind !== "player") return;
        const said = touch.other.clientR.chat;
        notifyServer("onStaffBlockGrab", npc.npcId, touch.other.username, typeof said === "string" ? said : "");
    });
}
