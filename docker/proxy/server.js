import { readFileSync } from "node:fs";
import { createGateway } from "./gateway.js";

function endpoint(network) {
  const setting = network.toUpperCase() + "_WSS";
  let url;
  try { url = new URL(process.env[setting]); } catch { throw new Error("Invalid " + setting); }
  if (url.protocol !== "wss:" || url.username || url.password || url.search || url.hash) {
    throw new Error(setting + " must be a WSS URL without credentials, queries or fragments");
  }
  const token = readFileSync("/run/secrets/" + network + "_token", "utf8").trim();
  if (!/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(token)) throw new Error("Invalid " + network + " token");
  return {network, url, token};
}

const origin = process.env.PUBLIC_ORIGIN;
let parsed;
try { parsed = new URL(origin); } catch { throw new Error("Invalid PUBLIC_ORIGIN"); }
const local = parsed.protocol === "http:" && ["localhost", "127.0.0.1"].includes(parsed.hostname);
if (parsed.origin !== origin || (parsed.protocol !== "https:" && !local)) {
  throw new Error("Use an HTTPS origin or local HTTP origin, without path or trailing slash");
}

const routes = new Map(["mainnet", "testnet"].map(network => ["/ws/" + network, endpoint(network)]));
const gateway = createGateway(origin, routes);
gateway.server.listen(9000, "0.0.0.0");
process.once("SIGTERM", gateway.close);
process.once("SIGINT", gateway.close);
