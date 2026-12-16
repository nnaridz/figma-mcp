import http from "node:http";
import { BlockList } from "node:net";
import type { Duplex } from "node:stream";
import { Bridge } from "./bridge.js";
import { ToolDisabledError, assertEnabled } from "./tools/def.js";
import { toolsByName } from "./tools/registry.js";
import type { RpcRequest, RpcResponse } from "./types.js";
import { VERSION } from "./version.js";

const loopback = new BlockList();
loopback.addSubnet("127.0.0.0", 8, "ipv4");
loopback.addAddress("::1", "ipv6");

const isLoopbackRequest = (req: http.IncomingMessage): boolean => {
  const { remoteAddress, remoteFamily } = req.socket;
  return (
    remoteAddress !== undefined &&
    loopback.check(remoteAddress, remoteFamily === "IPv6" ? "ipv6" : "ipv4")
  );
};

/**
 * Leader owns the WebSocket bridge to Figma and serves the followers that share
 * it. Endpoints:
 *   /ws    — WebSocket upgrade for the Figma plugin
 *   /ping  — Health check, used by the election
 *   /files — Connected files, for a follower's list_files
 *   /rpc   — Forward a tool payload to the plugin
 */
export class Leader {
  private bridge: Bridge;
  private server: http.Server | null = null;

  constructor(
    private port: number,
    private host: string
  ) {
    this.bridge = new Bridge();
  }

  getBridge(): Bridge {
    return this.bridge;
  }

  start(): Promise<void> {
    return new Promise((resolve, reject) => {
      const server = http.createServer((req, res) => {
        if (req.url === "/ping" && req.method === "GET") {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ status: "ok", version: VERSION }));
          return;
        }

        // Only this machine's followers may reach the leader, whatever address the
        // plugin-facing port is bound to. Browsers attach an Origin header to every
        // POST; Node's fetch sends none.
        if (req.url === "/files" || req.url === "/rpc") {
          if (req.headers.origin !== undefined || !isLoopbackRequest(req)) {
            this.sendJSON(res, 403, { error: "Forbidden" });
            return;
          }
          if (req.url === "/files" && req.method === "GET") {
            this.sendJSON(res, 200, { data: this.bridge.listConnectedFiles() });
            return;
          }
          if (req.url === "/rpc" && req.method === "POST") {
            this.handleRPC(req, res);
            return;
          }
        }

        res.writeHead(404);
        res.end("Not found");
      });

      server.on("upgrade", (req: http.IncomingMessage, socket: Duplex, head: Buffer) => {
        const pathname = new URL(req.url ?? "", "http://localhost").pathname;
        if (pathname === "/ws") {
          this.bridge.handleUpgrade(req, socket, head);
        } else {
          socket.destroy();
        }
      });

      // Fail fast if port is already in use
      server.on("error", (err: NodeJS.ErrnoException) => {
        if (err.code === "EADDRINUSE") {
          reject(new Error(`Port ${this.port} already in use`));
        } else {
          console.error("Leader HTTP server error:", err);
          if (!this.server) reject(err); // reject if during startup
        }
      });

      server.listen(this.port, this.host, () => {
        this.server = server;
        console.error(`Leader listening on ${this.host}:${this.port}`);
        resolve();
      });
    });
  }

  /**
   * A follower already validated the call and reduced it to the plugin's wire
   * form, so this only picks the connection and relays. Tools that answer
   * without the plugin are never forwarded, and are rejected here.
   */
  private handleRPC(req: http.IncomingMessage, res: http.ServerResponse): void {
    let body = "";
    req.on("data", (chunk: Buffer) => {
      body += chunk.toString();
    });
    req.on("end", async () => {
      try {
        const rpcReq: RpcRequest = JSON.parse(body);
        const tool = toolsByName.get(rpcReq.tool);
        if (!tool) {
          this.sendJSON(res, 404, { error: `Unknown tool: ${rpcReq.tool}` });
          return;
        }
        if (tool.local) {
          this.sendJSON(res, 400, {
            error: `${tool.name} runs in the calling process and cannot be forwarded.`,
          });
          return;
        }

        // A follower registers what its own env allows, which can differ from
        // the process that owns the plugin connection.
        assertEnabled(tool);

        const resp = await this.bridge.sendWithParams(
          rpcReq.tool,
          rpcReq.nodeIds,
          rpcReq.params,
          rpcReq.fileKey
        );

        this.sendJSON(res, 200, resp.error ? { error: resp.error } : { data: resp.data });
      } catch (err) {
        if (err instanceof ToolDisabledError) {
          this.sendJSON(res, 403, { error: err.message });
          return;
        }
        this.sendJSON(res, 200, {
          error: err instanceof Error ? err.message : String(err),
        });
      }
    });
  }

  private sendJSON(res: http.ServerResponse, status: number, body: RpcResponse): void {
    res.writeHead(status, { "Content-Type": "application/json" });
    res.end(JSON.stringify(body));
  }

  stop(): void {
    this.bridge.close();
    if (this.server) {
      this.server.close();
      this.server = null;
    }
  }
}
