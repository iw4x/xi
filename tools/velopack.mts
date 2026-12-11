// The names of the native modules as they are shipped in Velopack's
// lib/native/ directory, for the platforms we currently package Xi for
// (see forge.config.mts for how we package them).
//
// Keep this in a separate module from the Forge configuration so that
// we can exercise the selection of the native module in tests without
// having to go through the motions of configuring a build of Xi.
//
const velopack_modules: Readonly<Record<string, string>> = {
  "linux-x64": "velopack_nodeffi_linux_x64_gnu.node",
  "win32-x64": "velopack_nodeffi_win_x64_msvc.node",
};

// The target for which we are compiling the application, in the form
// used by velopack_modules above.
//
// When running Xi with npm start, we compile the application without
// going through the packaging hooks. In this case we need the native
// module for the platform on which we are running Forge.
//
let target = `${process.platform}-${process.arch}`;

// Our prePackage hook.
//
export function
record_target (_c: unknown, platform: string, arch: string): Promise<void>
{
  // When packaging the application, we may be doing so for a different
  // architecture from the one on which we are running Forge. So we need
  // to arrange for velopack_plugin to pick the native module based on
  // the target of the package.
  //
  // Note that Forge calls this hook before it calls the corresponding
  // hook of the webpack plugin, which is where the compilation takes
  // place. This gives us a chance to record the target before webpack
  // starts looking at Velopack.
  //
  // @@ Apparently arch can describe several architectures if we ask
  //    Forge to package for several of them in one go. For now we
  //    package for one architecture at a time and rely on there being
  //    no entry for such a target in velopack_modules.
  //
  target = `${platform}-${arch}`;
  return Promise.resolve ();
}

// Return the name of the native module to use for the current target.
//
export function
velopack_module (): string
{
  const n = velopack_modules[target];

  // Bail out if we don't have an entry for this target. We could
  // conceivably carry on compiling and packaging the application,
  // only to have it fail when trying to load Velopack at startup.
  // So diagnose this as early as we can, with the target for which
  // we couldn't select a module.
  //
  if (n === undefined)
    throw new Error (`no velopack module for ${target}`);

  return n;
}
