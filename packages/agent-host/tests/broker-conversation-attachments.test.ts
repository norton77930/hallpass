import type { ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import { readdir, readFile, realpath } from "node:fs/promises";
import { join } from "node:path";
import { PassThrough, Readable, Writable } from "node:stream";
import * as acp from "@agentclientprotocol/sdk";
import { afterEach, describe, expect, it } from "vitest";
import {
  AGENT_UPLOAD_MAX_BASE64_CHARS,
  conversationEventSchema,
  conversationOverviewFrameSchema,
  conversationResultFrameSchema,
  type ConversationEvent,
} from "@hallpass/contracts";
import { ATTACHMENTS_FOLDER, type AttachPiece, type ReadyAttachment } from "../src/broker/attachments.js";
import { createCommandHandler, type ConsentStore } from "../src/broker/commands.js";
import { CONVERSATION_IDLE_MS, promptBlocks } from "../src/broker/conversation.js";
import { ConversationEventLog } from "../src/broker/event-log.js";
import type { FolderActions } from "../src/broker/folders.js";
import { poolHarness, sleep, turnEnded, waitFor } from "./conversation-harness.js";

/**
 * 022 T616 - attachments through a conversation (R-336, R-343, R-344; FR-333, FR-334): what the
 * agent said it accepts at `initialize`, the prompt's blocks in order (text, pictures, the tab as
 * context, one line per file), `attachment-not-accepted`, the owner's bubble with its attachments,
 * a replayed picture, staged data dropped when the conversation stops, exits or is removed, and a
 * text-only message exactly as before.
 *
 * The agent here is an in-process ACP agent behind a stand-in child process, so a test decides what
 * it advertises and reads the blocks it was sent.
 */

type FakeOptions = {
  scenario?: "claude" | "codex";
  promptCapabilities?: acp.PromptCapabilities;
  /** What `session/load` replays before it answers. */
  replay?: acp.SessionNotification["update"][];
  /** Each prompt's answer waits for this (a turn that is still running). */
  hold?: Promise<void>;
};

const MODES = {
  claude: { current: "default", ids: ["default", "auto"] },
  codex: { current: "read-only", ids: ["read-only", "agent"] },
};

/** A child process as far as the broker uses one: stdio, pid, exit, kill. */
class FakeChild extends EventEmitter {
  static next = 4_200_000;
  readonly stdin = new PassThrough();
  readonly stdout = new PassThrough();
  readonly pid = FakeChild.next++;
  exitCode: number | null = null;
  signalCode: NodeJS.Signals | null = null;
  private gone = false;

  constructor() {
    super();
    // An ACP agent leaves when its input closes (the broker's stop).
    this.stdin.on("finish", () => this.exit(0));
  }

  kill(): boolean {
    this.exit(null);
    return true;
  }

  exit(code: number | null): void {
    if (this.gone) return;
    this.gone = true;
    if (code === null) this.signalCode = "SIGTERM";
    else this.exitCode = code;
    this.stdout.end();
    setImmediate(() => this.emit("exit", code));
  }
}

function fakeAgents(options: FakeOptions = {}) {
  const scenario = options.scenario ?? "claude";
  const prompts: acp.ContentBlock[][] = [];
  const children: FakeChild[] = [];
  const spawn = (): ChildProcess => {
    const child = new FakeChild();
    children.push(child);
    let connection!: acp.AgentSideConnection;
    const modes = () => ({
      currentModeId: MODES[scenario].current,
      availableModes: MODES[scenario].ids.map((id) => ({ id, name: id })),
    });
    const agent: acp.Agent = {
      initialize: async () => ({
        protocolVersion: acp.PROTOCOL_VERSION,
        agentCapabilities: {
          loadSession: true,
          ...(options.promptCapabilities === undefined ? {} : { promptCapabilities: options.promptCapabilities }),
        },
      }),
      authenticate: async () => ({}),
      newSession: async () => ({ sessionId: `fake-${child.pid}`, modes: modes() }),
      loadSession: async (params) => {
        for (const update of options.replay ?? []) await connection.sessionUpdate({ sessionId: params.sessionId, update });
        return { modes: modes() };
      },
      setSessionMode: async (params) => {
        await connection.sessionUpdate({ sessionId: params.sessionId, update: { sessionUpdate: "current_mode_update", currentModeId: params.modeId } });
        return {};
      },
      prompt: async (params) => {
        prompts.push(params.prompt);
        await options.hold;
        await connection.sessionUpdate({
          sessionId: params.sessionId,
          update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "ok" } },
        });
        return { stopReason: "end_turn" };
      },
      cancel: async () => undefined,
    };
    connection = new acp.AgentSideConnection(
      () => agent,
      acp.ndJsonStream(
        Writable.toWeb(child.stdout) as WritableStream<Uint8Array>,
        Readable.toWeb(child.stdin) as ReadableStream<Uint8Array>,
      ),
    );
    return child as unknown as ChildProcess;
  };
  return { spawn, prompts, children };
}

type Harness = Awaited<ReturnType<typeof poolHarness>>;
const harnesses: Harness[] = [];
afterEach(async () => {
  for (const harness of harnesses.splice(0)) await harness.cleanup();
});

async function setup(options: FakeOptions = {}, extra: Parameters<typeof poolHarness>[0] = {}) {
  const fake = fakeAgents(options);
  const h = await poolHarness({ spawnAgent: fake.spawn, store: false, ...extra });
  harnesses.push(h);
  const id = await h.start(options.scenario === "codex" ? "codex" : "usher");
  return { h, fake, id };
}

/** The broker's command handler over a harness's pool, recording what it sends on the link. */
function handlerFor(h: Harness) {
  const sent: Record<string, unknown>[] = [];
  const consent: ConsentStore = { read: async () => "granted", write: async () => undefined };
  const handler = createCommandHandler({
    sessionId: "broker-1",
    send: (frame) => sent.push(frame as Record<string, unknown>) > 0,
    pool: h.pool,
    index: h.index,
    folders: h.folders,
    consent,
    folderActions: {} as FolderActions,
    availability: async (agent) => ({ agent, availability: "ready" }),
    install: async () => ({ ok: false, error: { code: "install-failed", detail: "no installs in this test" } }),
  });
  return { handler, sent };
}

const BOTH = { image: true, embeddedContext: true };
const b64 = (text: string | Buffer) => Buffer.from(text).toString("base64");

const image = (id: string, name = `${id}.png`): AttachPiece => ({
  attachmentId: id,
  index: 0,
  final: true,
  kind: "image",
  name,
  size: 3,
  mimeType: "image/png",
  thumbnail: "AAAA",
  data: b64("img"),
});
const tab = (id: string, text = "visible words"): AttachPiece => ({
  attachmentId: id,
  index: 0,
  final: true,
  kind: "tab",
  name: "A page",
  size: Buffer.byteLength(text),
  tab: { url: "https://example.test/a", title: "A page", cut: true },
  data: b64(text),
});
const file = (id: string, name: string, content: string | Buffer, final = true): AttachPiece => ({
  attachmentId: id,
  index: 0,
  final,
  kind: "file",
  name,
  size: Buffer.byteLength(content) + (final ? 0 : 10),
  data: b64(content),
});

const ownerTexts = (h: Harness, id: string) =>
  h.rec.of(id).flatMap((entry) => (entry.event.type === "text" && entry.event.role === "owner" ? [entry.event] : []));

async function sendAndWait(h: Harness, id: string, text: string, attachments?: string[]) {
  const from = h.rec.events.length;
  const sent = await h.pool.send(id, text, undefined, undefined, attachments);
  if (sent.ok) await waitFor(() => turnEnded(h.rec.events.slice(from), id), "the end of the turn");
  return sent;
}

describe("022 T616 what the agent accepts (R-336, R-344)", () => {
  it("is read at initialize and reported on the conversation and, last seen, on the agent", async () => {
    const { h, id } = await setup({ promptCapabilities: { image: true, embeddedContext: false } });
    const view = (await h.pool.views()).find((entry) => entry.conversationId === id);
    expect(view?.accepts).toEqual({ image: true, context: false });
    expect(h.pool.agentAccepts("usher")).toEqual({ image: true, context: false });
    expect(h.pool.agentAccepts("codex")).toBeUndefined();
  });

  it("is nothing beyond text when the agent says nothing (the ACP default)", async () => {
    const { h, id } = await setup();
    const view = (await h.pool.views()).find((entry) => entry.conversationId === id);
    expect(view?.accepts).toEqual({ image: false, context: false });
  });

  it("reaches the overview's agent entry", async () => {
    const { h } = await setup({ promptCapabilities: BOTH });
    const { handler, sent } = handlerFor(h);
    await handler.sendOverview();
    const overview = conversationOverviewFrameSchema.parse(sent.at(-1));
    expect(overview.agents.find((entry) => entry.agent === "usher")?.accepts).toEqual({ image: true, context: true });
    expect(overview.agents.find((entry) => entry.agent === "codex")?.accepts).toBeUndefined();
  });
});

describe("022 T616 the prompt and the owner's bubble (FR-333, R-343)", () => {
  it.runIf(process.platform === "win32")("text, then each picture, then the tab as context, then each file's text (never its path)", async () => {
    const { h, fake, id } = await setup({ promptCapabilities: BOTH });
    for (const piece of [file("f1", "data.csv", "a,b"), image("i1"), tab("t1"), image("i2")]) {
      expect(await h.pool.attach(id, piece)).toEqual({ ok: true });
    }
    expect(await sendAndWait(h, id, "why?", ["f1", "i1", "t1", "i2"])).toEqual({ ok: true });

    // The broker names the file under the folder's real path (realpath, R-339).
    const folder = await realpath(join(h.dir, "data", "scratch", id, ATTACHMENTS_FOLDER));
    const path = join(folder, "data.csv");
    // 046 R-612 (FR-676): each picture is named, so the agent can name it in `file_upload`.
    expect(fake.prompts.at(-1)).toEqual([
      { type: "text", text: "why?" },
      { type: "text", text: "Attached picture: i1.png" },
      { type: "image", data: b64("img"), mimeType: "image/png" },
      { type: "text", text: "Attached picture: i2.png" },
      { type: "image", data: b64("img"), mimeType: "image/png" },
      { type: "resource", resource: { uri: "https://example.test/a", mimeType: "text/plain", text: "A page\n\nvisible words" } },
      { type: "text", text: "Attached file: data.csv\n\na,b" },
    ]);
    // T1177 F7 (R-568): the prompt never carries a local path.
    expect(JSON.stringify(fake.prompts.at(-1))).not.toContain(ATTACHMENTS_FOLDER);
    expect(await readFile(path, "utf8")).toBe("a,b");

    const owner = ownerTexts(h, id).at(-1)!;
    expect(owner).toEqual({
      type: "text",
      role: "owner",
      text: "why?",
      attachments: [
        { kind: "file", name: "data.csv", size: 3, path },
        { kind: "image", name: "i1.png", size: 3, thumbnail: "AAAA" },
        { kind: "tab", name: "A page", cut: true },
        { kind: "image", name: "i2.png", size: 3, thumbnail: "AAAA" },
      ],
    });
    expect(conversationEventSchema.safeParse(owner).success).toBe(true);
  });

  it("the bubble keeps the order the owner added them in; the prompt keeps its own", async () => {
    const { h, fake, id } = await setup({ promptCapabilities: BOTH });
    for (const piece of [image("i1"), file("f1", "data.csv", "a,b"), tab("t1")]) {
      expect(await h.pool.attach(id, piece)).toEqual({ ok: true });
    }
    expect(await sendAndWait(h, id, "why?", ["i1", "f1", "t1"])).toEqual({ ok: true });
    expect(fake.prompts.at(-1)?.map((block) => block.type)).toEqual(["text", "text", "image", "resource", "text"]);
    expect(ownerTexts(h, id).at(-1)?.attachments?.map((attachment) => attachment.kind)).toEqual(["image", "file", "tab"]);
  });

  it("a message of attachments only has no text block, and its bubble has empty text", async () => {
    const { h, fake, id } = await setup({ promptCapabilities: BOTH });
    expect(await h.pool.attach(id, image("i1"))).toEqual({ ok: true });
    expect(await sendAndWait(h, id, "", ["i1"])).toEqual({ ok: true });
    expect(fake.prompts.at(-1)).toEqual([
      { type: "text", text: "Attached picture: i1.png" },
      { type: "image", data: b64("img"), mimeType: "image/png" },
    ]);
    const owner = ownerTexts(h, id).at(-1)!;
    expect(owner).toMatchObject({ text: "", attachments: [{ kind: "image", name: "i1.png" }] });
    expect(conversationEventSchema.safeParse(owner).success).toBe(true);
  });

  it("a text-only message is sent exactly as before", async () => {
    const { h, fake, id } = await setup({ promptCapabilities: BOTH });
    expect(await sendAndWait(h, id, "hello")).toEqual({ ok: true });
    expect(fake.prompts.at(-1)).toEqual([{ type: "text", text: "hello" }]);
    expect(ownerTexts(h, id).at(-1)).toEqual({ type: "text", role: "owner", text: "hello" });
  });
});

describe("022 T617 the command handler routes attach, attach-cancel and send with attachments", () => {
  it("answers each piece and the send with one conversation-result", async () => {
    const { h, fake, id } = await setup({ promptCapabilities: BOTH });
    const { handler, sent } = handlerFor(h);
    let counter = 0;
    const run = async (command: Record<string, unknown>) => {
      const commandId = `cmd-${++counter}`;
      await handler.handle({ type: "conversation-command", sessionId: "worker", commandId, command });
      return sent.find((frame) => frame.type === "conversation-result" && frame.commandId === commandId);
    };
    expect(await run({ type: "ui.conversation.attach", payload: { conversationId: id, ...image("i1") } })).toMatchObject({ ok: true });
    expect(await run({ type: "ui.conversation.attach", payload: { conversationId: id, ...image("i2") } })).toMatchObject({ ok: true });
    expect(await run({ type: "ui.conversation.attach-cancel", payload: { conversationId: id, attachmentId: "i2" } })).toMatchObject({
      ok: true,
    });
    expect(
      await run({ type: "ui.conversation.attach", payload: { conversationId: id, ...image("i3"), mimeType: "image/bmp" } }),
    ).toMatchObject({ ok: false, error: { code: "attachment-type" } });
    const from = h.rec.events.length;
    expect(await run({ type: "ui.conversation.send", payload: { conversationId: id, text: "", attachments: ["i1"] } })).toMatchObject({
      ok: true,
    });
    await waitFor(() => turnEnded(h.rec.events.slice(from), id), "the end of the turn");
    expect(fake.prompts.at(-1)).toEqual([
      { type: "text", text: "Attached picture: i1.png" },
      { type: "image", data: b64("img"), mimeType: "image/png" },
    ]);
  });
});

describe("022 T616 refusals", () => {
  it("attachment-not-accepted for a picture the agent does not take, and the staged data is dropped", async () => {
    const { h, fake, id } = await setup({ promptCapabilities: { image: false, embeddedContext: true } });
    expect(await h.pool.attach(id, image("i1"))).toEqual({ ok: true });
    const sent = await h.pool.send(id, "see", undefined, undefined, ["i1"]);
    expect(sent.ok ? "ok" : sent.error.code).toBe("attachment-not-accepted");
    expect(fake.prompts).toEqual([]);
    const again = await h.pool.send(id, "see", undefined, undefined, ["i1"]);
    expect(again.ok ? "ok" : again.error.code).toBe("attachment-unknown");
  });

  it.runIf(process.platform === "win32")("the picture refusal comes before any file is placed, a tab beside it included (023: the tab alone is no refusal)", async () => {
    const { h, fake, id } = await setup({ promptCapabilities: { image: false, embeddedContext: false } });
    expect(await h.pool.attach(id, tab("t1"))).toEqual({ ok: true });
    expect(await h.pool.attach(id, file("f1", "a.txt", "x"))).toEqual({ ok: true });
    expect(await h.pool.attach(id, image("i1"))).toEqual({ ok: true });
    const sent = await h.pool.send(id, "see", undefined, undefined, ["t1", "f1", "i1"]);
    expect(sent.ok ? "ok" : sent.error.code).toBe("attachment-not-accepted");
    expect(fake.prompts).toEqual([]);
    expect(await readdir(join(h.dir, "data", "scratch", id, ATTACHMENTS_FOLDER))).toEqual([]);
  });

  it("files need no capability: the agent gets a text file's content, not its path (T1177 F7, R-568)", async () => {
    const { h, fake, id } = await setup();
    expect(await h.pool.attach(id, file("f1", "a.txt", "x"))).toEqual({ ok: true });
    expect(await sendAndWait(h, id, "", ["f1"])).toEqual({ ok: true });
    expect(fake.prompts.at(-1)).toEqual([{ type: "text", text: "Attached file: a.txt\n\nx" }]);
  });

  describe("a file that is not text, or too long, is sent as its name, type and size (046 R-611, FR-675)", () => {
    const notReadable = (name: string, type: string, size: string) =>
      `Attached file: ${name} (${type}, ${size}) - not readable here; it can be put into a page's file input with file_upload by this name.`;

    it("a file with a NUL byte goes as one line naming it, with none of its bytes; it is placed and kept in the store", async () => {
      const { h, fake, id } = await setup();
      const bytes = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x00, 0x14]);
      expect(await h.pool.attach(id, file("f1", "report.zip", bytes))).toEqual({ ok: true });
      expect(await sendAndWait(h, id, "read it", ["f1"])).toEqual({ ok: true });

      expect(fake.prompts.at(-1)).toEqual([
        { type: "text", text: "read it" },
        { type: "text", text: notReadable("report.zip", "application/zip", "1 KB") },
      ]);
      expect(await readFile(join(h.dir, "data", "scratch", id, ATTACHMENTS_FOLDER, "report.zip"))).toEqual(bytes);
      expect(await readFile(join(h.dir, "data", "uploads", id, "report.zip"))).toEqual(bytes);
    });

    it("bytes that are not strict UTF-8 are not text either", async () => {
      const { h, fake, id } = await setup();
      expect(await h.pool.attach(id, file("f1", "latin.txt", Buffer.from([0x63, 0x61, 0x66, 0xe9])))).toEqual({ ok: true });
      expect(await sendAndWait(h, id, "", ["f1"])).toEqual({ ok: true });
      expect(fake.prompts.at(-1)).toEqual([{ type: "text", text: notReadable("latin.txt", "text/plain", "1 KB") }]);
    });

    it("a text file longer than the tab-text bound (50 000 characters) goes without its text; the bound itself is taken as text", async () => {
      const { h, fake, id } = await setup();
      expect(await h.pool.attach(id, file("f1", "big.log", "a".repeat(50_001)))).toEqual({ ok: true });
      expect(await sendAndWait(h, id, "", ["f1"])).toEqual({ ok: true });
      expect(fake.prompts.at(-1)).toEqual([{ type: "text", text: notReadable("big.log", "application/octet-stream", "49 KB") }]);

      expect(await h.pool.attach(id, file("f2", "ok.log", "a".repeat(50_000)))).toEqual({ ok: true });
      expect(await sendAndWait(h, id, "", ["f2"])).toEqual({ ok: true });
      expect(fake.prompts.at(-1)).toEqual([{ type: "text", text: `Attached file: ok.log\n\n${"a".repeat(50_000)}` }]);
      expect((await readdir(join(h.dir, "data", "uploads", id))).sort()).toEqual(["big.log", "ok.log"]);
    });
  });

  it("an attachment of an unknown conversation is not-found", async () => {
    const { h } = await setup({ promptCapabilities: BOTH });
    const outcome = await h.pool.attach("0000000000000000-none", image("i1"));
    expect(outcome.ok ? "ok" : outcome.error.code).toBe("not-found");
  });
});

describe("022 T616 staged data goes with the conversation (R-340)", () => {
  const parts = async (h: Harness, id: string) => readdir(join(h.dir, "data", "scratch", id, ATTACHMENTS_FOLDER)).catch(() => [] as string[]);

  it.runIf(process.platform === "win32")("on remove", async () => {
    const { h, id } = await setup({ promptCapabilities: BOTH });
    expect(await h.pool.attach(id, file("f1", "a.txt", "abc", false))).toEqual({ ok: true });
    expect(await parts(h, id)).toEqual([".f1.part"]);
    expect((await h.pool.remove(id)).ok).toBe(true);
    await waitFor(async () => (await parts(h, id)).length === 0, "the part file to go");
  });

  it("on the agent's unexpected exit", async () => {
    const { h, fake, id } = await setup({ promptCapabilities: BOTH });
    expect(await h.pool.attach(id, file("f1", "a.txt", "abc", false))).toEqual({ ok: true });
    fake.children.at(-1)!.exit(3);
    await waitFor(() => h.pool.state(id) === "crashed", "the crash");
    await waitFor(async () => (await parts(h, id)).length === 0, "the part file to go");
  });

  it("on the idle stop", async () => {
    const { h, id } = await setup({ promptCapabilities: BOTH });
    expect(await h.pool.attach(id, image("i1"))).toEqual({ ok: true });
    h.clock.advance(CONVERSATION_IDLE_MS);
    await waitFor(() => h.pool.state(id) === "stopped", "the idle stop");
    await waitFor(async () => {
      const sent = await h.pool.send(id, "x", undefined, undefined, ["i1"]);
      return !sent.ok && sent.error.code === "attachment-unknown";
    }, "the staged picture to be gone");
  });
});

describe("022 T616 the log keeps a bubble's attachments under its cap (R-318)", () => {
  it("never merges an owner message with attachments into another text", () => {
    const log = new ConversationEventLog({ capBytes: 2_000 });
    const withImage: ConversationEvent = { type: "text", role: "owner", text: "look", attachments: [{ kind: "image", name: "a.png" }] };
    log.append(withImage);
    log.append({ type: "text", role: "owner", text: "x".repeat(600) });
    log.append({ type: "text", role: "owner", text: "y".repeat(600) });
    log.append({ type: "text", role: "owner", text: "z".repeat(600) });
    expect(log.bytes).toBeLessThanOrEqual(2_000);
    // The newer texts give way among themselves; the message with its picture stays as it was.
    expect(log.entries[0]?.event).toEqual(withImage);
  });
});

describe("022 T618 review fixes in the pool and the handler", () => {
  const parts = async (h: Harness, id: string) => readdir(join(h.dir, "data", "scratch", id, ATTACHMENTS_FOLDER)).catch(() => [] as string[]);
  const codeOf = (outcome: { ok: boolean; error?: { code: string } }) => (outcome.ok ? "ok" : outcome.error!.code);

  it.runIf(process.platform === "win32")("shutdown resolves only once the part files are gone", async () => {
    const { h, id } = await setup({ promptCapabilities: BOTH });
    expect(await h.pool.attach(id, file("f1", "a.txt", "abc", false))).toEqual({ ok: true });
    expect(await parts(h, id)).toEqual([".f1.part"]);
    await h.pool.shutdown();
    expect(await parts(h, id)).toEqual([]);
  });

  it("a piece re-arms the 10-minute idle stop", async () => {
    const { h, id } = await setup({ promptCapabilities: BOTH });
    h.clock.advance(CONVERSATION_IDLE_MS - 5_000);
    expect(await h.pool.attach(id, file("f1", "a.txt", "abc", false))).toEqual({ ok: true });
    h.clock.advance(10_000);
    await sleep(100);
    expect(h.pool.state(id)).toBe("idle");
    h.clock.advance(CONVERSATION_IDLE_MS);
    await waitFor(() => h.pool.state(id) === "stopped", "the idle stop");
  });

  it.runIf(process.platform === "win32")("a new start evicts another idle conversation, not one a piece just reached", async () => {
    const { h, id: receiving } = await setup({ promptCapabilities: BOTH }, { cap: 2 });
    expect(await h.pool.attach(receiving, file("f1", "a.txt", "abc", false))).toEqual({ ok: true });
    h.clock.advance(1_000);
    const other = await h.start();
    h.clock.advance(1_000);
    const third = await h.start();
    await waitFor(() => h.pool.state(other) === "stopped", "the other one's eviction");
    expect(h.pool.state(receiving)).toBe("idle");
    expect(h.pool.state(third)).toBe("idle");
    expect(await parts(h, receiving)).toEqual([".f1.part"]);
  });

  it.runIf(process.platform === "win32")("with no other to evict, a new start is refused too-many-running while a piece is on its way", async () => {
    const { h, id } = await setup({ promptCapabilities: BOTH }, { cap: 1 });
    expect(await h.pool.attach(id, file("f1", "a.txt", "abc", false))).toEqual({ ok: true });
    expect(codeOf(await h.pool.start("usher", { kind: "scratch" }))).toBe("too-many-running");
    expect(h.pool.state(id)).toBe("idle");
    expect(await parts(h, id)).toEqual([".f1.part"]);
  });

  it("a refused send drops only the attachments it named", async () => {
    const { h, id } = await setup({ promptCapabilities: { image: false, embeddedContext: true } });
    expect(await h.pool.attach(id, image("i1"))).toEqual({ ok: true });
    expect(await h.pool.attach(id, file("f1", "a.txt", "x"))).toEqual({ ok: true });
    expect(codeOf(await h.pool.send(id, "see", undefined, undefined, ["i1"]))).toBe("attachment-not-accepted");
    expect(codeOf(await h.pool.send(id, "see", undefined, undefined, ["i1"]))).toBe("attachment-unknown");
    expect(await sendAndWait(h, id, "", ["f1"])).toEqual({ ok: true });
  });

  it("a busy refusal keeps what was staged, so the owner can send it again", async () => {
    let release!: () => void;
    const hold = new Promise<void>((done) => (release = done));
    const { h, fake, id } = await setup({ promptCapabilities: BOTH, hold });
    const from = h.rec.events.length;
    expect(await h.pool.send(id, "first")).toEqual({ ok: true });
    expect(await h.pool.attach(id, image("i1"))).toEqual({ ok: true });
    expect(codeOf(await h.pool.send(id, "see", undefined, undefined, ["i1"]))).toBe("busy");
    release();
    await waitFor(() => turnEnded(h.rec.events.slice(from), id), "the first turn to end");
    expect(await sendAndWait(h, id, "see", ["i1"])).toEqual({ ok: true });
    expect(fake.prompts.at(-1)).toContainEqual({ type: "image", data: b64("img"), mimeType: "image/png" });
  });

  it("answers a command it cannot read with a refusal under its commandId, not silence", async () => {
    const { h, id } = await setup({ promptCapabilities: BOTH });
    const { handler, sent } = handlerFor(h);
    const result = (commandId: string) => sent.find((frame) => frame.type === "conversation-result" && frame.commandId === commandId);
    // One base64 character past the piece bound.
    const tooLong = { conversationId: id, ...image("i1"), size: 600_000, data: b64(Buffer.alloc(524_292)) };
    await handler.handle({ type: "conversation-command", sessionId: "worker", commandId: "big", command: { type: "ui.conversation.attach", payload: tooLong } });
    expect(result("big")).toMatchObject({ ok: false, error: { code: "attachment-too-large" } });
    const { index: _index, ...noIndex } = image("i2");
    await handler.handle({ type: "conversation-command", sessionId: "worker", commandId: "odd", command: { type: "ui.conversation.attach", payload: { conversationId: id, ...noIndex } } });
    expect(result("odd")).toMatchObject({ ok: false, error: { code: "attachment-type" } });
    for (const commandId of ["big", "odd"]) expect(conversationResultFrameSchema.safeParse(result(commandId)).success).toBe(true);
  });
});

describe("022 T616 a replayed picture (R-343)", () => {
  it("becomes an image attachment of the owner's message", async () => {
    const first = await setup({ promptCapabilities: BOTH }, { browserRunId: "run-a" });
    await first.h.pool.shutdown();

    const replay: acp.SessionNotification["update"][] = [
      { sessionUpdate: "user_message_chunk", content: { type: "image", data: b64("img"), mimeType: "image/png" } },
      { sessionUpdate: "user_message_chunk", content: { type: "text", text: "what is this?" } },
      { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "a picture" } },
    ];
    const fake = fakeAgents({ promptCapabilities: BOTH, replay });
    const other = await poolHarness({ spawnAgent: fake.spawn, store: false, dir: first.h.dir, index: first.h.index, browserRunId: "run-b" });
    harnesses.push(other);
    expect((await other.pool.open(first.id)).ok).toBe(true);
    await waitFor(() => other.rec.of(first.id).some((entry) => entry.event.type === "text" && entry.event.role === "agent"), "the replay");

    const owner: ConversationEvent[] = ownerTexts(other, first.id);
    const withImage = owner.find((event) => event.type === "text" && event.attachments !== undefined);
    expect(withImage).toMatchObject({ attachments: [{ kind: "image", name: "image" }] });
    expect(owner.map((event) => (event.type === "text" ? event.text : "")).join("")).toBe("what is this?");
    for (const event of owner) expect(conversationEventSchema.safeParse(event).success).toBe(true);
  });
});

/**
 * issue #96 item 5 (extends 022 R-343): a continued conversation's replay brings an attached page or file back
 * as text (Usher wraps a resource as `<attached-page>`; an agent without context got the broker's own
 * `Attached tab:` / `Attached file:` text). The owner's bubble shows a chip naming it, never its text.
 */
describe("a replayed attached page or file (issue #96 item 5)", () => {
  const PAGE = "A page\n\n" + "visible words ".repeat(50);

  /** Continues a conversation whose agent replays `replay`; what the owner's and the agent's bubbles then hold. */
  async function replayed(replay: acp.SessionNotification["update"][]) {
    const first = await setup({ promptCapabilities: BOTH }, { browserRunId: "run-a" });
    await first.h.pool.shutdown();
    const fake = fakeAgents({ promptCapabilities: BOTH, replay });
    const other = await poolHarness({ spawnAgent: fake.spawn, store: false, dir: first.h.dir, index: first.h.index, browserRunId: "run-b" });
    harnesses.push(other);
    expect((await other.pool.open(first.id)).ok).toBe(true);
    await waitFor(() => other.rec.of(first.id).some((entry) => entry.event.type === "text" && entry.event.role === "agent"), "the replay");
    const owner = ownerTexts(other, first.id);
    for (const event of owner) expect(conversationEventSchema.safeParse(event).success).toBe(true);
    const texts = (role: "owner" | "agent") =>
      other.rec
        .of(first.id)
        .flatMap((entry) => (entry.event.type === "text" && entry.event.role === role ? [entry.event.text] : []))
        .join("");
    return { ownerText: texts("owner"), agentText: texts("agent"), attachments: owner.flatMap((event) => event.attachments ?? []) };
  }
  const user = (text: string): acp.SessionNotification["update"] => ({ sessionUpdate: "user_message_chunk", content: { type: "text", text } });
  const agent = (text: string): acp.SessionNotification["update"] => ({ sessionUpdate: "agent_message_chunk", content: { type: "text", text } });

  describe("046 R-612: a picture named by its line is one chip", () => {
    const picture: acp.SessionNotification["update"] = {
      sessionUpdate: "user_message_chunk",
      content: { type: "image", data: b64("img"), mimeType: "image/png" },
    };

    it("the line joined to the typed words, then the image: one image chip carrying the name", async () => {
      const result = await replayed([user("why?\nAttached picture: a.png"), picture, agent("ok")]);
      expect(result.attachments).toEqual([{ kind: "image", name: "a.png" }]);
      expect(result.ownerText).toBe("why?");
    });

    it("each line its own block, each followed by its image: one chip per picture, in order", async () => {
      const result = await replayed([
        user("why?"),
        user("Attached picture: a.png"),
        picture,
        user("Attached picture: b (2).png"),
        picture,
        agent("ok"),
      ]);
      expect(result.attachments).toEqual([
        { kind: "image", name: "a.png" },
        { kind: "image", name: "b (2).png" },
      ]);
    });

    it("an image with no line before it is the unnamed picture chip, as before (022 R-343)", async () => {
      const result = await replayed([user("Attached picture: a.png"), picture, picture, agent("ok")]);
      expect(result.attachments).toEqual([
        { kind: "image", name: "a.png" },
        { kind: "image", name: "image" },
      ]);
    });
  });

  it("shows Usher's <attached-page> as a tab chip named by the title, with the typed words kept", async () => {
    const wrapped = `summarise this\n<attached-page uri="https://example.test/a">\n${PAGE}\n</attached-page>`;
    const result = await replayed([user(wrapped), agent("done")]);
    expect(result.attachments).toEqual([{ kind: "tab", name: "A page" }]);
    expect(result.ownerText).toBe("summarise this");
  });

  it("shows an attached page with no typed words as a chip alone, and names it by its address when it has no title", async () => {
    const result = await replayed([user(`<attached-page uri="https://example.test/b">\n\n\nbody text\n</attached-page>`), agent("done")]);
    expect(result.attachments).toEqual([{ kind: "tab", name: "https://example.test/b" }]);
    expect(result.ownerText).toBe("");
  });

  it("shows the broker's own 'Attached tab:' and 'Attached file:' text blocks as chips", async () => {
    const result = await replayed([
      user("see these"),
      user("Attached tab: A page (https://example.test/a)\n\n" + "words ".repeat(100)),
      user("Attached file: data (2).csv\n\na,b\n1,2"),
      agent("done"),
    ]);
    expect(result.attachments).toEqual([
      { kind: "tab", name: "A page" },
      { kind: "file", name: "data (2).csv" },
    ]);
    expect(result.ownerText).toBe("see these");
  });

  it("shows a file Usher joined to the typed words and a page as chips, each file apart", async () => {
    const joined =
      `compare\n<attached-page uri="https://example.test/a">\nA page\n\nwords\n</attached-page>\n` +
      "Attached file: one.txt\n\nfirst\nAttached file: two.txt\n\nsecond";
    const result = await replayed([user(joined), agent("done")]);
    expect(result.attachments).toEqual([
      { kind: "tab", name: "A page" },
      { kind: "file", name: "one.txt" },
      { kind: "file", name: "two.txt" },
    ]);
    expect(result.ownerText).toBe("compare");
  });

  it("shows a replayed resource block as a tab chip named by the title, or by the address without one", async () => {
    const result = await replayed([
      { sessionUpdate: "user_message_chunk", content: { type: "resource", resource: { uri: "https://example.test/a", mimeType: "text/plain", text: PAGE } } },
      { sessionUpdate: "user_message_chunk", content: { type: "resource", resource: { uri: "https://example.test/c", mimeType: "text/plain", text: "just text" } } },
      agent("done"),
    ]);
    expect(result.attachments).toEqual([
      { kind: "tab", name: "A page" },
      { kind: "tab", name: "https://example.test/c" },
    ]);
    expect(result.ownerText).toBe("");
  });

  it("redacts a chip's name like the bubble text it replaces (an untitled page is named by its address)", async () => {
    const url = "https://example.test/cb?access_token=abcdefgh12345678";
    const results = [
      await replayed([user(`Attached tab:  (${url})\n\nbody`), agent("done")]),
      await replayed([user(`<attached-page uri="${url}">\n\n\nbody\n</attached-page>`), agent("done")]),
      await replayed([
        { sessionUpdate: "user_message_chunk", content: { type: "resource", resource: { uri: url, mimeType: "text/plain", text: "just text" } } },
        agent("done"),
      ]),
    ];
    for (const result of results) {
      expect(result.attachments).toHaveLength(1);
      expect(JSON.stringify(result.attachments)).not.toContain("abcdefgh12345678");
      expect(result.attachments[0]?.name).toContain("[redacted]");
    }
  });

  it("leaves an agent's reply untouched, even one that starts with the words 'Attached tab:'", async () => {
    const reply = "Attached tab: A page (https://example.test/a)\n\nthe summary";
    const result = await replayed([user("hi"), agent(reply)]);
    expect(result.agentText).toBe(reply);
    expect(result.attachments).toEqual([]);
  });

  it("leaves the owner's own words that merely mention the marker as text", async () => {
    const mention = "please read the Attached file: notes.txt and the Attached tab: x again";
    const second = "Attached file is the word I typed";
    const result = await replayed([user(mention), user(second), agent("done")]);
    expect(result.ownerText).toBe(mention + second);
    expect(result.attachments).toEqual([]);
  });
});

/**
 * 042 T1177 F7 (R-568, supersedes 023 R-366's file): an agent that takes no page context gets the tab as
 * one text block - a header naming it as an attached tab with its title and address, a blank line, the
 * tab's text - and no file is written for it. An agent that takes context gets the resource as before.
 */
describe("the tab as text for an agent without page context (T1177 F7)", () => {
  const NO_CONTEXT = { image: true, embeddedContext: false };

  it.runIf(process.platform === "win32")("is one text block with title, address, blank line and text; no tab file, no path", async () => {
    const { h, fake, id } = await setup({ promptCapabilities: NO_CONTEXT });
    expect(await h.pool.attach(id, tab("t1"))).toEqual({ ok: true });
    expect(await h.pool.attach(id, file("f1", "data.csv", "a,b"))).toEqual({ ok: true });
    expect(await sendAndWait(h, id, "summarise", ["t1", "f1"])).toEqual({ ok: true });

    expect(fake.prompts.at(-1)).toEqual([
      { type: "text", text: "summarise" },
      { type: "text", text: "Attached tab: A page (https://example.test/a)\n\nvisible words" },
      { type: "text", text: "Attached file: data.csv\n\na,b" },
    ]);
    expect(JSON.stringify(fake.prompts.at(-1))).not.toContain(ATTACHMENTS_FOLDER);
    // The owner's bubble shows the tab as the composer did.
    expect(ownerTexts(h, id).at(-1)?.attachments?.[0]).toEqual({ kind: "tab", name: "A page", cut: true });
    // Only the file's copy is in the folder (as before); no `.txt` was written for the tab.
    const folder = await realpath(join(h.dir, "data", "scratch", id, ATTACHMENTS_FOLDER));
    expect((await readdir(folder)).sort()).toEqual(["data.csv"]);
  });

  it("an agent that takes page context still gets the tab as a resource, and no file is written", async () => {
    const { h, fake, id } = await setup({ promptCapabilities: BOTH });
    expect(await h.pool.attach(id, tab("t1"))).toEqual({ ok: true });
    expect(await sendAndWait(h, id, "see", ["t1"])).toEqual({ ok: true });
    expect(fake.prompts.at(-1)).toEqual([
      { type: "text", text: "see" },
      { type: "resource", resource: { uri: "https://example.test/a", mimeType: "text/plain", text: "A page\n\nvisible words" } },
    ]);
    expect(await readdir(join(h.dir, "data", "scratch", id, ATTACHMENTS_FOLDER)).catch(() => [])).toEqual([]);
  });

  it("an agent that says nothing about context (the ACP default: none) gets the tab as text too", async () => {
    const { h, fake, id } = await setup();
    expect(await h.pool.attach(id, tab("t1"))).toEqual({ ok: true });
    expect(await sendAndWait(h, id, "see", ["t1"])).toEqual({ ok: true });
    expect(fake.prompts.at(-1)?.[1]).toMatchObject({ type: "text", text: "Attached tab: A page (https://example.test/a)\n\nvisible words" });
  });
});

/**
 * 046 R-611, R-612 (FR-675, FR-676): what `promptBlocks` says of a file without text and of a picture.
 * A file without text is one line - its name, type (by its extension) and size (KB, or MB with at most
 * one decimal; 1 MB is 1024 KB; anything under 1 KB is 1 KB) - and none of its content. Each picture's
 * image block is preceded by a line naming it. Text files and the tab are as before.
 */
describe("046 the prompt names what the agent cannot read (R-611, R-612)", () => {
  const notReadable = (name: string, type: string, size: string) =>
    `Attached file: ${name} (${type}, ${size}) - not readable here; it can be put into a page's file input with file_upload by this name.`;
  const fileOf = (name: string, size: number, text?: string): ReadyAttachment => ({
    kind: "file",
    id: name,
    name,
    size,
    path: `C:\\folder\\${name}`,
    ...(text === undefined ? {} : { text }),
  });
  const picture = (name: string): ReadyAttachment => ({ kind: "image", id: name, name, size: 3, mimeType: "image/png", data: b64("img") });
  const onlyText = (blocks: acp.ContentBlock[]) => (blocks[0]?.type === "text" ? blocks[0].text : "");

  it("a file without text is exactly one line: name, type, size, and how it can be used", () => {
    expect(promptBlocks("", [fileOf("report.zip", 2_048)])).toEqual([{ type: "text", text: notReadable("report.zip", "application/zip", "2 KB") }]);
    expect(promptBlocks("see", [fileOf("scan.PDF", 400 * 1024)])).toEqual([
      { type: "text", text: "see" },
      { type: "text", text: notReadable("scan.PDF", "application/pdf", "400 KB") },
    ]);
  });

  it("says plainly that a file over file_upload's per-call bound cannot be uploaded either; one at the bound keeps the line", () => {
    const bound = Math.floor((AGENT_UPLOAD_MAX_BASE64_CHARS * 3) / 4);
    expect(promptBlocks("", [fileOf("at-bound.zip", bound)])).toEqual([
      { type: "text", text: notReadable("at-bound.zip", "application/zip", "513 KB") },
    ]);
    expect(promptBlocks("", [fileOf("video.mp4", bound + 1), fileOf("scan.pdf", 3 * 1024 * 1024)])).toEqual([
      {
        type: "text",
        text: "Attached file: video.mp4 (application/octet-stream, 513 KB) - not readable here, and over the 513 KB file_upload can put into a page in one call, so it cannot be uploaded either.",
      },
      {
        type: "text",
        text: "Attached file: scan.pdf (application/pdf, 3 MB) - not readable here, and over the 513 KB file_upload can put into a page in one call, so it cannot be uploaded either.",
      },
    ]);
  });

  it("names the type by the extension, and an extension nobody listed as bytes", () => {
    const typeOf = (name: string) => onlyText(promptBlocks("", [fileOf(name, 10)])).match(/\((.+), 1 KB\)/u)?.[1];
    expect(typeOf("a.png")).toBe("image/png");
    expect(typeOf("a.json")).toBe("application/json");
    expect(typeOf("a.csv")).toBe("text/csv");
    expect(typeOf("a.bin")).toBe("application/octet-stream");
    expect(typeOf("no-extension")).toBe("application/octet-stream");
  });

  it("gives the size in whole KB under 1 MB (at least 1 KB), and in MB with at most one decimal from there", () => {
    const sizeOf = (bytes: number) => onlyText(promptBlocks("", [fileOf("a.zip", bytes)])).match(/application\/zip, ([^)]+)\)/u)?.[1];
    expect(sizeOf(0)).toBe("1 KB");
    expect(sizeOf(500)).toBe("1 KB");
    expect(sizeOf(1_024)).toBe("1 KB");
    expect(sizeOf(1_536)).toBe("2 KB");
    expect(sizeOf(500 * 1_024)).toBe("500 KB");
    expect(sizeOf(1_023 * 1_024)).toBe("1023 KB");
    expect(sizeOf(1_024 * 1_024 - 100)).toBe("1 MB");
    expect(sizeOf(1_024 * 1_024)).toBe("1 MB");
    expect(sizeOf(1.5 * 1_024 * 1_024)).toBe("1.5 MB");
    expect(sizeOf(Math.round(2.04 * 1_024 * 1_024))).toBe("2 MB");
    expect(sizeOf(Math.round(2.06 * 1_024 * 1_024))).toBe("2.1 MB");
    expect(sizeOf(25 * 1_024 * 1_024)).toBe("25 MB");
  });

  it("puts a line naming each picture before its image block", () => {
    expect(promptBlocks("why?", [picture("shot.png"), picture("shot (2).png")])).toEqual([
      { type: "text", text: "why?" },
      { type: "text", text: "Attached picture: shot.png" },
      { type: "image", data: b64("img"), mimeType: "image/png" },
      { type: "text", text: "Attached picture: shot (2).png" },
      { type: "image", data: b64("img"), mimeType: "image/png" },
    ]);
  });

  it("leaves a text file and the tab as they were", () => {
    const tabReady: ReadyAttachment = { kind: "tab", id: "t", name: "A page", size: 5, url: "https://e.test/a", title: "A page", text: "words", cut: false };
    expect(promptBlocks("", [fileOf("a.txt", 1, "x"), tabReady], true)).toEqual([
      { type: "text", text: "Attached tab: A page (https://e.test/a)\n\nwords" },
      { type: "text", text: "Attached file: a.txt\n\nx" },
    ]);
    expect(promptBlocks("", [fileOf("empty.txt", 0, "")])).toEqual([{ type: "text", text: "Attached file: empty.txt\n\n" }]);
  });
});
