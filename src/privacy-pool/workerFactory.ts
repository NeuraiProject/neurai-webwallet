export function createSeldonWorker(): Worker {
  return new Worker(new URL("./Seldon.worker.ts", import.meta.url), { type: "module" });
}

export async function fetchSeldonWasm(signal: AbortSignal) {
  const url = new URL("npm:@neuraiproject/neurai-privacy/seldon.wasm", import.meta.url);
  const response = await fetch(url, { signal });
  if (!response.ok) throw new Error("Cannot load the Seldon wallet engine.");
  // The SDK verifies the exact bytes and verifier profile before use.
  return response.arrayBuffer();
}
