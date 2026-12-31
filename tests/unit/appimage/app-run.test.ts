import {
  execFile,
} from "node:child_process";
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import {
  tmpdir,
} from "node:os";
import {
  dirname,
  join,
} from "node:path";
import {
  promisify,
} from "node:util";

import {
  afterEach,
  beforeEach,
  expect,
  test,
} from "vitest";

let base = "";

beforeEach (async () =>
{
  base = await mkdtemp (join (tmpdir (), "xi-app-run-"));
});

afterEach (async () =>
{
  await rm (base, {recursive: true, force: true});
});

async function
write_file (path: string, data: string, mode = 0o644): Promise<void>
{
  await mkdir (dirname (path), {recursive: true});
  await writeFile (path, data);
  await chmod (path, mode);
}

async function
run (settings: Readonly<Record<string, string>>,
     args: readonly string[],
     flatpak = false): Promise<string>
{
  const sys  = join (base, "sys");
  const info = join (base, "flatpak-info");
  const app  = join (base, "Xi.AppDir");
  const s    = await readFile (join ("assets", "appimage", "AppRun"), "utf8");

  expect (s).toContain ("/proc/sys/");
  expect (s).toContain ("/.flatpak-info");

  await write_file (join (app, "AppRun"),
                    s.replaceAll ("/proc/sys/", `${sys}/`)
                      .replaceAll ("/.flatpak-info", info),
                    0o755);
  await write_file (join (app, "usr", "bin", "xi"),
                    "#!/bin/sh\nfor a; do printf '%s\\n' \"$a\"; done\n",
                    0o755);

  await mkdir (sys, {recursive: true});

  for (const [k, v] of Object.entries (settings))
    await write_file (join (sys, k), `${v}\n`);

  if (flatpak)
    await write_file (info, "[Application]\nname=com.valvesoftware.Steam\n");

  const r = await promisify (execFile) (join (app, "AppRun"), [...args]);
  return r.stdout;
}

test ("without settings, Xi keeps the sandbox", async () =>
{
  expect (await run ({}, ["--play", "iw4x"])).toBe ("--play\niw4x\n");
});

test ("settings that allow user namespaces keep the sandbox", async () =>
{
  expect (await run ({"kernel/apparmor_restrict_unprivileged_userns": "0",
                      "kernel/unprivileged_userns_clone":             "1",
                      "user/max_user_namespaces":                     "63"},
                     [])).toBe ("");
});

test.each ([
  ["kernel/apparmor_restrict_unprivileged_userns", "1"],
  ["kernel/unprivileged_userns_clone",             "0"],
  ["user/max_user_namespaces",                     "0"],
]) ("%s = %s starts Xi without the sandbox", async (k, v) =>
{
  expect (await run ({[k]: v}, ["--play", "iw4x"]))
    .toBe ("--no-sandbox\n--play\niw4x\n");
});

test ("a Flatpak's sandbox starts Xi without the sandbox", async () =>
{
  expect (await run ({"user/max_user_namespaces": "63"},
                     ["--play", "iw4x"],
                     true)).toBe ("--no-sandbox\n--play\niw4x\n");
});

test ("an argument with spaces stays one argument", async () =>
{
  expect (await run ({}, ["a b"])).toBe ("a b\n");
});
