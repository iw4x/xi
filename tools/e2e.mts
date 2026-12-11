import {
  spawnSync,
} from "node:child_process";

const windows = process.platform === "win32";

function
run (command: string,
     args: readonly string[],
     env: NodeJS.ProcessEnv): void
{
  const r = spawnSync (command, args, {stdio: "inherit", env, shell: windows});

  if (r.status !== 0)
    process.exit (r.status ?? 1);
}

const tests = ["playwright", "test", ...process.argv.slice (2)];

run ("npx", ["electron-forge", "package"], {...process.env, XI_BUILD: "test"});

if (windows)
  run ("npx", tests, process.env);
else
  run ("xvfb-run", ["-a", "npx", ...tests], process.env);
