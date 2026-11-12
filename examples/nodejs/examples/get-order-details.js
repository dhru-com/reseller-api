const { callApi, printApiResult, configuredPollingCapability } = require("../helpers");

async function main() {
    const ids = (process.env.DHRU_ORDER_UUID || "").split(",").map((value) => value.trim());
    if (!ids.length || ids.length > 1000 || new Set(ids).size !== ids.length
        || ids.some((id) => !/^[A-Za-z0-9][A-Za-z0-9_-]{0,99}$/.test(id))) {
        throw new Error("Set DHRU_ORDER_UUID to 1-1000 unique order IDs, separated by commas.");
    }
    const cap = configuredPollingCapability();
    if (ids.length > cap.max_items) throw new Error("The lookup exceeds this workspace's advertised batch size.");
    let result;
    if (ids.length === 1) {
        result = await callApi(`/order?${new URLSearchParams({ order_uuid: ids[0] })}`);
    } else {
        const body = { schema: 1, lookup: "order_uuid", ids };
        if (Buffer.byteLength(JSON.stringify(body), "utf8") > cap.max_body_bytes) {
            throw new Error("The lookup exceeds this workspace's advertised body size.");
        }
        result = await callApi("/order_query", "POST", {}, body);
    }
    // HTTP200/state unavailable is not a supplier rejection or permission to repurchase.
    if (!printApiResult(result)) process.exitCode = 1;
}
main().catch((error) => { console.error(error.message); process.exitCode = 1; });
