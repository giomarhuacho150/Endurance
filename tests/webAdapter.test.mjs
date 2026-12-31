import assert from "node:assert/strict";
import test from "node:test";
import { subscribeListenerStatus } from "../src/lib/session.ts";
import { api } from "../src/lib/tauri.ts";
import { isTauriRuntime } from "../src/lib/webAdapter.ts";

test("web adapter handles a browser window without Tauri internals", async () => {
    const previousWindow = globalThis.window;
    try {
        globalThis.window = {};
        assert.equal(isTauriRuntime(), false);
        const status = await api.getListenerStatus();
        assert.equal(status.state, "stopped");
        const unsubscribe = await subscribeListenerStatus(() => assert.fail("web listener must stay idle"));
        unsubscribe();
    } finally {
        if (previousWindow === undefined) delete globalThis.window;
        else globalThis.window = previousWindow;
    }
});
