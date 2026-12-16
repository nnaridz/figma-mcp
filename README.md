# figma-mcp

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Node.js](https://img.shields.io/badge/Node.js-%3E%3D20-339933.svg)](https://nodejs.org/)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.6-3178C6.svg)](https://www.typescriptlang.org/)
[![Bun](https://img.shields.io/badge/Bun-package%20manager-000000.svg)](https://bun.sh/)

An enhanced, independently maintained Model Context Protocol (MCP) server and Figma Desktop plugin that give AI agents direct read, write, batch authoring, structural auditing, visual inspection, and snapshot rollback capabilities inside live Figma files — without using the Figma REST API.

> [!NOTE]
> Requires the **Figma Desktop app** (macOS or Windows). Figma in the browser does not support importing local development plugins.

---

## Contents

- [What It Does](#what-it-does)
- [Why This Version Exists](#why-this-version-exists)
- [Key Features](#key-features)
- [Improvements Over Upstream](#improvements-over-upstream)
- [Feature Comparison](#feature-comparison)
- [Architecture and Communication Flow](#architecture-and-communication-flow)
- [Installation and Prerequisites](#installation-and-prerequisites)
- [Quick Start](#quick-start)
- [MCP Client Configuration](#mcp-client-configuration)
- [Available Tools (77)](#available-tools-77)
- [Practical and Batch Operation Examples](#practical-and-batch-operation-examples)
- [Known Limitations](#known-limitations)
- [Troubleshooting](#troubleshooting)
- [Contributing](#contributing)
- [Credits and Upstream Attribution](#credits-and-upstream-attribution)
- [License](#license)

---

## What It Does

`figma-mcp` connects AI tools (Cursor, Claude Desktop, Windsurf, Gemini/Antigravity, or any stdio MCP client) directly to one or more open files in the Figma Desktop app over a local WebSocket bridge (`ws://localhost:1994/ws`). Because every operation executes through Figma's Plugin API inside the open editor rather than the Figma REST API, it avoids REST API rate limits, requires no personal access tokens, and supports live read/write workflows across **Figma Design**, **FigJam**, and **Dev Mode** (read-only).

## Why This Version Exists

While the upstream `figma-mcp-bridge` project solves REST API rate limits with a solid multi-file WebSocket and leader/follower foundation, complex AI-driven UI authoring exposes practical bottlenecks when an agent builds or refines full screens:

1. **Sequential round-trip overhead:** Creating a styled auto-layout card with nested frames, text, gradients, shadows, and images via single-node `create_*` and `set_*` calls requires dozens of sequential MCP tool calls and plugin round-trips.
2. **Text-only screenshot payloads:** Returning screenshots as raw base64 inside a JSON string forces models to parse text rather than inspecting native multimodal MCP image blocks.
3. **Silent layout and contrast defects:** Without automated structural checks, agents can leave clipped children, zero-size layers, overflowing text boxes, or low-contrast text undetected.
4. **Risky iterative edits:** Multi-step visual refinements lacked built-in non-destructive node snapshots for instant rollback on regression.
5. **Monolithic server definitions:** Maintaining all schemas and tool registrations in two 1,500-line files made schema alignment, strict MCP client compatibility, and compile-time plugin parity harder to guarantee.

`figma-mcp` addresses these gaps directly while preserving compatibility with multi-file `fileKey` routing and multi-client leader/follower coordination.

## Key Features

- **77 MCP tools** covering document inspection, declarative tree creation, batch node updates, deterministic structural auditing, multimodal rendering, design snapshots, component/variant authoring, prototype flows, Figma Motion beta APIs, FigJam, and local design guidance/memory.
- **Declarative single-call tree authoring (`create_tree`):** Builds up to 2,000 nested `FRAME`, `TEXT`, `RECTANGLE`, `ELLIPSE`, `SVG`, and `IMAGE` nodes in one round-trip with auto-layout, sizing (`FIXED`/`HUG`/`FILL`/`absolute`), paint stacks, gradients, effects, parallel font preloading, and atomic rollback if any node fails.
- **Batch node patching (`batch_update_nodes`):** Patches up to 500 existing nodes in a single round-trip, pre-fetching nodes and loading fonts in parallel with per-node success/error reporting.
- **Multimodal render + structural audit (`render_design`, `get_screenshot`, `audit_design`):** Emits native MCP `image` content blocks for PNG/JPG exports alongside deterministic checks for degenerate sizes, clipped children, tiny/truncated text, WCAG contrast against opaque ancestor fills, empty containers, and sibling overlaps.
- **Non-destructive snapshots (`snapshot_design`, `restore_design_snapshot`, `list_design_snapshots`):** Clones target nodes into hidden locked page backups with parent, z-order, and coordinate metadata for safe rollback.
- **Local design guidance, references, and memory:** Built-in domain skills, 100-point critic rubric, curated reference catalogs, local reference indexing, and persistent JSON memory (`memory.json` / `references.json`) with evidence ranking.
- **Multi-file & multi-client support:** Connect multiple open Figma files simultaneously (`fileKey` targeting) and share one WebSocket bridge across multiple AI clients via automatic Leader/Follower election.
- **Native Figma-themed minimal plugin UI:** Uses `themeColors: true` and Figma CSS variables (`--figma-color-*`) to adapt automatically to Figma Light and Dark modes in a compact `260×96` (`260×36` collapsed) window.

## Improvements Over Upstream

### Architectural & Agent Workflow Improvements

- **Fewer round-trips for complex builds (`create_tree`, `batch_update_nodes`, `render_design`):** Replaces long chains of `create_frame` → `create_text` → `set_auto_layout` → `set_solid_fill` → `set_effects` with one declarative call (`create_tree`), consolidates multi-node critique fixes into one call (`batch_update_nodes`), and combines PNG rendering with structural auditing in parallel (`render_design` runs `get_screenshot` + `audit_design` via `Promise.all`).
- **Native multimodal vision blocks:** `formatScreenshotResult` extracts PNG/JPG exports into MCP `{ type: "image", data, mimeType }` content blocks and strips raw base64 from the JSON metadata block, avoiding large base64 text payloads in model context.
- **Built-in MCP workflow instructions:** `McpServer` publishes concise workflow guidance (`get_design_guidance` → `create_tree` → `snapshot_design` + `render_design` → `batch_update_nodes` → memory persistence) so MCP clients discover the high-leverage path automatically.
- **Strict-client-safe Zod schemas:** `create_tree` and `batch_update_nodes` advertise flat JSON-Schema-safe shapes (no `$ref`/`z.lazy` or `z.tuple` in the published MCP schema) for strict clients such as Gemini/Antigravity while still enforcing full recursive Zod validation in `validate`.
- **Shared wire contract & compile-time parity:** Extracted monolithic `schema.ts` and `tools.ts` into `server/src/protocol/` (shared with the plugin via `@protocol`), domain modules under `server/src/tools/`, and startup parity verification (`assertPluginParity()`), ensuring server and plugin tool sets cannot drift silently.
- **Atomic failure & partial-batch resilience:** `buildTree` removes any partially created siblings if a nested node throws during `create_tree`; `batchUpdateNodes` isolates failures per `nodeId` and reports `{ total, succeeded, failed, results }`.

## Feature Comparison

| Capability                                    | Upstream `figma-mcp-bridge` (v0.0.29)                                                 | `figma-mcp` (This Repository)                                                                   |
| --------------------------------------------- | ------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| Live WebSocket bridge (no REST API limits)    | Yes (`ws://localhost:1994/ws`)                                                        | Yes (inherited)                                                                                 |
| Multi-file routing (`fileKey` + `list_files`) | Yes                                                                                   | Yes (inherited)                                                                                 |
| Leader/Follower multi-client election         | Yes                                                                                   | Yes (inherited)                                                                                 |
| Total MCP tools                               | 60                                                                                    | **77** (+17 new tools)                                                                          |
| Single-call declarative tree creation         | No (`create_*` / `import_html_layers` only)                                           | **`create_tree`** (up to 2,000 nodes, atomic rollback, parallel font preload)                   |
| Multi-node heterogeneous batch patching       | Homogeneous only (`set_node_properties`, `set_node_constraints`, `apply_paint_style`) | **`batch_update_nodes`** (up to 500 mixed patches in 1 round-trip)                              |
| Screenshot response format                    | Base64 string inside JSON text                                                        | **Multimodal MCP `image` blocks** + clean metadata                                              |
| Combined render + structural audit            | Separate calls                                                                        | **`render_design`** (parallel PNG + `audit_design` in 1 MCP call)                               |
| Deterministic structural & WCAG audit         | No                                                                                    | **`audit_design`** (0–100 score, clipping, contrast, overlap, text checks)                      |
| Node snapshot & rollback                      | No                                                                                    | **`snapshot_design`**, **`restore_design_snapshot`**, **`list_design_snapshots`**               |
| Design guidance, references & memory          | No                                                                                    | **10 local tools** (`get_design_guidance`, `search_references`, `retrieve_design_memory`, etc.) |
| Server protocol & tool architecture           | Monolithic `schema.ts` + `tools.ts`                                                   | Modular `protocol/`, `tools/`, `io/`, `intelligence/` + `assertPluginParity()`                  |
| Plugin UI                                     | Hardcoded dark navy (`320×180`) with sponsor banner                                   | Minimal Figma-native theme (`themeColors: true`, `260×96` / `260×36`)                           |

## Architecture and Communication Flow

### Repository Layout

```text
figma-mcp/
├── plugin/                     # Figma Desktop plugin (TypeScript / React / Vite)
│   ├── manifest.json           # Plugin manifest (Figma Design, Dev Mode, FigJam)
│   └── src/
│       ├── main/               # Figma sandbox handlers
│       │   ├── code.ts         # Dispatcher, UI lifecycle, core handlers
│       │   ├── tree.ts         # buildTree (create_tree) & batchUpdateNodes
│       │   ├── audit.ts        # auditDesignTree structural & contrast checks
│       │   ├── snapshots.ts    # Page-persisted design snapshots & restore
│       │   ├── paint.ts        # Hex parsing & gradient matrix helpers
│       │   ├── prototype.ts    # Reaction scanning & BFS flow tracing
│       │   └── serializer.ts   # Node serialization for read tools
│       ├── ui/                 # Minimal Figma-themed React UI (WebSocket relay)
│       └── html-figma/         # Vendored html-to-figma renderer (MIT)
└── server/                     # MCP server (TypeScript / Node.js)
    └── src/
        ├── index.ts            # CLI entry point, env config, MCP server setup
        ├── bridge.ts           # WebSocket server keyed by fileKey
        ├── leader.ts           # Leader HTTP server (/ws, /ping, /files, /rpc)
        ├── follower.ts         # Follower HTTP RPC proxy to leader
        ├── node.ts             # Dynamic leader/follower role switcher
        ├── election.ts         # Leader election & health monitoring
        ├── types.ts            # Server role enum & protocol re-exports
        ├── protocol/           # Shared wire types, PLUGIN_TOOLS, TreeNodeSpec
        ├── tools/              # Domain tool definitions, registry, BridgeHost
        ├── io/                 # Workspace-confined file reads/writes & HTTP image fetch
        └── intelligence/       # Design skills, rubric, reference & memory stores
```

### Runtime Flow

```text
┌──────────────────────────────────────────────────────────┐
│                 Figma Desktop App                        │
│  ┌────────────────────────────────────────────────────┐  │
│  │  Plugin Sandbox (main/code.ts, tree.ts, audit.ts)  │  │
│  └─────────────────────────▲──────────────────────────┘  │
│                            │ postMessage                 │
│  ┌─────────────────────────▼──────────────────────────┐  │
│  │  Plugin UI (React + native Figma themeColors)      │  │
│  └─────────────────────────▲──────────────────────────┘  │
└────────────────────────────┼─────────────────────────────┘
                             │ WebSocket (ws://localhost:1994/ws?fileKey=...)
                             ▼
┌──────────────────────────────────────────────────────────┐
│                Leader MCP Server (:1994)                 │
│  • Bridge: manages WebSocket connections per fileKey     │
│  • HTTP endpoints: /ws (plugin), /ping, /files, /rpc     │
│  • Local tools: intelligence/*, render_design, io/*      │
└────────────────────▲─────────────────────────▲───────────┘
                     │ HTTP /rpc               │ HTTP /rpc
         ┌───────────┴──────────┐  ┌───────────┴──────────┐
         │  Follower MCP Server │  │  Follower MCP Server │
         └───────────▲──────────┘  └───────────▲──────────┘
                     │ stdio MCP               │ stdio MCP
         ┌───────────┴──────────┐  ┌───────────┴──────────┐
         │    AI Client #1      │  │    AI Client #2      │
         └──────────────────────┘  └──────────────────────┘
```

- **Local tools** (`list_files`, `render_design`, `save_screenshots`, and the 10 `intelligence` tools) execute in the MCP server process (`render_design` and `save_screenshots` invoke forwarded `get_screenshot` / `audit_design` calls through `BridgeHost`).
- **Forwarded tools** are validated by Zod on the receiving process, prepared on the server if local file/URL I/O is needed (`create_image`, `create_svg`, `import_html_layers`, `create_tree`, `batch_update_nodes`), and relayed to the leader and target Figma plugin over WebSocket.
- **Loopback isolation:** The leader binds to `127.0.0.1` by default and rejects `/files` and `/rpc` requests that carry a browser `Origin` header or originate outside loopback.

---

## Installation and Prerequisites

- **Figma Desktop app** (macOS or Windows)
- **Node.js** `>=20.0.0` (`.nvmrc` targets Node `24`)
- **Bun** (package manager and build runner)

### 1. Clone and Build

```bash
git clone https://github.com/nnaridz/figma-mcp.git
cd figma-mcp

# Install root formatting hooks (optional for runtime, used by dev workflow)
bun install

# Build the MCP server
cd server && bun install && bun run build

# Build the Figma plugin
cd ../plugin && bun install && bun run build
```

Verify both builds and formatting from the repo root:

```bash
bun run check
```

## Quick Start

1. **Import the plugin into Figma Desktop:**
   Open Figma Desktop → `Plugins` → `Development` → `Import plugin from manifest...` and select `plugin/manifest.json` from your local `figma-mcp` directory.
2. **Configure your MCP client** to point to `server/dist/index.js` (see [MCP Client Configuration](#mcp-client-configuration)).
3. **Open a Figma Design file or FigJam board** and run **Figma MCP Bridge** from `Plugins > Development`.
4. **Verify connection:** The compact plugin bar shows `Connected` with a green indicator dot, the active file name, and selection count.

To work across multiple Figma files at the same time, open the plugin in each file. Your AI client can call `list_files` and pass `fileKey` to target a specific document.

## MCP Client Configuration

Add `figma-mcp` to your MCP client configuration (Cursor, Claude Desktop, Windsurf, Gemini/Antigravity, etc.):

```json
{
  "mcpServers": {
    "figma-mcp": {
      "command": "node",
      "args": ["/absolute/path/to/figma-mcp/server/dist/index.js"]
    }
  }
}
```

### Optional Environment Variables

| Variable                         | Default               | Purpose                                                                                                                                                                                     |
| -------------------------------- | --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `FIGMA_BRIDGE_PORT`              | `1994`                | Override the leader HTTP/WebSocket port (`1`–`65535`). If changed, rebuild the plugin with `VITE_FIGMA_BRIDGE_WS=ws://localhost:<port>/ws` and allow that origin in `plugin/manifest.json`. |
| `FIGMA_BRIDGE_HOST`              | `127.0.0.1`           | Bind address for the leader (`127.0.0.1`, `::1`, `0.0.0.0`, or `::`). Keep `127.0.0.1` unless running inside a VM or container on a trusted network.                                        |
| `FIGMA_BRIDGE_ENABLE_RUN_SCRIPT` | unset (off)           | Set to `"1"` to register and enable `run_script` in every MCP client config sharing the bridge.                                                                                             |
| `FIGMA_BRIDGE_DATA_DIR`          | `~/.figma-mcp-bridge` | Directory for persistent local `memory.json` and `references.json` files.                                                                                                                   |

Example with `run_script` enabled:

```json
{
  "mcpServers": {
    "figma-mcp": {
      "command": "node",
      "args": ["/absolute/path/to/figma-mcp/server/dist/index.js"],
      "env": {
        "FIGMA_BRIDGE_ENABLE_RUN_SCRIPT": "1"
      }
    }
  }
}
```

---

## Available Tools (77)

All forwarded and multi-file-aware tools accept an optional `fileKey` parameter. When only one Figma file is connected, `fileKey` is optional; when multiple files are connected, use `list_files` to discover their keys.

### Read & Inspection

| Tool                 | Description                                                                                      | Dev Mode / FigJam                            |
| -------------------- | ------------------------------------------------------------------------------------------------ | -------------------------------------------- |
| `list_files`         | List all currently connected Figma/FigJam files (`fileKey`, `fileName`)                          | All (local)                                  |
| `get_document`       | Get the current page document tree                                                               | Design, Dev Mode, FigJam                     |
| `get_selection`      | Get currently selected nodes                                                                     | Design, Dev Mode, FigJam                     |
| `get_node`           | Get a specific node by ID (`4029:12345` or `I...;...`), optionally with `includePrototype: true` | Design, Dev Mode, FigJam                     |
| `get_layout_tree`    | Read absolute node transforms and layout bounds under a `rootId`                                 | Design, Dev Mode, FigJam                     |
| `get_design_context` | Get a depth-limited tree (default depth `2`) optimized for design context                        | Design, Dev Mode, FigJam                     |
| `get_metadata`       | Get file name, pages list, and current page info                                                 | Design, Dev Mode, FigJam                     |
| `get_styles`         | Get local paint, text, effect, and grid styles                                                   | Design, Dev Mode, FigJam (limited in FigJam) |
| `get_variable_defs`  | Get local variable collections, modes, and values                                                | Design, Dev Mode, FigJam                     |

### Declarative Tree & Batching

| Tool                 | Description                                                                                                                 | Notes                                                  |
| -------------------- | --------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------ |
| `create_tree`        | Create an entire styled node tree (`FRAME`, `TEXT`, `RECTANGLE`, `ELLIPSE`, `SVG`, `IMAGE`) in one call (up to 2,000 nodes) | Design only; atomic rollback on failure                |
| `batch_update_nodes` | Patch up to 500 existing nodes in one call with per-node success/error reporting                                            | Design / FigJam (unsupported node props fail per item) |

### Design Audit, Rendering & Screenshots

| Tool               | Description                                                                                                                   | Notes                    |
| ------------------ | ----------------------------------------------------------------------------------------------------------------------------- | ------------------------ |
| `render_design`    | Export PNG (default `scale: 2`) as multimodal MCP image blocks and optionally run `audit_design` in parallel (`includeAudit`) | Design, Dev Mode, FigJam |
| `audit_design`     | Run deterministic structural and WCAG contrast checks on a subtree (`0–100` `structuralScore`, `passed`, `issues`)            | Design, Dev Mode, FigJam |
| `get_screenshot`   | Export selected or specified nodes as `PNG`, `SVG`, `JPG`, or `PDF` (multimodal image blocks for PNG/JPG)                     | Design, Dev Mode, FigJam |
| `save_screenshots` | Export and write screenshots directly to workspace-local files (metadata only, no base64 in response)                         | Design, Dev Mode, FigJam |

### Design Snapshots

| Tool                      | Description                                                                                             | Notes                    |
| ------------------------- | ------------------------------------------------------------------------------------------------------- | ------------------------ |
| `snapshot_design`         | Save a hidden, locked clone of a node on the current page with parent, z-order, and coordinate metadata | Design, FigJam           |
| `restore_design_snapshot` | Restore a saved snapshot back to its original parent, z-order, and coordinates                          | Design, FigJam           |
| `list_design_snapshots`   | List active snapshots stored on the current page                                                        | Design, Dev Mode, FigJam |

### Properties, Fills, Layout & Components

| Tool                         | Description                                                                                                        | Notes                                                  |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------ |
| `set_text_content`           | Update text on `TEXT` nodes or FigJam `STICKY` / `SHAPE_WITH_TEXT` sublayers (accepts `text` or `characters`)      | Design, FigJam                                         |
| `set_text_properties`        | Patch font family/style, size, alignment, auto-resize, line height, letter spacing, color, and bounds              | Design, FigJam (alignment/auto-resize are `TEXT`-only) |
| `set_node_properties`        | Patch name, x/y, width/height, rotation, opacity, visibility, corner radius (single `nodeId` or batch `nodeIds`)   | Design, FigJam                                         |
| `set_node_constraints`       | Set native `horizontal` / `vertical` constraints (`MIN`, `MAX`, `CENTER`, `STRETCH`, `SCALE`) on one or many nodes | Design only                                            |
| `set_node_visibility`        | Batch show/hide nodes (`items: [{ nodeId, visible }]`), returning previous visibility                              | Design, FigJam                                         |
| `set_auto_layout`            | Configure auto-layout mode, gap, wrap spacing, padding, alignment, and sizing on a frame                           | Design only (`SECTION` unsupported)                    |
| `apply_paint_style`          | Link a local Paint Style ID (`fill` or `stroke`) without flattening the style reference (`nodeId` or `nodeIds`)    | Design only                                            |
| `set_solid_fill`             | Replace fill or stroke with a solid hex color + opacity (`hex`/`fillHex`, `opacity`/`fillOpacity`)                 | Design, FigJam                                         |
| `set_gradient_fill`          | Replace fill or stroke with a `LINEAR`, `RADIAL`, `ANGULAR`, or `DIAMOND` gradient                                 | Design, FigJam                                         |
| `set_effects`                | Replace a node's effects list (`DROP_SHADOW`, `INNER_SHADOW`, `LAYER_BLUR`, `BACKGROUND_BLUR`)                     | Design, FigJam                                         |
| `set_stroke_properties`      | Patch `strokeWeight`, `strokeAlign`, `dashPattern`, `strokeCap`, and `strokeJoin`                                  | Design, FigJam                                         |
| `create_component_from_node` | Convert an eligible node into a Figma `COMPONENT` in place (returns new `nodeId`)                                  | Design only                                            |
| `combine_as_variants`        | Combine 2+ `COMPONENT` nodes into a `COMPONENT_SET` laid out in a `ROW` or `COLUMN`                                | Design only                                            |

### Node Creation & Import

| Tool                     | Description                                                                                  | Notes          |
| ------------------------ | -------------------------------------------------------------------------------------------- | -------------- |
| `create_page`            | Create a new page, optionally switching to it (`setAsCurrent`)                               | Design, FigJam |
| `create_frame`           | Create a frame, optionally under `parentId`                                                  | Design         |
| `create_section`         | Create a named section container                                                             | Design, FigJam |
| `create_text`            | Create a text node (defaults to `Inter Regular`)                                             | Design, FigJam |
| `create_shape`           | Create a `RECTANGLE`, `ELLIPSE`, or `LINE`                                                   | Design, FigJam |
| `create_shape_with_text` | Create a FigJam `SHAPE_WITH_TEXT` node with optional fill, stroke, and text color            | FigJam         |
| `create_image`           | Create an image-backed rectangle from a workspace path, URL, or data URI                     | Design, FigJam |
| `create_svg`             | Insert raw `<svg>` markup or a workspace SVG file (max 2 MiB) as editable vectors            | Design, FigJam |
| `import_html_layers`     | Import an `html-figma` JSON layer file from inside the server workspace into a wrapper frame | Design         |
| `create_sticky`          | Create a sticky note (`isWideWidth` optional)                                                | FigJam         |
| `create_connector`       | Create a connector between nodes or coordinates with anchor sides                            | FigJam         |

### Arrangement, Hierarchy & Viewport

| Tool                        | Description                                                                                | Notes                           |
| --------------------------- | ------------------------------------------------------------------------------------------ | ------------------------------- |
| `duplicate_nodes`           | Duplicate one or more nodes in place                                                       | Design, FigJam                  |
| `duplicate_with_offset`     | Duplicate nodes and shift each duplicate by `(offsetX, offsetY)`                           | Design, FigJam                  |
| `fit_to_content`            | Resize a `SECTION` to tightly wrap its children plus `padding`                             | Design, FigJam (`SECTION` only) |
| `distribute_horizontally`   | Evenly space 3+ nodes horizontally (outermost stay fixed)                                  | Design, FigJam                  |
| `distribute_vertically`     | Evenly space 3+ nodes vertically (outermost stay fixed)                                    | Design, FigJam                  |
| `align_to_grid`             | Snap node `x`/`y` positions to `gridSize`                                                  | Design, FigJam                  |
| `place_below`               | Position a node below a reference node with `gap` and `start`/`center` alignment           | Design, FigJam                  |
| `place_right_of`            | Position a node to the right of a reference node with `gap` and `start`/`center` alignment | Design, FigJam                  |
| `reparent_nodes`            | Move one or more nodes into another parent                                                 | Design, FigJam                  |
| `group_nodes`               | Group nodes sharing a parent (or explicit `parentId`)                                      | Design, FigJam                  |
| `ungroup_node`              | Ungroup a group or frame, moving children to its parent                                    | Design, FigJam                  |
| `set_selection`             | Set or clear (`[]`) the current page selection                                             | Design, Dev Mode, FigJam        |
| `scroll_and_zoom_into_view` | Frame the given nodes in the viewport                                                      | Design, Dev Mode, FigJam        |
| `delete_nodes`              | Delete nodes (requires explicit `confirm: true`)                                           | Design, FigJam                  |

### Prototyping & Motion Beta API

| Tool                           | Description                                                                                    | Notes            |
| ------------------------------ | ---------------------------------------------------------------------------------------------- | ---------------- |
| `get_prototype_connections`    | Scan reactions on a node/page and descendants with resolved names, screens, and variables      | Design, Dev Mode |
| `trace_prototype_flow`         | Breadth-first screen-to-screen navigation trace from a starting node                           | Design, Dev Mode |
| `set_reactions`                | Replace all prototype reactions on a node and return `previousReactions`                       | Design only      |
| `get_motion_styles`            | List available Figma Motion preset styles (beta)                                               | Design           |
| `get_node_motion`              | Read `animationStyles`, `animations`, `manualKeyframeTracks`, and `timelines` on a node (beta) | Design           |
| `apply_animation_style`        | Apply a preset animation style to a node (beta)                                                | Design           |
| `remove_animation_style`       | Remove one or all applied animation styles from a node (beta)                                  | Design           |
| `apply_manual_keyframe_track`  | Apply or replace a manual keyframe track on a property/paint/effect field (beta)               | Design           |
| `remove_manual_keyframe_track` | Remove a manual keyframe track from a field (beta)                                             | Design           |
| `set_timeline_duration`        | Set timeline duration in seconds (beta)                                                        | Design           |

### Design Intelligence, References & Memory (Server-Local)

| Tool                        | Description                                                                                                   |
| --------------------------- | ------------------------------------------------------------------------------------------------------------- |
| `get_design_guidance`       | Load domain skills, construction recipes, token defaults, and the 100-point `VISUAL_CRITIC_RUBRIC`            |
| `search_references`         | Search curated public design reference catalogs and local indexed references (optional `includeImages: true`) |
| `ingest_reference`          | Index a workspace screenshot path (confined to cwd) or URL with structured visual analysis                    |
| `save_reference_collection` | Save or update a named mood-board collection of reference IDs                                                 |
| `get_reference_collection`  | Retrieve a named reference collection and its entries                                                         |
| `retrieve_design_memory`    | Query persisted patterns, preferences, project tokens, failures, and evaluations ranked by evidence level     |
| `save_design_pattern`       | Persist a reusable component/token recipe                                                                     |
| `record_design_failure`     | Persist a failure root cause and avoidance rule                                                               |
| `record_design_feedback`    | Persist user preferences, project rules, or evaluation results                                                |
| `remove_design_memory`      | Delete a stored memory entry by ID                                                                            |

### Sandbox Script (Opt-In)

| Tool         | Description                                                                                                                                             | Notes          |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------- |
| `run_script` | Execute async Plugin API JavaScript with `figma` in scope; requires `FIGMA_BRIDGE_ENABLE_RUN_SCRIPT=1` and `allowRemove: true` when calling `.remove()` | Design, FigJam |

---

## Practical and Batch Operation Examples

### 1. Build a Complete Styled Screen/Card in One Call (`create_tree`)

Instead of chaining `create_frame` + `set_auto_layout` + `create_text` + `set_effects` + `set_solid_fill`, send one tree specification. `create_tree` preloads every required font in parallel and returns `rootId` plus an `ids` map for every named node:

```json
{
  "tool": "create_tree",
  "arguments": {
    "root": {
      "type": "FRAME",
      "name": "PricingCard",
      "width": 320,
      "fill": "#141416",
      "stroke": { "paint": "#2A2A32", "weight": 1, "align": "INSIDE" },
      "cornerRadius": 16,
      "layout": {
        "mode": "VERTICAL",
        "gap": 16,
        "padding": 24,
        "align": "START",
        "crossAlign": "START"
      },
      "effects": [
        {
          "type": "DROP_SHADOW",
          "hex": "#000000",
          "opacity": 0.25,
          "x": 0,
          "y": 8,
          "blur": 24
        }
      ],
      "children": [
        {
          "type": "TEXT",
          "name": "PlanTitle",
          "fill": "#F4F4F5",
          "sizingH": "FILL",
          "text": {
            "characters": "Pro Workspace",
            "family": "Inter",
            "style": "Semi Bold",
            "size": 18,
            "lineHeight": 24
          }
        },
        {
          "type": "FRAME",
          "name": "PrimaryButton",
          "height": 40,
          "sizingH": "FILL",
          "cornerRadius": 10,
          "fill": {
            "type": "LINEAR",
            "angle": 90,
            "stops": [
              { "position": 0, "hex": "#3B82F6" },
              { "position": 1, "hex": "#2563EB" }
            ]
          },
          "layout": {
            "mode": "HORIZONTAL",
            "padding": [0, 16, 0, 16],
            "align": "CENTER",
            "crossAlign": "CENTER"
          },
          "children": [
            {
              "type": "TEXT",
              "name": "ButtonLabel",
              "fill": "#FFFFFF",
              "text": {
                "characters": "Upgrade plan",
                "family": "Inter",
                "style": "Medium",
                "size": 14,
                "lineHeight": 20
              }
            }
          ]
        }
      ]
    }
  }
}
```

### 2. Snapshot, Visually Verify, and Batch-Refine (`snapshot_design` → `render_design` → `batch_update_nodes`)

1. Save a rollback checkpoint before editing:
   ```json
   {
     "tool": "snapshot_design",
     "arguments": { "nodeId": "104:12", "label": "before-contrast-pass" }
   }
   ```
2. Render the PNG and run structural checks together in one round-trip:
   ```json
   {
     "tool": "render_design",
     "arguments": { "nodeIds": ["104:12"], "scale": 2, "includeAudit": true }
   }
   ```
3. Patch multiple nodes in a single round-trip with `batch_update_nodes` (up to 500 patches per call):
   ```json
   {
     "tool": "batch_update_nodes",
     "arguments": {
       "updates": [
         {
           "nodeId": "104:13",
           "fill": "#E4E4E7",
           "text": { "size": 20, "lineHeight": 28 }
         },
         {
           "nodeId": "104:14",
           "cornerRadius": 8,
           "stroke": { "paint": "#3F3F46", "weight": 1, "align": "INSIDE" }
         },
         {
           "nodeId": "104:15",
           "opacity": 0.9,
           "visible": true
         }
       ]
     }
   }
   ```
4. If an edit regresses visual quality, roll back cleanly:
   ```json
   {
     "tool": "restore_design_snapshot",
     "arguments": { "snapshotId": "snap_..." }
   }
   ```

### 3. Single-Tool Batch Helpers

- **Batch property update (`set_node_properties`):**
  ```json
  {
    "tool": "set_node_properties",
    "arguments": {
      "nodeIds": ["12:10", "12:11", "12:12"],
      "opacity": 0.85,
      "cornerRadius": 12
    }
  }
  ```
- **Batch constraint assignment (`set_node_constraints`):**
  ```json
  {
    "tool": "set_node_constraints",
    "arguments": {
      "nodeIds": ["12:10", "12:11"],
      "horizontal": "STRETCH",
      "vertical": "MIN"
    }
  }
  ```
- **Batch visibility toggle (`set_node_visibility`):**
  ```json
  {
    "tool": "set_node_visibility",
    "arguments": {
      "items": [
        { "nodeId": "12:10", "visible": false },
        { "nodeId": "12:11", "visible": true }
      ]
    }
  }
  ```
- **Batch export to disk (`save_screenshots`):**
  ```json
  {
    "tool": "save_screenshots",
    "arguments": {
      "format": "PNG",
      "scale": 2,
      "items": [
        { "nodeId": "104:12", "outputPath": "exports/pricing-card.png" },
        { "nodeId": "104:30", "outputPath": "exports/header.svg", "format": "SVG" }
      ]
    }
  }
  ```

---

## Known Limitations

- **Figma Desktop required:** Browser Figma cannot load local development plugins.
- **No style or variable creation:** `get_styles`, `get_variable_defs`, and `apply_paint_style` read and link existing local styles/variables; creating new Figma Styles or Variables is not implemented.
- **No external team library component imports:** `create_component_from_node` and `combine_as_variants` operate on local nodes in the active document.
- **No mixed-range text styling:** `create_tree`, `batch_update_nodes`, and `set_text_properties` apply typography properties per text node rather than per character substring.
- **No vector boolean operations:** Complex icons should be inserted via `create_svg` (or `type: "SVG"` in `create_tree`).
- **Audit scope:** `audit_design` evaluates axis-aligned bounding boxes and opaque solid ancestor fills (`opacity >= 0.85`) for WCAG contrast; ancestor masks and gradient backdrop luminance are not computed.
- **Per-call limits:** `create_tree` accepts up to 2,000 nodes per call; `batch_update_nodes` accepts up to 500 patches per call; `audit_design` inspects up to 10,000 nodes (default 2,000); `create_svg` is capped at 2 MiB; `create_image` / `loadImageSourceAsBase64` caps images at 32 MiB.

## Troubleshooting

- **Plugin shows `Disconnected`:**
  Confirm your MCP client started `server/dist/index.js`, check that port `1994` (or your `FIGMA_BRIDGE_PORT`) is free, and verify no mismatched older server process is holding the port.
- **Error `Multiple files connected. Specify a fileKey`:**
  Call `list_files` to inspect connected files and pass `fileKey` on subsequent tool calls.
- **Write tools rejected in Dev Mode or FigJam:**
  Dev Mode is strictly read-only in Figma's Plugin API (only read tools, `set_selection`, and `scroll_and_zoom_into_view` work there). FigJam supports read tools and FigJam-compatible authoring (`create_sticky`, `create_connector`, `create_shape_with_text`, text/fill/arrangement tools), while auto-layout, constraints, components, prototypes, and `create_tree` require Figma Design.
- **`run_script` is missing or disabled:**
  Set `"FIGMA_BRIDGE_ENABLE_RUN_SCRIPT": "1"` in the `env` block of **every** MCP client configuration sharing the bridge, then restart the clients.
- **Running server in a container or VM:**
  Set `FIGMA_BRIDGE_HOST=0.0.0.0` (only on a trusted network — the leader HTTP/WebSocket endpoints have no authentication).

## Contributing

Contributions are welcome. Before opening a pull request:

1. Use Bun across root, `server/`, and `plugin/` (do not introduce `package-lock.json`, `yarn.lock`, or `pnpm-lock.yaml`).
2. Keep edits scoped and verify server build, plugin typecheck/build, and Prettier formatting from the repository root:
   ```bash
   bun run check
   ```
3. Test plugin changes live in the **Figma Desktop app** across the supported editors (Figma Design, FigJam, Dev Mode) using `plugin/manifest.json`.

## Credits and Upstream Attribution

This project is built upon [figma-mcp-bridge](https://github.com/gethopp/figma-mcp-bridge), originally developed by **gethopp** and its contributors. Our version extends the original implementation with declarative tree authoring (`create_tree`), multi-node batch patching (`batch_update_nodes`), deterministic design auditing (`audit_design`), parallel multimodal render+audit inspection (`render_design`), node snapshots (`snapshot_design` / `restore_design_snapshot`), local design guidance/reference/memory tools, modular protocol/tool separation, and a minimal Figma-native plugin UI.

`figma-mcp` is independently maintained at [github.com/nnaridz/figma-mcp](https://github.com/nnaridz/figma-mcp) and is not affiliated with or endorsed by gethopp.

The `plugin/src/html-figma/` directory contains vendored MIT-licensed code from [sergcen/html-to-figma](https://github.com/sergcen/html-to-figma) (`html-figma` 0.3.1, Copyright (c) Sergei Savelev); see [plugin/src/html-figma/NOTICE.md](plugin/src/html-figma/NOTICE.md).

## License

Distributed under the [MIT License](LICENSE). Preserves the original upstream copyright notice (`Copyright (c) 2026 GETHOPP LTD`) alongside `Copyright (c) 2026 Narid Puongkaew`.
