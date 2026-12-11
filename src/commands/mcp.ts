import type { AddressInfo } from "node:net";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { flagString, parseArgs } from "../args.ts";
import { getEntry } from "../registry.ts";
import { createGatewayServer } from "../gateway.ts";
import { gatewayConfig, gatewayLogger, startGatewayHttp } from "../gateway-http.ts";
import { createMcpSession } from "../mcp-client.ts";

export async function mcpCmd(args: string[]): Promise<void> {
  const { flags } = parseArgs(args);
  const mountSpec = flagString(flags, "mount-spec");
  const config = gatewayConfig(flags);
  if (mountSpec !== undefined && config.transport !== "stdio")
    throw new Error("MCPFS requires the stdio transport.");
  const log = gatewayLogger(config);
  const session = createMcpSession({
    interactiveAuth: mountSpec === undefined,
    anonymousHttpOnly: mountSpec !== undefined,
  });
  let close: () => Promise<void>;
  if (config.transport === "http") {
    const gateway = await startGatewayHttp(config, { log, session });
    close = async () => {
      await gateway.close();
      await session.close();
    };
    const { port } = gateway.http.address() as AddressInfo;
    process.stderr.write(`spec MCP listening at http://${config.host}:${port}/mcp\n`);
  } else {
    const server =
      mountSpec === undefined
        ? createGatewayServer({ mode: config.mode }, config, { session })
        : createGatewayServer({ mode: "tools", toolsOnly: true }, config, {
            session,
            entries: () => {
              const entry = getEntry(mountSpec);
              return entry._section === "mcp" ? [entry] : [];
            },
          });
    await server.connect(new StdioServerTransport());
    close = async () => {
      await server.close();
      await session.close();
      log("stopped");
    };
    log("started", { transport: "stdio", mode: mountSpec === undefined ? config.mode : "tools" });
    process.stdin.once("end", () => void shutdown());
  }
  let stopping = false;
  async function shutdown(): Promise<void> {
    if (stopping) return;
    stopping = true;
    const timer = setTimeout(() => process.exit(1), 10_000);
    timer.unref();
    await close();
    clearTimeout(timer);
    process.off("SIGINT", shutdown);
    process.off("SIGTERM", shutdown);
  }
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
}
