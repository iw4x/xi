import worker from "lzma/src/lzma_worker.js";

// The LZMA decoder that steam-user asks for by a name it computes
// (lzma-native, else lzma), which the forge configuration maps here, since
// webpack can't follow such a require. The lzma package's own index.js
// loads its worker the same way, so we load the worker directly: its
// decompress () is all that steam-user calls.
//
export const decompress = worker.LZMA_WORKER.decompress;
