import worker from "lzma/src/lzma_worker.js";

// The LZMA decoder used by steam-user. The complication here is that
// steam-user determines the name of the module to load at runtime, trying
// lzma-native first and falling back to lzma if the former is unavailable.
// Webpack has no way of establishing which module to include in the bundle
// from such a require() call. So we arrange for the module to be resolved
// to this file at build time (see the Forge configuration).
//
// It turns out that we have a similar problem with lzma itself. Its main
// module (index.js) loads the worker implementation via a require() whose
// argument is computed at runtime. And since the only function steam-user
// uses from the resulting module is decompress(), we can simply import
// the worker here and expose that function under the expected name.
//
// @@ We are relying on what amounts to an implementation detail of lzma
//    here (the location of the worker and the way it exports its functions).
//    Perhaps revisit this if either package changes the way the decoder
//    is loaded.
//
export const decompress = worker.LZMA_WORKER.decompress;
