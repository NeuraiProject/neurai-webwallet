import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { WebSocket, WebSocketServer } from "ws";
import { createGateway } from "./gateway.js";

const origin = "https://wallet.example";
const host = "127.0.0.1";
const hello = network => JSON.stringify({id: 1, method: "hello", params: {network, protocol: "wss/2"}});

async function fixture(t) {
  const service = new WebSocketServer({host, port: 0});
  await once(service, "listening");
  const observed = [];
  service.on("connection", (peer, request) => {
    observed.push(request.headers);
    peer.on("message", data => peer.send(data, {binary: false}));
  });
  const url = "ws://" + host + ":" + service.address().port;
  const routes = new Map(["mainnet", "testnet"].map(network => [
    "/ws/" + network, {network, url, token: "fake-" + network},
  ]));
  const gateway = createGateway(origin, routes);
  gateway.server.listen(0, host);
  await once(gateway.server, "listening");
  t.after(() => {
    gateway.close();
    for (const peer of service.clients) peer.terminate();
    service.close();
  });
  const base = "ws://" + host + ":" + gateway.server.address().port;
  function connect(path = "/ws/mainnet", protocol = "wss", headers = {}) {
    return new WebSocket(base + path, protocol, {
      headers: {Host: "wallet.example", Origin: origin, "X-Real-IP": host, ...headers},
    });
  }
  return {connect, service, observed};
}

async function roundtrip(socket, text) {
  const reply = once(socket, "message");
  socket.send(text);
  const [data, binary] = await reply;
  assert.equal(binary, false);
  assert.equal(data.toString(), text);
}

for (const network of ["mainnet", "testnet"]) {
  test(network + " uses its own token upstream and relays exact text", async t => {
    const {connect, observed} = await fixture(t);
    const socket = connect("/ws/" + network, "wss", {Cookie: "private", Authorization: "private"});
    await once(socket, "open");
    assert.equal(socket.protocol, "wss");
    await roundtrip(socket, hello(network));
    assert.deepEqual(observed[0]["sec-websocket-protocol"].split(/, */), ["wss", "auth.fake-" + network]);
    assert.equal(observed[0].cookie, undefined);
    assert.equal(observed[0].authorization, undefined);
    await roundtrip(socket, '{"id":2,"method":"rpc.call","params":{"method":"getblockhash","params":[9007199254740993]}}');
    socket.close();
    await once(socket, "close");
  });
}

test("rejects foreign origin, host, route, extra protocols and missing IP before dialing", async t => {
  const {connect, observed} = await fixture(t);
  for (const args of [
    [undefined, undefined, {Origin: "https://other.example"}],
    [undefined, undefined, {Host: "other.example"}],
    ["/ws/testnet?url=other"], ["/ws/other"], [undefined, ["wss", "auth.fake"]],
    [undefined, undefined, {"X-Real-IP": ""}],
  ]) {
    await assert.rejects(once(connect(...args), "open"), /403/);
  }
  assert.equal(observed.length, 0);
});

test("enforces text, network and payload size before using a credential", async t => {
  const {connect, observed} = await fixture(t);
  for (const [data, expected] of [
    [hello("testnet"), 1008], ["{", 1008], [Buffer.from(hello("mainnet")), 1008],
    ["x".repeat(512 * 1024 + 1), 1009],
  ]) {
    const socket = connect();
    await once(socket, "open");
    socket.send(data);
    assert.equal((await once(socket, "close"))[0], expected);
  }
  assert.equal(observed.length, 0);
});

test("relays public Seldon history and denies private wallet and retired pool methods", async t => {
  const {connect} = await fixture(t);
  const rpc = (method, params = []) => JSON.stringify({id: 2, method: "rpc.call", params: {method, params}});
  for (const method of ["exportprivateauditkey", "importprivateviewkey", "privatesend", "getprivacypoolupdates"]) {
    const socket = connect("/ws/testnet");
    await once(socket, "open");
    await roundtrip(socket, hello("testnet"));
    await roundtrip(socket, rpc("getseldonstate", ["aa".repeat(32)]));
    await roundtrip(socket, rpc("getseldonupdates", [10, 4105]));
    socket.send(rpc(method));
    assert.equal((await once(socket, "close"))[0], 1008);
  }
});

test("denies unknown RPC methods and excessive message bursts", async t => {
  const {connect} = await fixture(t);
  for (const code of [1008, 1013]) {
    const socket = connect();
    await once(socket, "open");
    await roundtrip(socket, hello("mainnet"));
    if (code === 1008) socket.send('{"id":2,"method":"rpc.call","params":{"method":"unknown","params":[]}}');
    else for (let i = 0; i < 150; i++) socket.send('{"id":2,"method":"ping"}');
    assert.equal((await once(socket, "close"))[0], code);
  }
});

test("does not relay upstream close reasons", async t => {
  const {connect, service} = await fixture(t);
  const socket = connect();
  await once(socket, "open");
  await roundtrip(socket, hello("mainnet"));
  for (const peer of service.clients) peer.close(1008, "fake-mainnet");
  const [code, reason] = await once(socket, "close");
  assert.equal(code, 1011);
  assert.equal(reason.length, 0);
});

test("releases the per-IP connection allowance on disconnect", async t => {
  const {connect} = await fixture(t);
  const sockets = Array.from({length: 8}, () => connect());
  await Promise.all(sockets.map(socket => once(socket, "open")));
  await assert.rejects(once(connect(), "open"), /429/);
  sockets[0].close();
  await once(sockets[0], "close");
  await once(connect(), "open");
});
