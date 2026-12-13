import { isTestnetChain, WALLET_BUILD } from "../buildTarget";

// Set only in the Compose web image. Credentials never cross this boundary.
export const managedWss = process.env.NEURAI_WSS_PROXY === "1";

export function serviceUrl(network: string) {
  if (managedWss) {
    const protocol = location.protocol === "https:" ? "wss:" : "ws:";
    return protocol + "//" + location.host + (isTestnetChain(network) ? "/ws/testnet" : "/ws/mainnet");
  }
  return isTestnetChain(network)
    ? "wss://wallet-testnet-wss.neurai.org/push"
    : "wss://wallet-main-wss.neurai.org/push";
}

// Deployment IDs are public in a static build. Never put a private or mobile
// credential in these variables. Test credentials can be supplied per tab.
export function publicAccessId(network: string) {
  if (isTestnetChain(network)) {
    return WALLET_BUILD === "mainnet" ? "" : process.env.NEURAI_PUBLIC_WSS_TESTNET_TOKEN || "";
  }
  return WALLET_BUILD === "testnet" ? "" : process.env.NEURAI_PUBLIC_WSS_MAINNET_TOKEN || "";
}

const sessionKey = (network: string) => "wallet_access:" + serviceUrl(network);

export function serviceAccess(network: string) {
  if (managedWss) return "";
  return sessionStorage.getItem(sessionKey(network)) || publicAccessId(network);
}

export function saveAccess(network: string, value: string) {
  const token = value.trim();
  if (token && !validAccess(token)) throw new Error("Invalid WSS access token.");
  if (token) sessionStorage.setItem(sessionKey(network), token);
  else sessionStorage.removeItem(sessionKey(network));
}

export function validAccess(value: string) {
  // Sec-WebSocket-Protocol accepts HTTP tokens only.
  return /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(value);
}
