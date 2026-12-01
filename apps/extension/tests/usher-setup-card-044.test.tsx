import { act, cleanup, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  agentPanelCommandSchema,
  panelAgentEntry,
  type ConversationAgentAvailability,
  type ConversationInstallState,
  type ConversationPanelState,
} from "@hallpass/contracts";
import { installAgentPort, project, renderShell, ui, uninstallAgentPort, type FakeAgentPort } from "./helpers/agent-shell-harness.js";
import { CONVERSATION_READY, commandsSent, installTabStorage, withConversation } from "./helpers/conversation-fixtures.js";

/**
 * 044 US2, FR-635 - FR-638, R-596 (T1251, T1252) - the first-open card: with Usher not startable the new
 * conversation shows one card in the welcome's place that lists both steps (download, then a model key),
 * marks the current one and sends the commands that move it on. Variant A of the owner's pick; the
 * states are data-model.md "First-open card states".
 */

const settle = async () => {
  await act(async () => {
    await Promise.resolve();
  });
};
const INSTALL: ConversationInstallState = {
  phase: "downloading",
  percent: 42,
  etaSeconds: 20,
  startedAt: "2026-12-01T00:00:00.000Z",
  browserId: "browser-1",
};
const usher = panelAgentEntry("usher");
const size = usher.obtain.kind === "fetched" ? usher.obtain.downloadSize : "";
const state = (agent: Partial<ConversationAgentAvailability>, extra: Partial<ConversationPanelState> = {}): ConversationPanelState => ({
  ...CONVERSATION_READY,
  consent: "granted",
  agents: [{ agent: "usher", availability: "needs-install", ...agent } as ConversationAgentAvailability],
  ...extra,
});
const card = () => document.querySelector<HTMLElement>("[data-usher-card]");
const cardState = () => card()?.getAttribute("data-usher-card");
const box = () => document.querySelector<HTMLTextAreaElement>(".agent-conversation-composer textarea")!;
const type = (command: unknown) => (command as { type: string }).type;
const button = (name: string) => within(card()!).getByRole("button", { name });
const buttons = () => within(card()!).queryAllByRole("button").map((each) => each.textContent);

describe("T1251 the first-open card shows each state", () => {
  let port: FakeAgentPort;

  beforeEach(() => {
    port = installAgentPort();
    installTabStorage();
  });

  afterEach(() => {
    cleanup();
    uninstallAgentPort();
  });

  async function open(conversation: ConversationPanelState, locale: "en-US" | "zh-TW" = "en-US") {
    renderShell(locale);
    project(port, withConversation(conversation));
    await settle();
  }

  /** What every state shares: no welcome, a disabled composer, the MCP pointer, one scroll area. */
  function expectFrame() {
    expect(document.querySelector(".agent-conversation-welcome")).toBeNull();
    expect(screen.queryByRole("group", { name: ui("conversation.suggest.label") })).toBeNull();
    expect(box().disabled).toBe(true);
    const pointer = within(card()!);
    expect(pointer.getByText(ui("conversation.setup.mcp.title"))).toBeTruthy();
    expect(pointer.getByText(ui("conversation.setup.mcp.body"))).toBeTruthy();
    expect(pointer.getByRole("button", { name: ui("conversation.mcpRoute.link") })).toBeTruthy();
    expect(card()!.style.maxHeight).toBe("");
  }

  it("needs-download/consent: names the size and where Usher runs, and offers Allow and download", async () => {
    await open(state({}, { consent: "unknown" }));

    expect(cardState()).toBe("needs-download-consent");
    expectFrame();
    const text = card()!.textContent ?? "";
    expect(text).toContain(size);
    expect(text).toContain(ui("conversation.usher.step1.body"));
    expect(text).toContain(ui("conversation.usher.step2.title"));
    expect(text).toContain(ui("conversation.usher.step2.later"));
    expect(buttons()).toEqual([ui("conversation.usher.allowDownload"), ui("conversation.mcpRoute.link")]);
  });

  it("needs-download: the same card with Download and install once the consent is given", async () => {
    await open(state({}));

    expect(cardState()).toBe("needs-download");
    expectFrame();
    expect(card()!.textContent).toContain(size);
    expect(buttons()).toEqual([ui("conversation.usher.download"), ui("conversation.mcpRoute.link")]);
  });

  it("downloading: the bar, the percent, the time left and Cancel; no download button", async () => {
    await open(state({ installing: "downloading", install: INSTALL }));

    expect(cardState()).toBe("downloading");
    expectFrame();
    const bar = within(card()!).getByRole("progressbar");
    expect(bar.getAttribute("aria-valuenow")).toBe("42");
    expect(card()!.textContent).toContain("42");
    expect(card()!.textContent).toContain(ui("conversation.usher.eta.short"));
    expect(buttons()).toEqual([ui("conversation.usher.cancel"), ui("conversation.mcpRoute.link")]);
  });

  it("downloading: no percent and no time while it is only preparing", async () => {
    await open(state({ installing: "preparing", install: { ...INSTALL, phase: "preparing", percent: null, etaSeconds: null } }));

    expect(cardState()).toBe("downloading");
    expect(card()!.textContent).toContain(ui("conversation.usher.progress.preparing"));
    expect(within(card()!).getByRole("progressbar").getAttribute("aria-valuenow")).toBeNull();
  });

  it.each([
    ["interrupted", "conversation.usher.failed.interrupted"],
    ["failed", "conversation.usher.failed.failed"],
    ["cancelled", "conversation.usher.failed.cancelled"],
  ] as const)("download-failed (%s): says what happened, what to do next, and links to the details", async (phase, key) => {
    await open(state({ install: { ...INSTALL, phase } }));

    expect(cardState()).toBe("download-failed");
    expectFrame();
    expect(card()!.textContent).toContain(ui(key));
    expect(buttons()).toEqual([ui("conversation.usher.tryAgain"), ui("conversation.usher.details"), ui("conversation.mcpRoute.link")]);
  });

  it("needs-sign-in: step 1 done, step 2 current with Usher's own command, Copy and Check again", async () => {
    await open(state({ availability: "needs-sign-in" }));

    expect(cardState()).toBe("needs-sign-in");
    expectFrame();
    const text = card()!.textContent ?? "";
    expect(text).toContain(ui("conversation.usher.done"));
    expect(text).toContain(usher.signIn.command!);
    expect(text).not.toContain(ui("conversation.usher.step2.later"));
    expect(buttons()).toEqual([ui("conversation.usher.copy"), ui("conversation.usher.checkAgain"), ui("conversation.mcpRoute.link")]);
  });

  it("checking: a checking line and Check again", async () => {
    await open(state({ availability: "checking" }));

    expect(cardState()).toBe("checking");
    expectFrame();
    expect(card()!.textContent).toContain(ui("conversation.usher.checking"));
    expect(buttons()).toEqual([ui("conversation.usher.checkAgain"), ui("conversation.mcpRoute.link")]);
  });

  // A stored `done` install-state outlives the install tree (a pin bump, a deleted folder): once the broker
  // has checked after the download ended and still says needs-install, the card offers the download (FR-635a).
  const DONE: ConversationInstallState = { ...INSTALL, phase: "done", percent: 100, etaSeconds: null, endedAt: "2026-12-01T00:10:00.000Z" };

  it("a done install checked after it ended and still needs-install: offers the download once consented", async () => {
    await open(state({ install: DONE, checkedAt: "2026-12-01T00:20:00.000Z" }));

    expect(cardState()).toBe("needs-download");
    expect(buttons()).toEqual([ui("conversation.usher.download"), ui("conversation.mcpRoute.link")]);
  });

  it("a done install checked in the same millisecond it ended counts as checked: offers the download", async () => {
    await open(state({ install: DONE, checkedAt: DONE.endedAt }));

    expect(cardState()).toBe("needs-download");
  });

  it("a done install checked after it ended and still needs-install: asks for the consent first without it", async () => {
    await open(state({ install: DONE, checkedAt: "2026-12-01T00:20:00.000Z" }, { consent: "unknown" }));

    expect(cardState()).toBe("needs-download-consent");
  });

  it.each([
    ["not checked yet", undefined],
    ["checked before the download ended", "2026-12-01T00:05:00.000Z"],
  ])("a done install %s: still checking", async (_name, checkedAt) => {
    await open(state({ install: DONE, ...(checkedAt === undefined ? {} : { checkedAt }) }));

    expect(cardState()).toBe("checking");
  });

  it("ready: no card; the welcome and its suggestions as before, and the box is open", async () => {
    await open(state({ availability: "ready", version: "0.3.0" }));

    expect(card()).toBeNull();
    expect(document.querySelector(".agent-conversation-welcome")).not.toBeNull();
    expect(screen.getByRole("group", { name: ui("conversation.suggest.label") })).toBeTruthy();
    expect(box().disabled).toBe(false);
  });

  it("is not shown while the worker has reported no agent at all", async () => {
    await open({ ...CONVERSATION_READY, agents: [] });

    expect(card()).toBeNull();
  });

  it("names Usher, and Claude Code only in the MCP pointer; no agent chip", async () => {
    await open(state({ availability: "needs-sign-in" }));

    expect(card()!.textContent).toContain("Usher");
    expect(card()!.textContent).toContain("Claude Code");
    expect(card()!.textContent).not.toMatch(/Hermes|DeepSeek/);
    expect(document.querySelector("button[data-chip=agent]")).toBeNull();
  });

  it("reads in zh-TW from the same entry data", async () => {
    await open(state({ availability: "needs-sign-in" }), "zh-TW");

    expect(card()!.textContent).toContain(usher.signIn.command!);
    expect(within(card()!).getByRole("button", { name: "再檢查一次" })).toBeTruthy();
  });
});

describe("T1252 the card's buttons send the commands that move it on", () => {
  let port: FakeAgentPort;

  beforeEach(() => {
    port = installAgentPort();
    installTabStorage();
  });

  afterEach(() => {
    cleanup();
    uninstallAgentPort();
    vi.restoreAllMocks();
  });

  async function open(conversation: ConversationPanelState) {
    renderShell("en-US");
    project(port, withConversation(conversation));
    await settle();
  }
  const sent = () => commandsSent(port).filter((command) => type(command).startsWith("ui.conversation.") || type(command) === "ui.agent.open-settings");
  const validPanelCommands = () => {
    for (const command of port.sent) expect(agentPanelCommandSchema.safeParse(command).success, JSON.stringify(command)).toBe(true);
  };

  it("Allow and download sends the consent, then the install", async () => {
    await open(state({}, { consent: "unknown" }));
    fireEvent.click(button(ui("conversation.usher.allowDownload")));

    expect(sent()).toEqual([
      { type: "ui.conversation.consent", payload: { granted: true } },
      { type: "ui.conversation.install", payload: { agent: "usher" } },
    ]);
    validPanelCommands();
  });

  it("Download and install sends the install alone", async () => {
    await open(state({}));
    fireEvent.click(button(ui("conversation.usher.download")));

    expect(sent()).toEqual([{ type: "ui.conversation.install", payload: { agent: "usher" } }]);
    validPanelCommands();
  });

  it("Cancel sends install-cancel", async () => {
    await open(state({ installing: "downloading", install: INSTALL }));
    fireEvent.click(button(ui("conversation.usher.cancel")));

    expect(sent()).toEqual([{ type: "ui.conversation.install-cancel", payload: { agent: "usher" } }]);
    validPanelCommands();
  });

  it("Try again sends the install", async () => {
    await open(state({ install: { ...INSTALL, phase: "interrupted" } }));
    fireEvent.click(button(ui("conversation.usher.tryAgain")));

    expect(sent()).toEqual([{ type: "ui.conversation.install", payload: { agent: "usher" } }]);
    validPanelCommands();
  });

  it("Check again sends check-agents for Usher, from the sign-in step and from the checking line", async () => {
    await open(state({ availability: "needs-sign-in" }));
    fireEvent.click(button(ui("conversation.usher.checkAgain")));
    cleanup();
    await open(state({ availability: "checking" }));
    fireEvent.click(button(ui("conversation.usher.checkAgain")));

    expect(sent()).toEqual([
      { type: "ui.conversation.check-agents", payload: { agent: "usher" } },
      { type: "ui.conversation.check-agents", payload: { agent: "usher" } },
    ]);
    validPanelCommands();
  });

  it("View details opens Usher's card on the settings page; Pairing steps opens the outside agents", async () => {
    await open(state({ install: { ...INSTALL, phase: "failed" } }));
    fireEvent.click(button(ui("conversation.usher.details")));
    fireEvent.click(button(ui("conversation.mcpRoute.link")));

    expect(sent()).toEqual([
      { type: "ui.agent.open-settings", payload: { route: "#agents/usher" } },
      { type: "ui.agent.open-settings", payload: { route: "#sites" } },
    ]);
    validPanelCommands();
  });

  it("Copy puts the entry's command on the clipboard and says so", async () => {
    const writeText = vi.fn(() => Promise.resolve());
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    await open(state({ availability: "needs-sign-in" }));
    fireEvent.click(button(ui("conversation.usher.copy")));
    await settle();

    expect(writeText).toHaveBeenCalledWith(usher.signIn.command);
    expect(within(card()!).getByRole("button", { name: ui("conversation.usher.copied") })).toBeTruthy();
    expect(sent()).toEqual([]);
  });
});
