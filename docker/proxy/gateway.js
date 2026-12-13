import { createServer } from "node:http";
import { isIP } from "node:net";
import { WebSocket, WebSocketServer } from "ws";

const RPC = new Set([
  "getblockchaininfo", "getblockcount", "getblockhash", "getblockheader", "getbestblockhash",
  "getblock", "getspentinfo", "getrawmempool", "decoderawtransaction", "getprivacypoolinfo",
  "getprivacypoolupdates", "getprivacypoolchunks", "getprivacypoolchunk", "getsilentpaymentindexinfo",
  "getsilentpaymenttweaks", "getsilentpaymenttweaksrange", "getchannelmessages", "getaddressbalance",
  "getaddressdeltas", "getaddressutxos", "getaddressmempool", "getrawtransaction", "gettxout",
  "estimatesmartfee", "getassetdata", "listassets", "listassetbalancesbyaddress", "listaddressesbyasset",
  "checkaddresstag", "listtagsforaddress", "listaddressesfortag", "checkaddressrestriction",
  "checkglobalrestriction", "getverifierstring", "isvalidverifierstring", "listdepinaddresses",
  "listdepinholders", "checkdepinvalidity", "validateaddress", "getpubkey", "testmempoolaccept",
  "getnetworkinfo",
]);

const METHODS = new Set([
  "ping", "address.subscribe.bulk", "tx.broadcast", "depin.ancestor_recipients", "depin.msg_info",
  "depin.pool_stats", "depin.mcp_status", "depin.challenge", "depin.receive_msg", "depin.receive_seq",
  "depin.submit_msg", "depin.sections", "depin.clear_msg", "depin.kem_keys",
]);

function allowed(frame, network, first) {
  if (!Number.isSafeInteger(frame?.id)) return false;
  const { method, params } = frame;
  if (first) return method === "hello" && params?.protocol === "wss/2" && params.network === network;
  if (method === "rpc.call") return RPC.has(params?.method) && Array.isArray(params.params);
  return METHODS.has(method);
}

function reject(socket, status) {
  socket.end("HTTP/1.1 " + status + "\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");
}

// One upstream per browser socket. Inspect the envelope only. Forward the
// original UTF-8 bytes so exact numbers and signed DePIN messages survive.
function bridge(client, route, stats) {
  let upstream;
  let stopped = false;
  let allowance = 100;
  let last = performance.now();
  const timeout = setTimeout(() => stop(1008), 10_000);

  function stop(code) {
    if (stopped) return;
    stopped = true;
    clearTimeout(timeout);
    if (upstream) upstream.terminate();
    // Never mirror a service close reason, HTTP error body or authentication header.
    if (client.readyState === WebSocket.OPEN) {
      client.resume();
      client.close(code);
    }
  }

  function forward(destination, bytes, binary) {
    if (stopped) return;
    if (binary || destination.readyState !== WebSocket.OPEN) return stop(1011);
    if (destination.bufferedAmount + bytes.length > 32 * 1024 * 1024) return stop(1013);
    destination.send(bytes, {binary: false}, error => { if (error) stop(1011); });
  }

  client.on("error", () => stop(1011));
  client.on("close", () => stop(1000));
  client.on("message", (bytes, binary) => {
    if (stopped) return;
    const now = performance.now();
    allowance = Math.min(100, allowance + (now - last) * 0.03);
    last = now;
    // 30 small messages per second, with extra cost for large signed requests.
    allowance -= Math.max(1, Math.ceil(bytes.length / 32768));
    if (allowance < 0) {
      stats.limited++;
      return stop(1013);
    }
    try {
      if (binary || !allowed(JSON.parse(bytes.toString()), route.network, !upstream)) return stop(1008);
      if (upstream) return forward(upstream, bytes, false);

      client.pause();
      upstream = new WebSocket(route.url, ["wss", "auth." + route.token], {
        followRedirects: false, handshakeTimeout: 8000, perMessageDeflate: false,
        maxPayload: 16 * 1024 * 1024,
      });
      upstream.on("error", () => { stats.upstreamErrors++; stop(1011); });
      upstream.on("close", () => stop(1011));
      upstream.on("message", (payload, isBinary) => forward(client, payload, isBinary));
      upstream.on("open", () => {
        if (stopped || upstream.protocol !== "wss") return stop(1011);
        clearTimeout(timeout);
        forward(upstream, bytes, false);
        client.resume();
      });
    } catch {
      stop(1008);
    }
  });
}

export function createGateway(origin, routes) {
  const authority = new URL(origin).host;
  const stats = {active: 0, accepted: 0, refused: 0, limited: 0, upstreamErrors: 0};
  const peers = new Map();
  const clients = new WebSocketServer({noServer: true, maxPayload: 512 * 1024, perMessageDeflate: false});
  const server = createServer((req, res) => {
    if (req.url === "/healthz" && req.socket.remoteAddress === "127.0.0.1") {
      res.writeHead(200, {"Content-Type": "application/json", "Cache-Control": "no-store"});
      res.end(JSON.stringify(stats));
    } else res.writeHead(404).end();
  });
  server.on("upgrade", (req, socket, head) => {
    const route = routes.get(req.url);
    // Only the private Nginx hop reaches this port. It replaces X-Real-IP
    // and drops cookies, forwarded headers and client authentication.
    const ip = req.headers["x-real-ip"];
    if (!route || req.headers.origin !== origin || req.headers.host !== authority ||
        req.headers["sec-websocket-protocol"] !== "wss" || !isIP(ip)) {
      stats.refused++;
      return reject(socket, "403 Forbidden");
    }
    if ((peers.get(ip) || 0) >= 8 || stats.active >= 500) {
      stats.limited++;
      return reject(socket, "429 Too Many Requests");
    }
    clients.handleUpgrade(req, socket, head, client => {
      peers.set(ip, (peers.get(ip) || 0) + 1);
      stats.active++;
      stats.accepted++;
      client.once("close", () => {
        stats.active--;
        const remaining = peers.get(ip) - 1;
        if (remaining) peers.set(ip, remaining);
        else peers.delete(ip);
      });
      bridge(client, route, stats);
    });
  });
  return {server, close() {
    for (const client of clients.clients) client.terminate();
    clients.close();
    server.close();
  }};
}
