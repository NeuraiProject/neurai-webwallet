// jsdom lacks TextEncoder and TextDecoder, which every browser has and which
// the wallet libraries use as they load. Node's own implement the same API.
const { TextDecoder, TextEncoder } = require("node:util");

if (typeof globalThis.TextEncoder === "undefined") globalThis.TextEncoder = TextEncoder;
if (typeof globalThis.TextDecoder === "undefined") globalThis.TextDecoder = TextDecoder;
