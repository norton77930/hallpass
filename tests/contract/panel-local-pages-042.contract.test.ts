import { describe, expect, it } from "vitest";
import { contractExport, contractSchema, expectAccepted } from "./helpers.js";

/**
 * 042 FR-610, R-569 - what a side-panel agent is told about a local-file or browser-internal page.
 *
 * No closed code grows for it: the refusal is the existing `not-readable` / `not-actionable` with
 * the existing `restricted-page` reason and structured refusal, and the sentence rides in `hint`.
 * Pinned here because the worker composes it and the agent acts on it - it has to say plainly that
 * the page is off limits and that there is no other way in, which is what the T1178 probe's agent
 * went looking for.
 */
describe("042 FR-610 local-page refusal (R-569)", () => {
  it("is one sentence that names the rule and tells the agent to stop", () => {
    const hint = contractExport<string>("LOCAL_PAGE_HINT");
    expect(hint).toBe(
      "Side-panel agents may not open, photograph, read or act on local files or browser pages (file:, " +
        "view-source:, chrome: and the like), so nothing from that page was returned. Do not try another " +
        "way; tell your user the task needs a web page.",
    );
  });

  it("fits a whole call's answer and a batch step's answer as they stand", () => {
    const hint = contractExport<string>("LOCAL_PAGE_HINT");
    const refusal = { reason: "restricted-page" };
    for (const outcome of ["not-readable", "not-actionable"]) {
      expectAccepted(
        contractSchema("agentNativeResponseSchema"),
        { callId: "call-1", outcome, reason: "restricted-page", refusal, hint },
        `a ${outcome} local-page answer`,
      );
      expectAccepted(
        contractSchema("agentBatchStepResultSchema"),
        { index: 0, outcome, reason: "restricted-page", hint },
        `a ${outcome} local-page batch step`,
      );
    }
  });
});
