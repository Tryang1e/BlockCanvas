import { MeshProcessingCore, responseTransfers, type MeshWorkerRequest, type MeshWorkerResponse } from "./mesh-processing-core";
import { loadMapSelector } from "./wasm-selector-loader";

// Use a local interface so the application's DOM and the worker globals do not conflict.
const scope = self as unknown as {
  onmessage: ((event: MessageEvent<MeshWorkerRequest>) => void) | null;
  postMessage(message: MeshWorkerResponse, transfer: ArrayBuffer[]): void;
};
const processor = new MeshProcessingCore();
let acceleratorRequested = false;
scope.onmessage = (event) => {
  const response = processor.handle(event.data);
  if (response) scope.postMessage(response, responseTransfers(response));
  // Small maps keep the zero-startup JS path. Large views initialize once in
  // parallel; selection/decoding never waits for the optional Rust module.
  if (!acceleratorRequested && response === null && event.data?.kind === "chunks" && event.data.coordinates.length >= 4096 * 2) {
    acceleratorRequested = true;
    void loadMapSelector().then(selector => { if (selector) processor.setSelector(selector); });
  }
};
