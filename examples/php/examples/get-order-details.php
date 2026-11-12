<?php

declare(strict_types=1);
require_once __DIR__ . '/../helpers.php';

$ids = array_map('trim', explode(',', (string)getenv('DHRU_ORDER_UUID')));
if ($ids === [] || count($ids) > 1000 || count(array_unique($ids)) !== count($ids)
    || array_filter($ids, static fn($id) => preg_match('/\A[A-Za-z0-9][A-Za-z0-9_-]{0,99}\z/D', $id) !== 1)) {
    throw new RuntimeException('Set DHRU_ORDER_UUID to 1-1000 unique order IDs, separated by commas.');
}
$cap = configuredPollingCapability();
if (count($ids) > $cap['max_items']) throw new RuntimeException("The lookup exceeds this workspace's advertised batch size.");
if (count($ids) === 1) {
    $result = callApi('/order?' . http_build_query(['order_uuid' => $ids[0]]));
} else {
    $body = ['schema' => 1, 'lookup' => 'order_uuid', 'ids' => $ids];
    if (strlen(json_encode($body, JSON_THROW_ON_ERROR)) > $cap['max_body_bytes']) {
        throw new RuntimeException("The lookup exceeds this workspace's advertised body size.");
    }
    $result = callApi('/order_query', 'POST', [], $body);
}
// HTTP200/state unavailable is not a supplier rejection or permission to repurchase.
exit(printApiResult($result) ? 0 : 1);
