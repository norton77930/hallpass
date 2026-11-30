import { afterEach, describe, expect, it, vi } from "vitest";
import { failedStepReason } from "../src/broker/conversation.js";
import { poolHarness } from "./conversation-harness.js";

/**
 * 042 T1147 (R-562, contracts/tool-answers.md): a failed browser step's row says why in one closed
 * word, read from the hallpass tool's failed answer: `queue-timeout`, `tab-busy`, `refused-by-site`, or
 * `other`. A successful row carries no reason, nor does a failed row of a tool that is not Hallpass's.
 */

vi.setConfig({ testTimeout: 60_000 });

type Harness = Awaited<ReturnType<typeof poolHarness>>;
let h: Harness | undefined;
afterEach(async () => {
  await h?.cleanup();
  h = undefined;
});

const text = (value: string) => [{ type: "content" as const, content: { type: "text" as const, text: value } }];
const answer = (value: Record<string, unknown>) => JSON.stringify(value);

describe("failedStepReason", () => {
  it.each([
    [answer({ outcome: "busy", reason: "queue-timeout" }), "queue-timeout"],
    [answer({ outcome: "busy", reason: "tab-in-flight" }), "tab-busy"],
    [answer({ outcome: "denied", reason: "owner-declined", refusal: "The owner declined." }), "refused-by-site"],
    [answer({ outcome: "denied", reason: "site-blocked" }), "refused-by-site"],
    [answer({ outcome: "failed", reason: "element-not-found" }), "other"],
    [answer({ outcome: "busy", reason: "something-new" }), "other"],
    ["not json at all", "other"],
    [`Error: ${answer({ outcome: "busy", reason: "queue-timeout" })}`, "queue-timeout"],
  ])("%s -> %s", (value, reason) => {
    expect(failedStepReason(text(value))).toBe(reason);
  });

  it("no content is other", () => {
    expect(failedStepReason(undefined)).toBe("other");
    expect(failedStepReason([])).toBe("other");
  });
});

describe("the tool row (R-562)", () => {
  const rows = (harness: Harness, id: string) => harness.rec.of(id).map((entry) => entry.event).filter((event) => event.type === "tool");

  it.each([
    [answer({ outcome: "busy", reason: "queue-timeout" }), "queue-timeout"],
    [answer({ outcome: "busy", reason: "tab-in-flight" }), "tab-busy"],
    [answer({ outcome: "denied", reason: "owner-declined" }), "refused-by-site"],
    [answer({ outcome: "failed", reason: "navigation-failed" }), "other"],
  ])("a failed hallpass step answering %s ends failed with reason %s", async (value, reason) => {
    h = await poolHarness();
    const id = await h.start();
    await h.turn(id, `mcp-result:click:failed:${encodeURIComponent(value)}`);
    expect(rows(h, id).at(-1)).toMatchObject({ type: "tool", status: "failed", reason });
  });

  it("a successful step carries no reason", async () => {
    h = await poolHarness();
    const id = await h.start();
    await h.turn(id, `mcp-result:get_page_text:completed:${encodeURIComponent("page text")}`);
    const all = rows(h, id);
    expect(all.at(-1)).toMatchObject({ type: "tool", status: "done" });
    expect(all.some((row) => "reason" in row)).toBe(false);
  });

  it("no row carries the removed byRule", async () => {
    h = await poolHarness();
    const id = await h.start();
    await h.turn(id, `ask:meta:${encodeURIComponent("mcp__hallpass__find")}`);
    expect(rows(h, id).some((row) => "byRule" in row)).toBe(false);
  });
});
