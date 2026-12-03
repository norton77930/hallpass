# Quickstart: validating 046

Everything here runs without a signed-in agent or a paid model call.

## Focused tests

```powershell
npx vitest run --project unit packages/agent-host/src/upload-store.test.ts
npx vitest run --project unit packages/agent-host/src/broker
npx vitest run --project unit packages/agent-host/src/mcp-server-panel-upload-046.test.ts
```

Expected: every US2 refusal passes with no read outside the store, no upload configuration read and no
directory card; the outside upload tests (spec 005/014/015 files) pass unchanged.

## Host-level path (the `live` gate, R-614)

`packages/agent-host/src/panel-upload-046.integration.test.ts` (name settled at tasks):
1. a temporary `LOCALAPPDATA`;
2. a real `AttachmentStore` takes a message with a PDF-like binary file and a picture;
3. `mcp-server.js` starts as a child in panel mode for that conversation, against the harness's fake worker;
4. `file_upload` with the told names: the fake worker receives the same bytes and names;
5. the same call with a path, another conversation's name, and a name from the upload directories: refused,
   nothing received by the worker, no consent frame.

## Final verification

```powershell
npm run typecheck; npm test; npm run build; npm run test:contract; npm run snapshot:check
```

## Owner trial (after release, `human`)

In the side panel: attach a PDF, ask the agent to put it into a form's file input on a test page, check the
input shows the file; then ask it to upload a file from an upload directory by path: it says only attached
files can be uploaded.
