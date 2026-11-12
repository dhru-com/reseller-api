const config = require("./config");

/**
 * Perform an HTTP request using Node.js built-in fetch.
 *
 * @param {string} path - Path relative to the configured API base URL.
 * @param {string} method - HTTP method (e.g., GET, POST, PUT, DELETE).
 * @param {Object} headers - Optional additional headers.
 * @param {Object} body - Optional request body for POST/PUT requests.
 * @returns {Promise<Object>} Contains HTTP status code and response data.
 */
async function callApi(path, method = "GET", headers = {}, body = null) {
    if (typeof path !== "string"
        || !path.startsWith("/")
        || path.startsWith("//")
        || path.includes("://")
        || path.includes("..")) {
        throw new Error("API paths must be root-relative and remain below the configured base URL.");
    }

    const baseUrl = new URL(`${config.BASE_URL}/`);
    const url = new URL(path.slice(1), baseUrl);
    const basePath = baseUrl.pathname.endsWith("/") ? baseUrl.pathname : `${baseUrl.pathname}/`;
    if (url.origin !== baseUrl.origin || !url.pathname.startsWith(basePath)) {
        throw new Error("The API path resolved outside the configured base URL.");
    }

    method = method.toUpperCase();
    const placement = method === "POST" && url.pathname.endsWith("/order");
    const statusRead = url.pathname.endsWith("/order_query") || (method === "GET" && url.pathname.endsWith("/order"));
    const timeoutSeconds = config.TIMEOUT_SECONDS || (placement ? 300 : 30);
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), timeoutSeconds * 1000);

    try {
        const commonHeaders = {
            Accept: "application/json",
            Authorization: `Bearer ${config.BEARER_TOKEN}`,
            ...(body !== null ? { "Content-Type": "application/json" } : {}),
        };

        const response = await fetch(url, {
            method,
            headers: { ...commonHeaders, ...headers },
            body: body === null ? undefined : JSON.stringify(body),
            signal: controller.signal,
            redirect: "error",
        });

        const text = await response.text();
        if (statusRead && Buffer.byteLength(text, "utf8") > 8_388_608) {
            throw new Error("Status response exceeded 8 MiB; use a smaller lookup batch.");
        }
        let data;
        try {
            data = JSON.parse(text);
        } catch (error) {
            throw new Error(`The API returned invalid JSON (HTTP ${response.status}).`, { cause: error });
        }

        return {
            http_code: response.status,
            response: data,
            retry_after: response.headers.get("retry-after"),
        };
    } catch (error) {
        if (error.name === "AbortError") {
            if (placement) {
                throw new Error(
                    "The order request timed out. Its outcome is unknown; verify the order before retrying."
                );
            }
            throw new Error(`The API request timed out after ${timeoutSeconds} seconds.`);
        }
        if (placement) {
            throw new Error(
                `The order transport or response failed and its outcome is unknown; verify the order before retrying. Detail: ${error.message}`,
                { cause: error }
            );
        }
        throw error;
    } finally {
        clearTimeout(timeout);
    }
}

function printApiResult(result) {
    console.log(`HTTP Code: ${result.http_code}`);
    console.log(JSON.stringify(result.response, null, 2));

    if ([429, 503].includes(result.http_code) && result.retry_after) {
        console.log(`Retry-After: ${result.retry_after}`);
    }
    return apiSucceeded(result);
}

function apiSucceeded(result) {
    const apiCode = Number(result.response?.code);
    return result.http_code >= 200
        && result.http_code < 300
        && result.response?.status === "success"
        && Number.isFinite(apiCode)
        && apiCode >= 200
        && apiCode < 300;
}

// Discover once and cache in a long-running client; do not call /account for every poll.
async function requirePollingCapability() {
    const result = await callApi("/account");
    if (!apiSucceeded(result)) throw new Error(`Account capability discovery failed (HTTP ${result.http_code}).`);
    const cap = result.response?.data?.capabilities?.order_status;
    if (!cap || cap.version !== 1 || cap.mode !== "polling" || cap.path !== "order_query"
        || cap.lookup !== "order_uuid" || !Number.isInteger(cap.max_items) || cap.max_items < 1 || cap.max_items > 1000
        || !Number.isInteger(cap.max_body_bytes) || cap.max_body_bytes < 1 || cap.max_body_bytes > 262_144
        || !Number.isInteger(cap.max_response_bytes) || cap.max_response_bytes < 1 || cap.max_response_bytes > 8_388_608
        || cap.unavailable_state !== "unavailable") {
        throw new Error("This workspace does not advertise supported order_status polling. Use its callback workflow; do not resend the order.");
    }
    return cap;
}

// Setup-confirmed version1 limits; no account or catalogue request on the polling path.
function configuredPollingCapability() {
    if (!config.STATUS_POLLING_READY) {
        throw new Error("Run Account once at setup, verify order_status version1 and its limits for this base URL, then configure DHRU_STATUS_POLLING_READY=1. Status reads never call Account automatically.");
    }
    return { max_items:1000, max_body_bytes:262144 };
}
module.exports = { callApi, printApiResult, requirePollingCapability, configuredPollingCapability };
