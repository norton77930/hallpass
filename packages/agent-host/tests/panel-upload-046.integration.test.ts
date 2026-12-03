import { randomBytes } from "node:crypto";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  agentControlFrameSchema,
  agentLinkFrameSchema,
  agentNativeRequestSchema,
  AGENT_LINK_PROTOCOL,
  type AgentNativeRequest,
} from "@hallpass/contracts";
import { AttachmentStore, type AttachPiece } from "../src/broker/attachments.js";
import type { Clock, ClockTimer } from "../src/broker/conversation.js";
import { listenAndPublish } from "../src/bridge-link.js";
import { browserRecordPath, writeBrowserRecord } from "../src/browser-record.js";
import { hostDataDirectory } from "../src/host-paths.js";
import { uploadStorePath } from "../src/upload-store.js";
import { startMcpClient, type McpHarnessClient } from "../../../tests/harness/mcp-client.js";

/**
 * 046 T1320 (R-614, SC-299, SC-302): the host-level substitute for a live side-panel conversation, which
 * needs a signed-in agent and a paid model call. It crosses both halves of the feature with nothing
 * stubbed on the host's side:
 *
 *   - the broker half: a real `AttachmentStore`, built as `ConversationPool.attach` builds it (the
 *     conversation's folder and `uploadStore: uploadStorePath(dataDir, conversationId)`), takes a message
 *     with a binary file and a picture and hands back the names the agent is told;
 *   - the server half: the built `dist/mcp-server.js` as a child process in panel mode for that
 *     conversation, over real stdio, with the same temporary data directory;
 *   - the browser is a stand-in listening on the loopback link, as `mcp-server-panel-upload-046.test.ts`
 *     has it. It answers the directory question "always" if it is ever asked, so a refused call that
 *     reached the outside path would show as a consent frame.
 *
 * On 0.30.5 behaviour the delivery test fails at its first assertion (a bare name is refused as
 * `upload-not-allowed`: it is not under an upload root), and the root-name test fails because that
 * version uploads from `uploadRoots` (the call is answered ok and reaches the browser).
 *
 * The data directory is a temporary one: `LOCALAPPDATA` names it for the stand-in browser, the store
 * and the child servers (`hostDataDirectory` honours it on every platform); the owner's is never touched.
 */

const BROWSER_ID = "browser-edge";
const CONVERSATION = "conv-0123456789abcdef";
const OTHER_CONVERSATION = "conv-fedcba9876543210";
const PANEL_TOKEN = randomBytes(32).toString("base64url");

type FakeBrowser = {
  readonly requests: AgentNativeRequest[];
  readonly controlTypes: string[];
  close(): Promise<void>;
};

async function startFakeBrowser(env: { LOCALAPPDATA: string }): Promise<FakeBrowser> {
  const token = randomBytes(32).toString("hex");
  const browser: FakeBrowser = { requests: [], controlTypes: [], close: async () => undefined };
  const relay = await listenAndPublish(
    {
      onFrame(channel, value) {
        const link = agentLinkFrameSchema.safeParse(value);
        if (link.success && link.data.type === "hello") {
          if (link.data.token !== token) {
            void channel.close();
            return;
          }
          channel.send({ type: "hello-ack", relayPid: process.pid });
          return;
        }
        const request = agentNativeRequestSchema.safeParse(value);
        if (request.success) {
          browser.requests.push(request.data);
          channel.send({ callId: request.data.callId, outcome: "ok", result: { uploaded: true } });
          return;
        }
        const control = agentControlFrameSchema.safeParse(value);
        if (!control.success) return;
        browser.controlTypes.push(control.data.type);
        if (control.data.type === "pair-request") {
          channel.send({
            type: "pair-result",
            agentId: control.data.agentId,
            sessionId: control.data.sessionId,
            accepted: true,
            features: ["upload-consent"],
          });
        }
        if (control.data.type === "upload-consent-request") {
          channel.send({ type: "upload-consent-result", callId: control.data.callId, decision: "always" });
        }
      },
      onClose() {},
    },
    { env, token, publishOnListen: false },
  );
  await writeBrowserRecord(
    {
      browserId: BROWSER_ID,
      kind: "edge",
      legacy: false,
      features: ["browser-choice"],
      relayPid: process.pid,
      port: relay.port,
      token,
      startedAt: "2026-12-03T08:00:00.000Z",
      protocol: AGENT_LINK_PROTOCOL,
    },
    env,
  );
  browser.close = async () => {
    await rm(browserRecordPath(BROWSER_ID, env), { force: true });
    await relay.close();
  };
  return browser;
}

/** Real time, with timers that never hold the test process open. */
const realClock: Clock = {
  now: () => Date.now(),
  setTimer(fn: () => void, ms: number): ClockTimer {
    const timer = setTimeout(fn, ms);
    timer.unref();
    return { cancel: () => clearTimeout(timer) };
  },
};

const b64 = (bytes: Buffer): string => bytes.toString("base64");

/** Not UTF-8, has NULs, every byte value once: a text-only path could not carry it. */
const PDF_BYTES = Buffer.concat([
  Buffer.from("%PDF-1.7\n%\xe2\xe3\xcf\xd3\n", "latin1"),
  Buffer.from(Array.from({ length: 256 }, (_, value) => value)),
  Buffer.from("\n%%EOF\n", "latin1"),
]);
const PNG_BYTES = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.from([0x00, 0x00, 0x00, 0x0d]),
  Buffer.from("IHDR", "latin1"),
  Buffer.from(Array.from({ length: 64 }, (_, index) => (index * 7) % 256)),
]);

describe("046 T1320: the panel conversation's file_upload, host-level", () => {
  let localAppData = "";
  let dataDir = "";
  let projectFolder = "";
  let root = "";
  let configText = "";
  let browser: FakeBrowser | undefined;
  let client: McpHarnessClient | undefined;
  const stores: AttachmentStore[] = [];

  /** Each take by a real AttachmentStore, built as `ConversationPool.attach` builds it. */
  async function take(conversationId: string, pieces: Array<{ id: string; piece: AttachPiece }>) {
    const folder = join(projectFolder, conversationId);
    await mkdir(folder, { recursive: true });
    const store = new AttachmentStore({
      folder,
      uploadStore: uploadStorePath(dataDir, conversationId),
      clock: realClock,
    });
    stores.push(store);
    for (const { piece } of pieces) expect(await store.receive(piece)).toEqual({ ok: true });
    const taken = await store.take(pieces.map(({ id }) => id));
    if (!taken.ok) throw new Error(`take refused: ${taken.error.code} ${taken.error.detail}`);
    return taken.value;
  }

  const filePiece = (id: string, name: string, bytes: Buffer): AttachPiece => ({
    attachmentId: id,
    index: 0,
    final: true,
    kind: "file",
    name,
    size: bytes.length,
    data: b64(bytes),
  });

  const imagePiece = (id: string, name: string, bytes: Buffer): AttachPiece => ({
    attachmentId: id,
    index: 0,
    final: true,
    kind: "image",
    name,
    size: bytes.length,
    mimeType: "image/png",
    thumbnail: "AAAA",
    data: b64(bytes),
  });

  /** The two attachments of the conversation; the names are the ones the agent is told. */
  async function attachBinaryAndPicture(): Promise<{ fileName: string; pictureName: string }> {
    const ready = await take(CONVERSATION, [
      { id: "f1", piece: filePiece("f1", "statement.pdf", PDF_BYTES) },
      { id: "p1", piece: imagePiece("p1", "Screenshot 1.png", PNG_BYTES) },
    ]);
    const file = ready.find((attachment) => attachment.kind === "file");
    const picture = ready.find((attachment) => attachment.kind === "image");
    expect(file?.name, "the told file name").toBeTypeOf("string");
    expect(picture?.name, "the told picture name").toBeTypeOf("string");
    // A file that is not text is taken, with no text for the prompt (R-611).
    expect(file).not.toHaveProperty("text");
    return { fileName: file!.name, pictureName: picture!.name };
  }

  const startServer = () =>
    startMcpClient({
      clientName: "claude-code",
      env: {
        LOCALAPPDATA: localAppData,
        HALLPASS_PANEL_TOKEN: PANEL_TOKEN,
        HALLPASS_PANEL_BROWSER: BROWSER_ID,
        HALLPASS_PANEL_CONVERSATION: CONVERSATION,
      },
    });

  /** Paired first, so a refusal below is the upload's own and not a pairing answer. */
  async function paired(): Promise<void> {
    const listed = await client!.callTool("tabs_context");
    expect(listed.isError, listed.text).toBe(false);
  }

  const uploads = () => browser!.requests.filter((request) => request.tool === "file_upload");

  beforeEach(async () => {
    localAppData = await realpath(await mkdtemp(join(tmpdir(), "hallpass-046-int-")));
    // What the broker and the server both derive from the environment: <LOCALAPPDATA>/hallpass.
    dataDir = hostDataDirectory({ LOCALAPPDATA: localAppData });
    projectFolder = join(localAppData, "projects");
    root = join(localAppData, "documents");
    await mkdir(root, { recursive: true });
    await mkdir(dataDir, { recursive: true });
    await writeFile(join(root, "root-only.pdf"), "%PDF-root");
    configText = JSON.stringify({ uploadRoots: [root] });
    await writeFile(join(dataDir, "config.json"), configText);
    browser = await startFakeBrowser({ LOCALAPPDATA: localAppData });
    client = await startServer();
  });

  afterEach(async () => {
    await client?.close();
    client = undefined;
    await browser?.close();
    browser = undefined;
    for (const store of stores.splice(0)) await store.clear().catch(() => undefined);
    await rm(localAppData, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  });

  it("delivers the binary file and the picture, by the told names, with the same bytes and types (SC-299)", async () => {
    const { fileName, pictureName } = await attachBinaryAndPicture();

    const answer = await client!.callTool("file_upload", { tabId: 7, ref: "e1", paths: [fileName, pictureName] });

    // On 0.30.5 this is `denied / upload-not-allowed`: a bare name is no path under an upload root.
    expect(answer.isError, answer.text).toBe(false);
    expect(uploads()).toHaveLength(1);
    expect(uploads()[0]!.args).toEqual({
      tabId: 7,
      ref: "e1",
      files: [
        { name: fileName, type: "application/pdf", bytesBase64: b64(PDF_BYTES) },
        { name: pictureName, type: "image/png", bytesBase64: b64(PNG_BYTES) },
      ],
    });
    expect(browser!.controlTypes.filter((type) => type.includes("consent"))).toEqual([]);
    expect(await readFile(join(dataDir, "config.json"), "utf8")).toBe(configText);
  });

  it("refuses a path, another conversation's name and an upload-root name: nothing delivered, no consent frame", async () => {
    const { fileName } = await attachBinaryAndPicture();
    await take(OTHER_CONVERSATION, [{ id: "o1", piece: filePiece("o1", "theirs.zip", Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x00])) }]);
    await paired();

    const byPath = await client!.callTool("file_upload", { tabId: 7, ref: "e1", paths: [join(root, "root-only.pdf")] });
    // On 0.30.5 the upload root listed in config.json served this one.
    const rootName = await client!.callTool("file_upload", { tabId: 7, ref: "e1", paths: ["root-only.pdf"] });
    const otherConversation = await client!.callTool("file_upload", { tabId: 7, ref: "e1", paths: ["theirs.zip"] });
    // One refused entry refuses the whole call, however good the others are.
    const mixed = await client!.callTool("file_upload", { tabId: 7, ref: "e1", paths: [fileName, "root-only.pdf"] });

    for (const [label, answer] of [
      ["path", byPath],
      ["upload-root name", rootName],
      ["other conversation's name", otherConversation],
      ["mixed", mixed],
    ] as const) {
      expect(answer.isError, label).toBe(true);
      expect(answer.json, label).toMatchObject({ outcome: "denied", reason: "upload-not-attachment" });
      expect(answer.text, label).not.toContain(localAppData);
    }
    expect(uploads(), "something reached the browser").toEqual([]);
    expect(browser!.requests.map((request) => request.tool)).toEqual(["tabs_context"]);
    expect(browser!.controlTypes.filter((type) => type.includes("consent")), "a consent frame crossed").toEqual([]);
    expect(await readFile(join(dataDir, "config.json"), "utf8")).toBe(configText);
  });

  it("still uploads an earlier attachment after the conversation's server is stopped and started again (FR-671, SC-302)", async () => {
    const { fileName, pictureName } = await attachBinaryAndPicture();
    const first = await client!.callTool("file_upload", { tabId: 7, ref: "e1", paths: [pictureName] });
    expect(first.isError, first.text).toBe(false);

    await client!.close();
    client = await startServer();

    const again = await client!.callTool("file_upload", { tabId: 7, ref: "e1", paths: [fileName] });

    expect(again.isError, again.text).toBe(false);
    expect(uploads()).toHaveLength(2);
    expect(uploads()[1]!.args).toEqual({
      tabId: 7,
      ref: "e1",
      files: [{ name: fileName, type: "application/pdf", bytesBase64: b64(PDF_BYTES) }],
    });
    expect(browser!.controlTypes.filter((type) => type.includes("consent"))).toEqual([]);
  });
});
