/**
 * @jest-environment jsdom
 * @jest-environment-options {"url":"https://wallet.example:8443/"}
 */
test("the Compose build connects to the page origin without browser credentials", async () => {
  const previous = process.env.NEURAI_WSS_PROXY;
  const native = window.WebSocket;
  const attempted = jest.fn(() => { throw new Error("offline"); });
  try {
    process.env.NEURAI_WSS_PROXY = "1";
    window.WebSocket = attempted as unknown as typeof WebSocket;
    const {serviceUrl, serviceAccess} = require("@/connection/service");
    const {WalletSocket} = require("@/connection/wss");
    expect(serviceUrl("xna-legacy")).toBe("wss://wallet.example:8443/ws/mainnet");
    const url = "wss://wallet.example:8443/ws/testnet";
    expect(serviceUrl("xna-pq-strict-test")).toBe(url);
    sessionStorage.setItem("wallet_access:" + url, "old-session");
    expect(serviceAccess("xna-legacy-test")).toBe("");
    const client = new WalletSocket("xna-ecdsa-test", {changed: jest.fn(), disconnected: jest.fn()});
    await expect(client.connect("ignored")).rejects.toThrow("Wallet gateway unavailable");
    expect(attempted).toHaveBeenCalledWith(url, ["wss"]);
  } finally {
    if (previous === undefined) delete process.env.NEURAI_WSS_PROXY;
    else process.env.NEURAI_WSS_PROXY = previous;
    window.WebSocket = native;
    sessionStorage.clear();
  }
});
