import { isTestnetChain } from "../buildTarget";

const CONFIG = "rpc_config";
const SESSION = "rpc_connection";
export type RpcConfig = { url: string; username: string; password: string };

export function defaultRpcUrl(network: string) {
  return isTestnetChain(network) ? "https://rpc-testnet.neurai.org/rpc" : "https://rpc-main.neurai.org/rpc";
}

function parseConfig(value: unknown): RpcConfig {
  const config = value as Partial<RpcConfig> | null;
  let url: URL;
  try {
    if (typeof config?.url !== "string") throw new Error();
    url = new URL(config.url.trim());
  } catch {
    throw new Error("Enter a full RPC URL or restore the default connection.");
  }
  if (url.username || url.password || url.hash) {
    throw new Error("Remove credentials and fragments from the URL. Use the separate sign-in fields.");
  }
  const local = ["localhost", "127.0.0.1"].includes(url.hostname);
  if (url.protocol !== "https:" && !(local && url.protocol === "http:")) {
    throw new Error("Use HTTPS for remote RPC servers. HTTP is allowed only on this device.");
  }
  const { username = "", password = "" } = config;
  if (typeof username !== "string" || typeof password !== "string") throw new Error("Invalid RPC credentials.");
  return { url: url.href, username, password };
}

function readJson(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    throw new Error("Cannot read the RPC settings. Re-enter the connection or restore defaults.");
  }
}

function savePrivateConfig(config: object) {
  // A missing session must never silently select the public node.
  const id = crypto.randomUUID();
  sessionStorage.setItem(SESSION, JSON.stringify({ ...config, id }));
  localStorage.setItem(CONFIG, JSON.stringify({ session: id }));
}

export function saveRpcConfig(input: RpcConfig | null) {
  if (!input) {
    localStorage.removeItem(CONFIG);
    sessionStorage.removeItem(SESSION);
    return;
  }
  const config = parseConfig(input);
  const endpoint = new URL(config.url);
  if (config.username || config.password || endpoint.search) {
    savePrivateConfig(config);
  } else {
    localStorage.setItem(CONFIG, JSON.stringify({ url: config.url }));
    sessionStorage.removeItem(SESSION);
  }
}

export function loadRpcConfig(): RpcConfig | null {
  const raw = localStorage.getItem(CONFIG);
  if (raw === null) return null;
  const stored = readJson(raw) as { session?: unknown } | null;
  if (stored?.session !== undefined) {
    const session = readJson(sessionStorage.getItem(SESSION) ?? "null") as { id?: unknown } | null;
    if (typeof stored.session !== "string" || stored.session !== session?.id) {
      throw new Error("Re-enter the private RPC connection for this tab or restore defaults.");
    }
    return parseConfig(session);
  }
  let config: RpcConfig;
  try {
    config = parseConfig(stored);
  } catch (error) {
    // Older versions also saved unsafe HTTP URLs and embedded credentials.
    // Remove them from persistent storage even though we reject the connection.
    if (stored && typeof stored === "object") savePrivateConfig(stored);
    throw error;
  }
  // Migrate older settings without ever printing the URL or credentials.
  if (config.username || config.password || new URL(config.url).search) saveRpcConfig(config);
  return config;
}
