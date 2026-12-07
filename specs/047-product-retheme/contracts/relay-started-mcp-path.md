# Contract: `relay-started` carries the MCP server location (FR-693, R-618)

Fixed before S1 and S4 start; S1 owns the change, S3/S4 consume it.

## Frame (helper → extension, native messaging)

```ts
// packages/contracts/src/agent-tools.ts, member of agentLinkFrameSchema
z.strictObject({
  type: z.literal("relay-started"),
  relayPid: z.number().int().positive(),
  recordPath: z.string().min(1).max(1024).optional(),
  mcpServerPath: z.string().min(1).max(4096).optional(), // new: absolute path of mcp-server.js beside the relay
});
```

- The helper sets `mcpServerPath` from `fileURLToPath(new URL("./mcp-server.js", import.meta.url))` only when
  that file exists.
- The existing fields keep their meaning and order.

## Projection (worker → panel and settings)

```ts
// agentBridgeDiagnosticsSchema gains:
mcpServerPath: z.string().min(1).max(4096).optional(),
```

The value is the last one stored in `chrome.storage.local["agentMcpServerPath"]`. It is present after any
earlier relay start that reported it, including one before a browser restart.

## Texts (panel and settings)

```ts
// apps/extension/src/ui-shared/mcp-setup.ts
export function mcpSetupTexts(path: string): { claudeCode: string; definition: string };
// claudeCode: claude mcp add hallpass --scope user -- node "<path>"
// definition: { "command": "node", "args": ["<path, \ → \\, " → \">"] }
```

Pinned by a test against `scripts/package/install.ps1` and `scripts/package/install.sh`.

## Tests that pin this contract

- Contracts unit: the frame with the field parses, the frame without it parses, and an empty string or a
  string over 4096 characters is refused.
- Agent-host unit: the frame carries the path when `mcp-server.js` is beside the module, and omits it when
  it is not.
- Worker unit: a frame with the field writes `storage.local` and is read back into diagnostics. A frame
  without it keeps the stored value.
- `mcp-setup` unit: equals both installers' output for `D:\hallpass\host\mcp-server.js` and for
  `/home/u/.local/share/hallpass/mcp-server.js`.
