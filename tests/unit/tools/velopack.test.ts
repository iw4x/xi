import {
  expect,
  test,
} from "vitest";

import {
  record_target,
  velopack_module,
} from "../../../tools/velopack.mts";

test.each ([
  {platform: "win32", module: "velopack_nodeffi_win_x64_msvc.node"},
  {platform: "linux", module: "velopack_nodeffi_linux_x64_gnu.node"},
]) ("a $platform package carries $module", async (c) =>
{
  await record_target (null, c.platform, "x64");

  expect (velopack_module ()).toBe (c.module);
});

test ("a package for several architectures has no module", async () =>
{
  await record_target (null, "win32", "x64,arm64");

  expect (() => velopack_module ()).toThrow ("no velopack module");
});
