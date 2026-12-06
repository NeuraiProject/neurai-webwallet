/**
 * @jest-environment jsdom
 */

// The RPC 6 client's own responsibilities: ordering, challenge lifetime, the
// live service context, cursor progress and refusing to send to an unknown
// group. The cryptography belongs to the library and is covered by its regtest
// e2e; what is pinned here is how this app drives it.

import { createDepinClient, DepinPoolProtocolError, readableMessages } from "@/depin/client";

const getDepinPoolInfo = jest.fn();
const createSoftwareIdentity = jest.fn();
const requestDepinChallenge = jest.fn();
const receiveDepinMessages = jest.fn();
const buildDepinMessageForPool = jest.fn();
const submitDepinMessage = jest.fn();
const clearDepinMessages = jest.fn();
const callDepinRpc = jest.fn();
const decodeDepinRecipientDirectory = jest.fn();

jest.mock("@neuraiproject/neurai-depin-msg", () => ({
  __esModule: true,
  getDepinPoolInfo: (...a: unknown[]) => getDepinPoolInfo(...a),
  poolKeyFingerprint: (k: string) => `fp(${String(k).slice(0, 6)})`,
  createSoftwareIdentity: (...a: unknown[]) => createSoftwareIdentity(...a),
  requestDepinChallenge: (...a: unknown[]) => requestDepinChallenge(...a),
  receiveDepinMessages: (...a: unknown[]) => receiveDepinMessages(...a),
  buildDepinMessageForPool: (...a: unknown[]) => buildDepinMessageForPool(...a),
  submitDepinMessage: (...a: unknown[]) => submitDepinMessage(...a),
  clearDepinMessages: (...a: unknown[]) => clearDepinMessages(...a),
  callDepinRpc: (...a: unknown[]) => callDepinRpc(...a),
  decodeDepinRecipientDirectory: (...a: unknown[]) => decodeDepinRecipientDirectory(...a),
}));

const POOL_KEY = "02" + "a".repeat(64);
const TOKEN = "&DEPINTESTING";
const IDENTITY = { address: "tHOLDER", publicKey: "02" + "b".repeat(64) };
const GENESIS = "0".repeat(64);

const ctx = (revision: string, instance = "1".repeat(64)) => ({
  network: GENESIS,
  pool_pubkey: POOL_KEY,
  pool_root: TOKEN,
  instance_id: instance,
  membership_revision: revision.repeat(64).slice(0, 64),
  membership_height: 100,
  membership_blockhash: "f".repeat(64),
  clockOffsetMs: 0,
});
const CTX = ctx("1");
const CTX2 = ctx("2");

const cursorAt = (seq: number, stream = "s".repeat(64)) => ({
  version: 1 as const,
  stream_id: stream,
  after_seq: seq,
  scope: TOKEN,
  address: IDENTITY.address,
  from_timestamp: 0,
});

/** A verified `membership_stale`, as the library raises it. */
const staleError = (context: unknown) =>
  Object.assign(new Error("membership changed"), {
    name: "DepinRpcError",
    code: -1,
    depinError: "membership_stale",
    data: { depin_error: "membership_stale" },
    context,
  });

/** A node restart, as the relay reports it through the wallet's HTTP layer. */
const serviceMismatch = () => ({
  statusText: "Bad Request",
  status: 400,
  error: { code: -32600, message: "DePIN service_mismatch", data: { depin_error: "service_mismatch" } },
});

const makeClient = () =>
  createDepinClient({
    rpc: jest.fn(),
    chain: "xna-test",
    url: "https://rpc-testnet.neurai.org/rpc",
    wif: "cWIFPLACEHOLDER",
  });

const entry = (hash: string, over: Record<string, unknown> = {}) => ({
  ok: true,
  hash,
  plaintext: "hola",
  message: { sender: "tSENDER", timestamp: 1_700_000_000, messageType: "group" },
  ...over,
});

const page = (over: Record<string, unknown> = {}) => ({
  messages: [],
  hasMore: false,
  cursor: cursorAt(0),
  context: CTX,
  ...over,
});

const poolAnswer = (context = CTX) => ({
  info: { token: TOKEN, maxrecipients: 20, maxmessagesize: 1024, protocol: 6, depinpoolpkey: POOL_KEY },
  pin: { serviceId: "", poolRoot: TOKEN, poolPublicKey: POOL_KEY, network: GENESIS },
  context,
  trust: "tofu",
  fingerprint: POOL_KEY,
});

beforeEach(() => {
  localStorage.clear();
  for (const m of [
    getDepinPoolInfo,
    createSoftwareIdentity,
    requestDepinChallenge,
    receiveDepinMessages,
    buildDepinMessageForPool,
    submitDepinMessage,
    clearDepinMessages,
    callDepinRpc,
    decodeDepinRecipientDirectory,
  ]) {
    m.mockReset();
  }
  createSoftwareIdentity.mockResolvedValue(IDENTITY);
  getDepinPoolInfo.mockResolvedValue(poolAnswer());
  requestDepinChallenge.mockImplementation(async ({ context }: { context: unknown }) => ({
    challenge: "c".repeat(64),
    expiresIn: 30,
    context,
  }));
});

describe("receiving", () => {
  it("chains the challenge the reply hands back instead of asking again", async () => {
    receiveDepinMessages
      .mockResolvedValueOnce(
        page({ messages: [entry("a".repeat(64))], hasMore: true, cursor: cursorAt(1), nextChallenge: "d".repeat(64), nextExpiresIn: 300 }),
      )
      .mockResolvedValueOnce(page({ messages: [entry("b".repeat(64))], cursor: cursorAt(2) }));

    const result = await makeClient().receiveAll({ token: TOKEN, limit: 10 });

    expect(result.readable).toHaveLength(2);
    // Two pages, one `depinchallenge`: the chain did its job.
    expect(requestDepinChallenge).toHaveBeenCalledTimes(1);
    expect(receiveDepinMessages.mock.calls[1][0].challenge).toBe("d".repeat(64));
  });

  it("signs every request over the verified pool context", async () => {
    receiveDepinMessages.mockResolvedValue(page());

    await makeClient().receiveAll({ token: TOKEN });

    expect(requestDepinChallenge.mock.calls[0][0].context).toBe(CTX);
    expect(receiveDepinMessages.mock.calls[0][0].context).toBe(CTX);
    expect(receiveDepinMessages.mock.calls[0][0].network).toBe("test");
  });

  it("continues from the cursor the pool returned, not from what was shown", async () => {
    // A page of traffic for other holders is verified but unreadable. The
    // admission cursor moves over it anyway, so it is never re-fetched.
    const first = cursorAt(2);
    receiveDepinMessages
      .mockResolvedValueOnce(
        page({
          messages: [entry("a".repeat(64), { plaintext: null }), entry("e".repeat(64), { plaintext: null })],
          hasMore: true,
          cursor: first,
          nextChallenge: "d".repeat(64),
        }),
      )
      .mockResolvedValueOnce(page({ messages: [entry("b".repeat(64))], cursor: cursorAt(3) }));

    const result = await makeClient().receiveAll({ token: TOKEN });

    expect(receiveDepinMessages.mock.calls[0][0].cursor).toBeNull();
    expect(receiveDepinMessages.mock.calls[1][0].cursor).toBe(first);
    expect(result.readable).toHaveLength(1);
  });

  it("keeps the cursor between polls, so each poll reads only what is new", async () => {
    const reached = cursorAt(7);
    receiveDepinMessages
      .mockResolvedValueOnce(page({ messages: [entry("a".repeat(64))], cursor: reached }))
      .mockResolvedValueOnce(page({ cursor: reached }));

    const client = makeClient();
    await client.receiveAll({ token: TOKEN });
    await client.receiveAll({ token: TOKEN });

    expect(receiveDepinMessages.mock.calls[1][0].cursor).toBe(reached);
  });

  it("stops when the pool claims more but its cursor does not move", async () => {
    receiveDepinMessages.mockResolvedValue(page({ hasMore: true, cursor: cursorAt(5), nextChallenge: "d".repeat(64) }));

    // Without this guard `has_more` alone would spin until the page cap.
    await expect(makeClient().receiveAll({ token: TOKEN })).rejects.toThrow(/repeating/i);
  });

  it("stops when the pool claims more but gives no cursor at all", async () => {
    receiveDepinMessages.mockResolvedValue(page({ hasMore: true, cursor: null, nextChallenge: "d".repeat(64) }));

    await expect(makeClient().receiveAll({ token: TOKEN })).rejects.toBeInstanceOf(DepinPoolProtocolError);
  });

  it("compares sequence numbers without rounding them", async () => {
    // 2^53 + 1 is not representable as a number; only bigint keeps it apart.
    const big = (n: bigint) => ({ ...cursorAt(0), after_seq: n });
    receiveDepinMessages
      .mockResolvedValueOnce(page({ hasMore: true, cursor: big(9007199254740992n), nextChallenge: "d".repeat(64) }))
      .mockResolvedValueOnce(page({ hasMore: true, cursor: big(9007199254740993n), nextChallenge: "d".repeat(64) }))
      .mockResolvedValueOnce(page({ cursor: big(9007199254740993n) }));

    await expect(makeClient().receiveAll({ token: TOKEN })).resolves.toMatchObject({ hasMore: false });
    expect(receiveDepinMessages).toHaveBeenCalledTimes(3);
  });

  it("asks for a new challenge when the chained one expired", async () => {
    receiveDepinMessages
      .mockResolvedValueOnce(
        page({
          messages: [entry("a".repeat(64))],
          nextChallenge: "d".repeat(64),
          nextExpiresIn: 0, // already expired by the time it arrives
        }),
      )
      .mockResolvedValueOnce(page());

    const client = makeClient();
    await client.receiveAll({ token: TOKEN });
    await client.receiveAll({ token: TOKEN });

    expect(requestDepinChallenge).toHaveBeenCalledTimes(2);
  });

  it("never carries a nonce through a failure", async () => {
    // The node may have spent it before failing for another reason. Reusing it
    // would fail identically every time and stall the channel for good.
    receiveDepinMessages.mockRejectedValueOnce(new Error("Rate limited")).mockResolvedValueOnce(page());

    const client = makeClient();
    await expect(client.receiveAll({ token: TOKEN })).rejects.toThrow(/Rate limited/);
    await client.receiveAll({ token: TOKEN });

    expect(requestDepinChallenge).toHaveBeenCalledTimes(2);
  });
});

describe("membership and restarts", () => {
  it("rebuilds a read once against the context a verified membership_stale carries", async () => {
    receiveDepinMessages.mockRejectedValueOnce(staleError(CTX2)).mockResolvedValueOnce(page({ context: CTX2 }));

    await expect(makeClient().receiveAll({ token: TOKEN })).resolves.toMatchObject({ hasMore: false });

    expect(receiveDepinMessages.mock.calls[1][0].context).toBe(CTX2);
    // The nonce of the old revision is void: a new one is requested under the new one.
    expect(requestDepinChallenge).toHaveBeenCalledTimes(2);
    expect(requestDepinChallenge.mock.calls[1][0].context).toBe(CTX2);
  });

  it("surfaces a second stale answer instead of looping", async () => {
    receiveDepinMessages.mockRejectedValue(staleError(CTX2));

    await expect(makeClient().receiveAll({ token: TOKEN })).rejects.toMatchObject({ depinError: "membership_stale" });
    expect(receiveDepinMessages).toHaveBeenCalledTimes(2);
  });

  it("does not let an unverified transport error move the context", async () => {
    // Only the library's DepinRpcError comes from a reply whose signature
    // verified; a transport error that merely mentions the code is not trusted.
    receiveDepinMessages.mockRejectedValueOnce({
      error: { code: -1, data: { depin_error: "membership_stale" }, context: CTX2 },
    });

    await expect(makeClient().receiveAll({ token: TOKEN })).rejects.toBeTruthy();
    expect(receiveDepinMessages).toHaveBeenCalledTimes(1);
  });

  it("adopts the newer context a verified reply was served under", async () => {
    receiveDepinMessages.mockResolvedValue(page({ context: CTX2 }));
    callDepinRpc.mockResolvedValue({ body: { total_messages: 0 }, context: CTX2, membershipChanged: false });

    const client = makeClient();
    await client.receiveAll({ token: TOKEN });
    await client.poolStats();

    expect(callDepinRpc.mock.calls[0][0].context).toBe(CTX2);
  });

  it("drops a chained nonce once membership moves on", async () => {
    // Every cached challenge of the old revision is void after a change.
    receiveDepinMessages.mockResolvedValue(page({ nextChallenge: "d".repeat(64), nextExpiresIn: 300 }));
    buildDepinMessageForPool.mockResolvedValue({
      hex: "aabb",
      messageHash: "h",
      recipientCount: 2,
      resolution: { skipped: { noPubKeyComplete: true, restrictedComplete: true } },
      context: CTX2,
    });
    submitDepinMessage.mockResolvedValue({ result: "success", hash: "e".repeat(64), context: CTX2 });

    const client = makeClient();
    await client.receiveAll({ token: TOKEN });
    await client.send({ token: TOKEN, message: "hola", timestamp: 1 });
    await client.receiveAll({ token: TOKEN });

    expect(requestDepinChallenge).toHaveBeenCalledTimes(2);
    expect(receiveDepinMessages.mock.calls[1][0].context).toBe(CTX2);
  });

  it("bootstraps again after the node restarts, under the same pin", async () => {
    receiveDepinMessages.mockRejectedValueOnce(serviceMismatch()).mockResolvedValueOnce(page());

    const client = makeClient();
    await expect(client.receiveAll({ token: TOKEN })).rejects.toBeTruthy();
    await client.receiveAll({ token: TOKEN });

    expect(getDepinPoolInfo).toHaveBeenCalledTimes(2);
    expect(getDepinPoolInfo.mock.calls[1][0].trust.mode).toBe("pinned");
  });

  it("restarts pagination when the new instance may carry a new stream", async () => {
    const reached = cursorAt(9);
    receiveDepinMessages
      .mockResolvedValueOnce(page({ cursor: reached }))
      .mockRejectedValueOnce(serviceMismatch())
      .mockResolvedValueOnce(page());
    getDepinPoolInfo.mockResolvedValueOnce(poolAnswer(CTX)).mockResolvedValueOnce(poolAnswer(ctx("1", "9".repeat(64))));

    const client = makeClient();
    await client.receiveAll({ token: TOKEN });
    await expect(client.receiveAll({ token: TOKEN })).rejects.toBeTruthy();
    await client.receiveAll({ token: TOKEN });

    // The hook deduplicates by hash, so re-reading is safe; a stale cursor on a
    // new stream would be rejected instead.
    expect(receiveDepinMessages.mock.calls[1][0].cursor).toBe(reached);
    expect(receiveDepinMessages.mock.calls[2][0].cursor).toBeNull();
  });
});

describe("ordering", () => {
  it("serialises operations so two reads cannot spend the same nonce", async () => {
    const order: string[] = [];
    let release: (() => void) | null = null;
    receiveDepinMessages
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            order.push("first:start");
            release = () => {
              order.push("first:end");
              resolve(page());
            };
          }),
      )
      .mockImplementationOnce(async () => {
        order.push("second:start");
        return page();
      });

    const client = makeClient();
    const first = client.receiveAll({ token: TOKEN });
    const second = client.receiveAll({ token: TOKEN });

    await new Promise((r) => setTimeout(r, 0));
    expect(order).toEqual(["first:start"]);
    release!();
    await Promise.all([first, second]);

    expect(order).toEqual(["first:start", "first:end", "second:start"]);
  });

  it("keeps serving after an operation fails", async () => {
    receiveDepinMessages.mockRejectedValueOnce(new Error("boom")).mockResolvedValueOnce(page());

    const client = makeClient();
    const failed = client.receiveAll({ token: TOKEN });
    const next = client.receiveAll({ token: TOKEN });

    await expect(failed).rejects.toThrow("boom");
    await expect(next).resolves.toMatchObject({ readable: [] });
  });

  it("discards work queued before a reset", async () => {
    let release: (() => void) | null = null;
    receiveDepinMessages.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = () => resolve(page());
        }),
    );

    const client = makeClient();
    const inFlight = client.receiveAll({ token: TOKEN });
    const queued = client.receiveAll({ token: TOKEN });
    await new Promise((r) => setTimeout(r, 0));
    client.reset();
    release!();

    await inFlight;
    // The queued one belonged to the previous configuration: a late reply from
    // it must not land in the new one.
    await expect(queued).rejects.toBeInstanceOf(DepinPoolProtocolError);
  });
});

describe("sending", () => {
  const complete = { noPubKeyComplete: true, restrictedComplete: true };
  const built = (over: Record<string, unknown> = {}) => ({
    hex: "aabb",
    messageHash: "h",
    recipientCount: 3,
    resolution: { skipped: complete },
    context: CTX,
    ...over,
  });

  it("builds through the pool so key-to-address binding is enforced", async () => {
    buildDepinMessageForPool.mockResolvedValue(built());
    submitDepinMessage.mockResolvedValue({ result: "success", hash: "from-pool", context: CTX });

    const result = await makeClient().send({ token: TOKEN, message: "hola", timestamp: 1 });

    const args = buildDepinMessageForPool.mock.calls[0][0];
    expect(args.poolRoot).toBe(TOKEN);
    expect(args.maxRecipients).toBe(20);
    expect(args.maxMessageBytes).toBe(1024);
    expect(args.context).toBe(CTX);
    expect(args.identity).toBe(IDENTITY);
    // No recipient list is passed in: the library resolves and validates it.
    expect(args.recipientPubKeys).toBeUndefined();
    expect(args.selectedAddresses).toBeUndefined();
    expect(submitDepinMessage.mock.calls[0][0]).toMatchObject({ messageHex: "aabb", context: CTX });
    expect(result).toEqual({ messageHash: "from-pool", recipientCount: 3 });
  });

  it("REFUSES to send when holders were skipped without an exact count", async () => {
    buildDepinMessageForPool.mockResolvedValue(built({ resolution: { skipped: { ...complete, noPubKeyComplete: false } } }));

    await expect(makeClient().send({ token: TOKEN, message: "x", timestamp: 1 })).rejects.toThrow(
      /account for every holder/i,
    );
    expect(submitDepinMessage).not.toHaveBeenCalled();
  });

  it("treats a missing completeness flag as incomplete, not as permission", async () => {
    // An absence of information is not a smaller group, it is an unknown one.
    buildDepinMessageForPool.mockResolvedValue(
      built({ resolution: { skipped: { noPubKeyComplete: null, restrictedComplete: null } } }),
    );

    await expect(makeClient().send({ token: TOKEN, message: "x", timestamp: 1 })).rejects.toThrow();
    expect(submitDepinMessage).not.toHaveBeenCalled();
  });

  it("sends normally when every holder is accounted for, skipped ones included", async () => {
    // Holders who never revealed a key can never receive anything; that is not
    // a reason to block the group.
    buildDepinMessageForPool.mockResolvedValue(
      built({ recipientCount: 2, resolution: { skipped: { ...complete, noPubKey: 3 } } }),
    );
    submitDepinMessage.mockResolvedValue({ result: "success", hash: "x".repeat(64), context: CTX });

    await expect(makeClient().send({ token: TOKEN, message: "x", timestamp: 1 })).resolves.toMatchObject({
      recipientCount: 2,
    });
  });

  it("re-encrypts and re-signs a send the pool rejected as stale", async () => {
    buildDepinMessageForPool.mockResolvedValueOnce(built()).mockResolvedValueOnce(built({ hex: "ccdd", context: CTX2 }));
    submitDepinMessage
      .mockRejectedValueOnce(staleError(CTX2))
      .mockResolvedValueOnce({ result: "success", hash: "ok", context: CTX2 });

    const result = await makeClient().send({ token: TOKEN, message: "hola", timestamp: 1 });

    expect(buildDepinMessageForPool).toHaveBeenCalledTimes(2);
    expect(buildDepinMessageForPool.mock.calls[1][0].context).toBe(CTX2);
    expect(submitDepinMessage.mock.calls[1][0].messageHex).toBe("ccdd");
    expect(result.messageHash).toBe("ok");
  });

  it("never replays a submit whose outcome is unknown", async () => {
    // A timeout may have stored the message: sending again could duplicate it.
    buildDepinMessageForPool.mockResolvedValue(built());
    submitDepinMessage.mockRejectedValue(new Error("network timeout"));

    await expect(makeClient().send({ token: TOKEN, message: "hola", timestamp: 1 })).rejects.toThrow(/timeout/);
    expect(submitDepinMessage).toHaveBeenCalledTimes(1);
  });
});

describe("clearing", () => {
  it("asks for its own admin challenge and never reuses a receive nonce", async () => {
    receiveDepinMessages.mockResolvedValue(page({ nextChallenge: "d".repeat(64), nextExpiresIn: 300 }));
    requestDepinChallenge
      .mockResolvedValueOnce({ challenge: "c".repeat(64), expiresIn: 30, context: CTX })
      .mockResolvedValueOnce({ challenge: "f".repeat(64), expiresIn: 30, context: CTX });
    clearDepinMessages.mockResolvedValue({ removed: 2, context: CTX });

    const client = makeClient();
    await client.receiveAll({ token: TOKEN });
    await client.clear({ mode: "all" });

    expect(requestDepinChallenge.mock.calls[1][0]).toMatchObject({ type: "admin", token: TOKEN });
    expect(clearDepinMessages.mock.calls[0][0]).toMatchObject({
      challenge: "f".repeat(64),
      scope: "",
      mode: "all",
      context: CTX,
    });
  });
});

describe("pool statistics", () => {
  it("reads them through the verified public call, bound to the pool root", async () => {
    callDepinRpc.mockResolvedValue({ body: { total_messages: 4 }, context: CTX, membershipChanged: false });

    await expect(makeClient().poolStats()).resolves.toEqual({ total_messages: 4 });
    expect(callDepinRpc.mock.calls[0][0]).toMatchObject({ method: "depinpoolstats", token: TOKEN, context: CTX });
  });
});

describe("readableMessages", () => {
  it("keeps only what is authentic and readable", () => {
    expect(readableMessages([entry("a".repeat(64))])).toHaveLength(1);
  });

  it("drops an entry whose sender did not verify, readable or not", () => {
    // The dangerous case: a protocol-1 leftover decrypts perfectly and still
    // proves nothing about who sent it.
    expect(readableMessages([entry("a".repeat(64), { ok: false })])).toEqual([]);
  });

  it("skips traffic addressed to other holders", () => {
    expect(readableMessages([entry("a".repeat(64), { plaintext: null })])).toEqual([]);
  });
});

describe("session scope", () => {
  it("keeps the verified pool across a channel change", async () => {
    // The pool belongs to the endpoint, not to the token. Re-fetching it every
    // time the user looks at another asset left the picker — which needs the
    // pool to judge scope — waiting again on each glance.
    const client = makeClient();

    await client.pool();
    client.resetChannel();
    await client.pool();

    expect(getDepinPoolInfo).toHaveBeenCalledTimes(1);
  });

  it("drops the challenge and the cursor on a channel change, because both are bound to the token", async () => {
    receiveDepinMessages.mockResolvedValue(page({ cursor: cursorAt(4), nextChallenge: "d".repeat(64), nextExpiresIn: 300 }));
    const client = makeClient();

    await client.receiveAll({ token: TOKEN });
    client.resetChannel();
    await client.receiveAll({ token: "&OTHER" });

    // Without the drop, the second read would reuse a nonce and a cursor bound
    // to the first token and be rejected.
    expect(requestDepinChallenge).toHaveBeenCalledTimes(2);
    expect(receiveDepinMessages.mock.calls[1][0].cursor).toBeNull();
  });

  it("a new endpoint or identity invalidates the pool too", async () => {
    const client = makeClient();
    await client.pool();
    client.reset();
    await client.pool();

    expect(getDepinPoolInfo).toHaveBeenCalledTimes(2);
  });
});

describe("verified recipients", () => {
  const body = { token: TOKEN, recipients: [] };

  beforeEach(() => {
    callDepinRpc.mockResolvedValue({ body, context: CTX, membershipChanged: false });
    decodeDepinRecipientDirectory.mockResolvedValue([
      { address: "tONE", publicKey: "02" + "1".repeat(64) },
      { address: "tTWO", publicKey: Uint8Array.from([3, ...new Array(32).fill(0x22)]) },
    ]);
  });

  it("returns the address/key pairs the library just validated", async () => {
    const pairs = await makeClient().recipients(TOKEN);

    expect(pairs).toEqual([
      { address: "tONE", pubkey: "02" + "1".repeat(64) },
      { address: "tTWO", pubkey: "03" + "22".repeat(32) },
    ]);
  });

  it("asks through the verified call and decodes only its body", async () => {
    await makeClient().recipients(TOKEN);

    expect(callDepinRpc).toHaveBeenCalledWith(
      expect.objectContaining({
        method: "depingetancestorrecipients",
        token: TOKEN,
        context: CTX,
        args: { max_results: 10000, stop_at: TOKEN },
      }),
    );
    expect(decodeDepinRecipientDirectory).toHaveBeenCalledWith(body, { token: TOKEN, poolRoot: TOKEN, network: "test" });
  });

  it("refuses the whole list when the library rejects the body", async () => {
    // A truncated list, a scope mismatch or a key that does not hash to its
    // address must take every pair down with it — a partially trustworthy list
    // is not a smaller list, it is an unknown one.
    decodeDepinRecipientDirectory.mockRejectedValue(new Error("Recipient pubkey does not match its address"));

    await expect(makeClient().recipients(TOKEN)).rejects.toThrow(/does not match its address/);
  });
});

describe("private messages", () => {
  beforeEach(() => {
    buildDepinMessageForPool.mockResolvedValue({
      hex: "ccdd",
      messageHash: "priv",
      recipientCount: 2,
      resolution: { skipped: {} },
      context: CTX,
    });
    submitDepinMessage.mockResolvedValue({ result: "success", hash: "priv-from-pool", context: CTX });
  });

  it("encrypts only to the selected holder, letting the library add the sender", async () => {
    // Two identities, not one: without the sender's own, the sender could never
    // read their outgoing messages back from the pool on another device.
    await makeClient().sendPrivate({ token: TOKEN, toAddress: "tTHEM", message: "hola", timestamp: 1 });

    const args = buildDepinMessageForPool.mock.calls[0][0];
    expect(args.selectedAddresses).toEqual(["tTHEM"]);
    expect(args.messageType).toBe("private");
    // The key is resolved by the library from the verified directory, never
    // supplied by the caller.
    expect(args.recipientPubKeys).toBeUndefined();
  });

  it("refuses an address that is not a holder with a published key", async () => {
    buildDepinMessageForPool.mockRejectedValue(new Error("Selected address is not an eligible recipient: tSTRANGER"));

    await expect(
      makeClient().sendPrivate({ token: TOKEN, toAddress: "tSTRANGER", message: "hola", timestamp: 1 }),
    ).rejects.toThrow(/not a holder/i);
    expect(submitDepinMessage).not.toHaveBeenCalled();
  });

  it("does not let the group completeness check block a private message", async () => {
    // Only the selection is encrypted to; how the rest of the group is
    // accounted for is irrelevant here.
    await expect(
      makeClient().sendPrivate({ token: TOKEN, toAddress: "tTHEM", message: "hola", timestamp: 1 }),
    ).resolves.toMatchObject({ messageHash: "priv-from-pool" });
  });

  it("submits through the verifying helper like any other message", async () => {
    const result = await makeClient().sendPrivate({
      token: TOKEN,
      toAddress: "tTHEM",
      message: "hola",
      timestamp: 1,
    });

    expect(submitDepinMessage).toHaveBeenCalledWith(expect.objectContaining({ messageHex: "ccdd", context: CTX }));
    expect(result).toEqual({ messageHash: "priv-from-pool", recipientCount: 2 });
  });
});
