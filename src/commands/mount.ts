import { spawn, spawnSync } from "node:child_process";
import { readFileSync, readdirSync, realpathSync } from "node:fs";
import { resolve } from "node:path";
import { validateMountEndpoint } from "../mcp-client.ts";
import { getEntry } from "../registry.ts";
import { isStandaloneBinary } from "../runtime.ts";
import { assertSpecName } from "../sources.ts";

function mountType(directory: string): string | undefined {
  const escaped = directory.replace(
    /[\\ \t\n]/g,
    (c) => "\\" + c.charCodeAt(0).toString(8).padStart(3, "0")
  );
  const entry = readFileSync("/proc/self/mountinfo", "utf8")
    .split("\n")
    .findLast((line) => line.split(" ")[4] === escaped);
  return entry?.split(" - ")[1]?.split(" ").slice(0, 2).join(" ");
}

export async function mountCmd(name: string, path: string): Promise<void> {
  if (process.platform !== "linux")
    throw new Error("Experimental MCPFS mounts require Linux. On Windows, run spec inside WSL2.");
  assertSpecName(name);
  const entry = getEntry(name);
  if (entry._section !== "mcp") throw new Error("Mount requires a registered MCP server.");
  validateMountEndpoint(entry);
  const directory = realpathSync(path);
  if (mountType(directory) || readdirSync(directory).length)
    throw new Error("Choose an empty directory that is not already mounted.");
  const entrypoint = isStandaloneBinary() ? [] : [resolve(process.argv[1]!)];
  const child = spawn(
    "mcpfs-fusefs",
    [
      "mount",
      "stdio://",
      directory,
      "--",
      process.execPath,
      ...entrypoint,
      "mcp",
      `--mount-spec=${name}`,
    ],
    { detached: true, stdio: "inherit" }
  );

  function stop(): void {
    if (mountType(directory) === "fuse mcpfs") {
      const result = spawnSync("fusermount3", ["-u", "--", directory], { stdio: "inherit" });
      if (result.error) process.stderr.write(result.error.message + "\n");
      return;
    }
    // Discovery can still be running before FUSE attaches. Stop the isolated process group.
    if (child.pid) {
      try {
        process.kill(-child.pid, "SIGTERM");
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
      }
    }
  }
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  process.on("SIGHUP", stop);
  try {
    await new Promise<void>((accept, reject) => {
      child.once("error", (error: NodeJS.ErrnoException) =>
        reject(
          error.code === "ENOENT"
            ? new Error("Install upstream mcpfs-fusefs and put it on PATH.")
            : error
        )
      );
      child.once("exit", (code, signal) =>
        code === 0 ? accept() : reject(new Error(`mcpfs-fusefs exited with ${signal ?? code}`))
      );
    });
  } finally {
    process.off("SIGINT", stop);
    process.off("SIGTERM", stop);
    process.off("SIGHUP", stop);
  }
}
