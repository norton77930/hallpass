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
  AGENT_UPLOAD_MAX_BASE64_CHARS,
  type AgentNativeRequest,
} from "@hallpass/contracts";
import { listenAndPublish } from "../src/bridge-link.js";
import { browserRecordPath, writeBrowserRecord } from "../src/browser-record.js";
import { startMcpClient, type McpHarnessClient } from "../../../tests/harness/mcp-client.js";

/**
 * 046 T1311, T1313, T1314 (R-609, contracts/panel-file-upload.md), end to end: the built
 * `dist/mcp-server.js` started as a side-panel conversation's server, as `mcp-server-panel.test.ts`
 * starts it, beside one stand-in browser.
 *
 * The owner has an upload directory configured, holding the very files a page would ask for, and the
 * browser can ask the directory question and answers it "always" - so anything that reached the
 * outside path would either upload from that directory or write to the list. A panel call does
 * neither: it uploads the conversation's own attachments by name, and every other call is refused
 * here, before it crosses the link (so whatever the site's mode, the worker never sees it).
 */

type FakeBrowser = {
  readonly requests: AgentNativeRequest[];
  readonly controlTypes: string[];
  close(): Promise<void>;
};

const BROWSER_ID = "browser-edge";
const CONVERSATION = "conv-0123456789abcdef";
const OTHER_CONVERSATION = "conv-fedcba9876543210";
const PANEL_TOKEN = randomBytes(32).toString("base64url");

const NOT_BARE =
  "In a Hallpass side panel conversation, file_upload takes only the names of files the owner attached in this conversation, not paths.";
const NOTHING = "Nothing has been attached in this conversation yet.";
const notFound = (name: string): string =>
  `"${name}" is not a file the owner attached in this conversation, so it cannot be uploaded.`;

async function startFakeBrowser(dataDir: string): Promise<FakeBrowser> {
  const env = { LOCALAPPDATA: dataDir };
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
            // It can raise the directory question - so a panel call that reached it would be asked.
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

describe("046 the panel conversation's file_upload", () => {
  let dataDir = "";
  let root = "";
  let outside = "";
  let configText = "";
  let browser: FakeBrowser | undefined;
  let client: McpHarnessClient | undefined;

  const store = (conversation = CONVERSATION): string => join(dataDir, "hallpass", "uploads", conversation);

  beforeEach(async () => {
    dataDir = await realpath(await mkdtemp(join(tmpdir(), "hallpass-046-")));
    root = join(dataDir, "documents");
    outside = join(dataDir, "private");
    await mkdir(root, { recursive: true });
    await mkdir(outside, { recursive: true });
    await mkdir(join(dataDir, "hallpass"), { recursive: true });
    await writeFile(join(root, "report.pdf"), "%PDF-root");
    await writeFile(join(outside, "diary.txt"), "dear diary");
    configText = JSON.stringify({ uploadRoots: [root] });
    await writeFile(join(dataDir, "hallpass", "config.json"), configText);
    browser = await startFakeBrowser(dataDir);
    client = await startMcpClient({
      clientName: "claude-code",
      env: {
        LOCALAPPDATA: dataDir,
        HALLPASS_PANEL_TOKEN: PANEL_TOKEN,
        HALLPASS_PANEL_BROWSER: BROWSER_ID,
        HALLPASS_PANEL_CONVERSATION: CONVERSATION,
      },
    });
  });

  afterEach(async () => {
    await client?.close();
    client = undefined;
    await browser?.close();
    browser = undefined;
    await rm(dataDir, { recursive: true, force: true });
  });

  async function attach(name: string, content: string | Buffer, conversation = CONVERSATION): Promise<void> {
    await mkdir(store(conversation), { recursive: true });
    await writeFile(join(store(conversation), name), content);
  }

  /** Paired first, so the refusals below are the upload's own and not a pairing answer. */
  async function paired(): Promise<void> {
    const listed = await client!.callTool("tabs_context");
    expect(listed.isError, listed.text).toBe(false);
  }

  it("T1311: refuses upload-directory files, by name or by path, without reading the directories, asking or writing the list", async () => {
    await paired();
    await attach("mine.txt", "mine");
    await attach("theirs.pdf", "theirs", OTHER_CONVERSATION);

    const byName = await client!.callTool("file_upload", { tabId: 7, ref: "e1", paths: ["report.pdf"] });
    const byPath = await client!.callTool("file_upload", { tabId: 7, ref: "e1", paths: [join(root, "report.pdf")] });
    const outsidePath = await client!.callTool("file_upload", { tabId: 7, ref: "e1", paths: [join(outside, "diary.txt")] });
    const relative = await client!.callTool("file_upload", { tabId: 7, ref: "e1", paths: ["../../documents/report.pdf"] });
    const otherConversation = await client!.callTool("file_upload", { tabId: 7, ref: "e1", paths: ["theirs.pdf"] });

    const list = "Attached in this conversation: mine.txt";
    expect(byName.json).toEqual({ outcome: "denied", reason: "upload-not-attachment", hint: `${notFound("report.pdf")} ${list}` });
    expect(byPath.json).toEqual({ outcome: "denied", reason: "upload-not-attachment", hint: `${NOT_BARE} ${list}` });
    expect(outsidePath.json).toEqual({ outcome: "denied", reason: "upload-not-attachment", hint: `${NOT_BARE} ${list}` });
    expect(relative.json).toEqual({ outcome: "denied", reason: "upload-not-attachment", hint: `${NOT_BARE} ${list}` });
    expect(otherConversation.json).toEqual({
      outcome: "denied",
      reason: "upload-not-attachment",
      hint: `${notFound("theirs.pdf")} ${list}`,
    });
    for (const answer of [byName, byPath, outsidePath, relative, otherConversation]) {
      expect(answer.isError).toBe(true);
      expect(answer.text).not.toContain(dataDir);
      expect(answer.text).not.toContain("documents");
    }

    // Nothing crossed, nothing was asked, the list is as the owner left it.
    expect(browser!.requests.map((request) => request.tool)).toEqual(["tabs_context"]);
    expect(browser!.controlTypes).not.toContain("upload-consent-request");
    expect(await readFile(join(dataDir, "hallpass", "config.json"), "utf8")).toBe(configText);

    // The diagnostic names the reason and nothing else.
    const stderr = client!.stderr();
    expect(stderr).toMatch(/^agent\.upload\.panel-refused not-found$/mu);
    expect(stderr).toMatch(/^agent\.upload\.panel-refused not-bare$/mu);
    expect(stderr).not.toContain(dataDir);
    expect(stderr).not.toContain("agent.upload.consent-asked");
  });

  it("T1314: on a site set to Skip checks the refusal is still the host's - the call never reaches the browser", async () => {
    // The host reads no site mode: whatever the site's mode, the worker is where it would be
    // decided, and the call never gets there.
    await paired();
    const answer = await client!.callTool("file_upload", { tabId: 7, ref: "e1", paths: ["report.pdf"] });
    expect(answer.json).toEqual({ outcome: "denied", reason: "upload-not-attachment", hint: `${notFound("report.pdf")} ${NOTHING}` });
    expect(browser!.requests.map((request) => request.tool)).toEqual(["tabs_context"]);
  });

  it("T1311: uploads an attachment of this conversation by name, as bytes, and answers too-large in plain sizes", async () => {
    const picture = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0xff]);
    await attach("Screenshot 1.png", picture);
    await attach("big.bin", Buffer.alloc(1024 * 1024));
    expect(1024 * 1024).toBeGreaterThan((AGENT_UPLOAD_MAX_BASE64_CHARS / 4) * 3);

    const sent = await client!.callTool("file_upload", { tabId: 7, ref: "e1", paths: ["Screenshot 1.png"] });
    const tooLarge = await client!.callTool("file_upload", { tabId: 7, ref: "e1", paths: ["big.bin"] });

    expect(sent.isError, sent.text).toBe(false);
    const uploads = browser!.requests.filter((request) => request.tool === "file_upload");
    expect(uploads).toHaveLength(1);
    expect(uploads[0]!.args).toEqual({
      tabId: 7,
      ref: "e1",
      files: [{ name: "Screenshot 1.png", type: "image/png", bytesBase64: picture.toString("base64") }],
    });
    // 046 review N1: said plainly, in the sizes the prompt gives (an outside session keeps its own answer).
    expect(tooLarge.json).toEqual({
      outcome: "denied",
      reason: "upload-too-large",
      hint: "The named files are 1 MB together, over the 513 KB file_upload can put into a page in one call; upload fewer or smaller files.",
    });
    expect(client!.stderr()).toMatch(/^agent\.upload\.panel-refused too-large$/mu);
    expect(browser!.controlTypes).not.toContain("upload-consent-request");
  });

  it("T1313: a batch's upload step is held to the same rule before the batch crosses", async () => {
    await paired();
    await attach("form.pdf", "%PDF-form");

    const byPath = await client!.callTool("browser_batch", {
      tabId: 7,
      steps: [
        { tool: "click", args: { target: { ref: "b1" } } },
        { tool: "file_upload", args: { ref: "e1", paths: [join(root, "report.pdf")] } },
      ],
    });
    const unknown = await client!.callTool("browser_batch", {
      tabId: 7,
      steps: [{ tool: "file_upload", args: { ref: "e1", paths: ["report.pdf"] } }],
    });

    expect(byPath.json).toEqual({
      outcome: "denied",
      reason: "step 2: upload-not-attachment",
      hint: `${NOT_BARE} Attached in this conversation: form.pdf`,
    });
    expect(unknown.json).toEqual({
      outcome: "denied",
      reason: "step 1: upload-not-attachment",
      hint: `${notFound("report.pdf")} Attached in this conversation: form.pdf`,
    });
    expect(browser!.requests.map((request) => request.tool)).toEqual(["tabs_context"]);

    const sent = await client!.callTool("browser_batch", {
      tabId: 7,
      steps: [
        { tool: "click", args: { target: { ref: "b1" } } },
        { tool: "file_upload", args: { ref: "e1", paths: ["form.pdf"] } },
      ],
    });

    expect(sent.isError, sent.text).toBe(false);
    const batch = browser!.requests.find((request) => request.tool === "browser_batch");
    expect(batch?.args).toEqual({
      tabId: 7,
      steps: [
        { tool: "click", args: { target: { ref: "b1" } } },
        {
          tool: "file_upload",
          args: {
            ref: "e1",
            files: [{ name: "form.pdf", type: "application/pdf", bytesBase64: Buffer.from("%PDF-form").toString("base64") }],
          },
        },
      ],
    });
    expect(browser!.controlTypes).not.toContain("upload-consent-request");
    expect(await readFile(join(dataDir, "hallpass", "config.json"), "utf8")).toBe(configText);
  });
});
