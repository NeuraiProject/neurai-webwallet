import type { Rpc, SeldonUpdates, State } from "@neuraiproject/neurai-privacy";

// The SDK replays the branch from activation on every scan. Reuse a bounded
// prefix of public pages within this session, checking its last block first.
// Every replay still goes through the worker's proof and counter checks.
export function publicHistory(rpc: Rpc, signal: AbortSignal) {
  const pages = new Map<number, SeldonUpdates>();
  let last: SeldonUpdates | undefined;
  let bytes = 0;
  let target = "";
  let moved = false;

  function reset() {
    pages.clear();
    bytes = 0;
    last = undefined;
  }

  const read: Rpc = async (method, args) => {
    signal.throwIfAborted();
    if (method === "getseldonstate") {
      const state = await rpc(method, args) as State;
      signal.throwIfAborted();
      target = state.blockhash;
      if (last && (!state.updates_max_blocks || last.endheight > state.height ||
          last.blockhash !== (last.endheight === state.height ? target : await rpc("getblockhash", [last.endheight])))) {
        reset();
      }
      return state;
    }
    if (method === "getbestblockhash") {
      const hash = await rpc(method, args);
      moved = hash !== target;
      return hash;
    }
    if (method !== "getseldonupdates") return rpc(method, args);
    const [start, end] = args.map(Number);
    const cached = pages.get(start);
    if (cached && cached.endheight <= end) return cached;
    const page = await rpc(method, args) as SeldonUpdates;
    if (page.startheight === start && start === (last ? last.endheight + 1 : 10) && page.endheight <= end) {
      bytes += JSON.stringify(page).length;
      if (bytes <= 4_000_000) {
        pages.set(start, page);
        last = page;
      }
    }
    return page;
  };

  async function replay<T>(scan: () => Promise<T>) {
    moved = false;
    try {
      return await scan();
    } catch (error) {
      // A new tip may have arrived during the download. Retry once with
      // the new state. Discard failed pages on any other scan failure.
      if (moved && !signal.aborted) {
        try { return await scan(); } catch (retryError) { reset(); throw retryError; }
      }
      reset();
      throw error;
    }
  }

  return { read, replay };
}
