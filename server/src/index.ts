#!/usr/bin/env node

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { Node } from "./node.js";
import { Election } from "./election.js";
import { registerTools } from "./tools/registry.js";
import { VERSION } from "./version.js";

// Overridable so a fork/test instance can run beside a stock 1994 bridge
// without joining its leader election. The plugin must be built with the
// matching VITE_FIGMA_BRIDGE_WS URL (which must also be listed in the
// plugin manifest's networkAccess.allowedDomains).
function resolvePort(): number {
  const raw = process.env.FIGMA_BRIDGE_PORT;
  if (raw === undefined) return 1994;
  const port = Number(raw.trim());
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    // An explicitly set but invalid value must not silently join the stock
    // bridge on 1994 — fail loudly instead.
    console.error(`Invalid FIGMA_BRIDGE_PORT "${raw}" — expected an integer between 1 and 65535`);
    process.exit(1);
  }
  return port;
}
const PORT = resolvePort();

// The leader endpoints have no authentication and serve the open Figma
// documents, so by default only processes on this machine can reach them.
// Set an all-interfaces address (0.0.0.0 or ::) only when the plugin runs on
// another host, such as a VM or container setup. Followers reach the leader
// through localhost, so any address that localhost does not resolve to (a
// LAN IP, or another 127.x address) would leave them unable to find it.
const ALLOWED_HOSTS = ["127.0.0.1", "::1", "0.0.0.0", "::"];
function resolveHost(): string {
  const raw = process.env.FIGMA_BRIDGE_HOST;
  if (raw === undefined) return "127.0.0.1";
  const host = raw.trim();
  if (!ALLOWED_HOSTS.includes(host)) {
    console.error(
      `Invalid FIGMA_BRIDGE_HOST "${raw}" — expected one of ${ALLOWED_HOSTS.join(", ")}`
    );
    process.exit(1);
  }
  return host;
}
const HOST = resolveHost();

async function main(): Promise<void> {
  const node = new Node(PORT, HOST);
  const election = new Election(PORT, node);
  await election.start();

  let transport: StdioServerTransport | null = null;
  let shuttingDown = false;
  const shutdown = async (reason: string, code: number = 0): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.error(`Shutting down (${reason})...`);

    const force = setTimeout(() => {
      console.error("Shutdown timeout exceeded, forcing exit");
      process.exit(code);
    }, 5000);
    force.unref();

    election.stop();
    node.stop();
    if (transport) {
      try {
        await transport.close();
      } catch (err) {
        console.error("Transport close error:", err);
      }
    }
    process.exit(code);
  };

  process.stdin.on("end", () => void shutdown("stdin end"));
  process.stdin.on("close", () => void shutdown("stdin close"));

  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
  process.on("SIGHUP", () => void shutdown("SIGHUP"));

  process.on("uncaughtException", async (err) => {
    console.error("Uncaught exception:", err);
    await shutdown("uncaughtException", 1);
  });
  process.on("unhandledRejection", (reason) => {
    console.error("Unhandled rejection:", reason);
  });

  const server = new McpServer(
    {
      name: "figma-bridge",
      version: VERSION,
    },
    {
      instructions: [
        "Figma MCP Bridge V2 — Autonomous Design Intelligence workflow:",
        "1. DISCOVER & DIRECT: Call get_design_guidance, search_references, and retrieve_design_memory before building substantial UI.",
        "2. BUILD FAST: Prefer create_tree to create complete styled auto-layout screens/components in ONE call instead of dozens of low-level create_* calls.",
        "3. VISUAL VERIFICATION (MANDATORY): After creating or editing, call snapshot_design and render_design (which returns inline PNG images + audit_design structural checks). Never declare a design done without visually inspecting the rendered image.",
        "4. REFINE & PROTECT: Fix concrete visual/structural defects in one call via batch_update_nodes, re-render to verify, and use restore_design_snapshot if an iteration regresses.",
        "5. LEARN: Persist validated recipes via save_design_pattern and mistakes via record_design_failure.",
      ].join("\n"),
    }
  );

  registerTools(server, node);

  console.error(`Starting MCP server (role: ${node.roleName})`);

  transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((err) => {
  console.error("Fatal error:", err);
  process.exit(1);
});
