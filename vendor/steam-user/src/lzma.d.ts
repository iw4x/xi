// We only make use of the decompression facility of the underlying LZMA
// worker implementation, so describe just enough of its interface for
// this purpose.
//
// Note that the type of the result passed to the callback depends on what
// the implementation makes of the decompressed data. In particular, it
// may have decided to interpret the data as text and give us a string.
//
// Leave the callback arguments as unknown since the code invoking the
// worker will have to establish what it actually got back before it can
// make use of the result (see lzma() in chunk.ts).
//
declare module "lzma/src/lzma_worker.js"
{
  const worker: {
    readonly LZMA_WORKER: {
      readonly decompress: (
        data:     Uint8Array,
        callback: (result: unknown, error: unknown) => void
      ) => void;
    };
  };

  export default worker;
}
