// What other packages may import (the API's tests start a real mock vendor in-process)
export { createVendorApp, MAX_PAGE_SIZE, type VendorAppDeps } from "./app.js";
export { ResponseStore } from "./store.js";
export { LiveFeed } from "./live-feed.js";
