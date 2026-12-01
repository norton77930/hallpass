import { act, cleanup, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { agentPanelCommandSchema, panelAgentEntry, type ConversationAgentAvailability, type ConversationPanelState } from "@hallpass/contracts";
import { lookup } from "../src/locales/catalog.js";
import { installAgentPort, project, renderShell, ui, uninstallAgentPort, type FakeAgentPort } from "./helpers/agent-shell-harness.js";
import { CONVERSATION_READY, VIEW, commandsSent, installTabStorage, withConversation } from "./helpers/conversation-fixtures.js";

/**
 * 042 US3, FR-599, R-560 (T1162) - with no ready agent the panel shows one setup card naming both
 * routes: a side-panel agent, with each offered agent's next step, and the MCP route for the agents in
 * a terminal. It is built from the panel's existing setup card; the first-open candidate being ready, or the owner choosing a ready agent, takes it away.
 */

const settle = async () => {
  await act(async () => {
    await Promise.resolve();
  });
};
const state = (agents: ConversationAgentAvailability[]): ConversationPanelState => ({
  ...CONVERSATION_READY,
  agents,
  choices: { enabled: { "claude-code": true, usher: false, codex: false, hermes: true, deepseek: false }, default: null },
});
const card = () => document.querySelector<HTMLElement>("[data-setup=no-agent]");
const agentChip = () => document.querySelector<HTMLButtonElement>("button[data-chip=agent]")!;
const box = () => document.querySelector<HTMLTextAreaElement>(".agent-conversation-composer textarea")!;

describe("T1162 the setup card", () => {
  let port: FakeAgentPort;

  beforeEach(() => {
    port = installAgentPort();
    installTabStorage();
  });

  afterEach(() => {
    cleanup();
    uninstallAgentPort();
  });

  async function open(agents: ConversationAgentAvailability[], locale: "en-US" | "zh-TW" = "en-US") {
    renderShell(locale);
    project(port, withConversation(state(agents)));
    await settle();
  }

  it("names the side-panel route with each offered agent and what to do next, and the MCP route", async () => {
    await open([
      { agent: "claude-code", availability: "needs-sign-in" },
      { agent: "hermes", availability: "missing" },
    ]);

    const setup = within(card()!);
    expect(setup.getByRole("heading", { level: 2, name: ui("conversation.setup.title") })).toBeTruthy();
    expect(setup.getByRole("heading", { level: 3, name: ui("conversation.setup.panel.title") })).toBeTruthy();
    // Claude Code is installed and waits for its sign-in: the entry's next step; Hermes is not installed.
    expect(setup.getByText(panelAgentEntry("claude-code").signIn.nextStep["en-US"])).toBeTruthy();
    expect(setup.getByText(ui("conversation.agentMenu.notReady.missing").replace("{agent}", "Hermes"))).toBeTruthy();
    expect(setup.getByRole("heading", { level: 3, name: ui("conversation.setup.mcp.title") })).toBeTruthy();
    expect(setup.getByText(ui("conversation.setup.mcp.body"))).toBeTruthy();
  });

  it("says it in zh-TW from the entry's own words", async () => {
    await open([{ agent: "claude-code", availability: "needs-sign-in" }, { agent: "hermes", availability: "missing" }], "zh-TW");

    expect(within(card()!).getByText(panelAgentEntry("claude-code").signIn.nextStep["zh-TW"])).toBeTruthy();
    expect(within(card()!).getByRole("heading", { level: 2 }).textContent).toBe(lookup("conversation.setup.title", "zh-TW"));
    expect(lookup("conversation.setup.title", "zh-TW")).not.toBe(ui("conversation.setup.title"));
  });

  it("its two links open the settings page: the agents for the panel route, the outside agents for the MCP route", async () => {
    await open([{ agent: "claude-code", availability: "missing" }, { agent: "hermes", availability: "missing" }]);

    fireEvent.click(within(card()!).getByRole("button", { name: ui("conversation.agentMenu.openSettings") }));
    fireEvent.click(within(card()!).getByRole("button", { name: ui("conversation.mcpRoute.link") }));

    expect(commandsSent(port).filter((command) => (command as { type: string }).type === "ui.agent.open-settings")).toEqual([
      { type: "ui.agent.open-settings", payload: { route: "#agents" } },
      { type: "ui.agent.open-settings", payload: { route: "#sites" } },
    ]);
    for (const command of port.sent) expect(agentPanelCommandSchema.safeParse(command).success).toBe(true);
  });

  it("is shown when only Hermes is ready (not a first-open candidate): Hermes stays in the picker, and choosing it takes the card away (FR-599)", async () => {
    await open([{ agent: "claude-code", availability: "needs-sign-in" }, { agent: "hermes", availability: "ready" }]);

    expect(card()).not.toBeNull();
    // The card lists what still needs setup; a ready agent is not said to be "not ready yet".
    expect(card()!.querySelector("li[data-agent=hermes]")).toBeNull();
    expect(card()!.querySelector("li[data-agent=claude-code]")).not.toBeNull();
    fireEvent.click(agentChip());
    const hermes = within(screen.getByRole("menu")).getByRole("menuitemradio", { name: /Hermes/ });
    expect(hermes.hasAttribute("disabled")).toBe(false);

    fireEvent.click(hermes);
    await settle();

    expect(card()).toBeNull();
    expect(screen.getByRole("button", { name: /^Agent: Hermes/ })).toBeTruthy();
  });

  it("keeps the agent picked in the panel for the next new conversation while no default is stored (FR-599: a later choice is kept)", async () => {
    await open([{ agent: "claude-code", availability: "needs-sign-in" }, { agent: "hermes", availability: "ready" }]);

    fireEvent.click(agentChip());
    fireEvent.click(within(screen.getByRole("menu")).getByRole("menuitemradio", { name: /Hermes/ }));
    fireEvent.change(document.querySelector<HTMLTextAreaElement>(".agent-conversation-composer textarea")!, { target: { value: "hello" } });
    fireEvent.click(screen.getByRole("button", { name: ui("conversation.composer.send") }));
    expect(commandsSent(port)[0]).toEqual({ type: "ui.conversation.start", payload: { agent: "hermes", folder: { kind: "scratch" } } });

    const started = {
      ...state([{ agent: "claude-code", availability: "needs-sign-in" }, { agent: "hermes", availability: "ready" }]),
      conversations: [{ ...VIEW, conversationId: "conv-fedcba9876543210", agent: "hermes" as const, title: "New" }],
      active: "conv-fedcba9876543210",
    };
    project(port, withConversation(started));
    project(port, withConversation(started));
    fireEvent.click(screen.getByRole("button", { name: ui("conversation.new") }));

    expect(screen.getByRole("button", { name: /^Agent: Hermes/ })).toBeTruthy();
    expect(card()).toBeNull();
  });

  it("is not shown when the first-open candidate is ready", async () => {
    await open([{ agent: "claude-code", availability: "ready" }, { agent: "hermes", availability: "missing" }]);

    expect(card()).toBeNull();
    expect(document.querySelector("[data-setup=not-ready]")).toBeNull();
    expect(screen.getByRole("button", { name: /^Agent: Claude Code/ })).toBeTruthy();
  });

  it("a stored default that is not ready keeps its own not-ready line while another agent is ready (FR-599: a choice is kept)", async () => {
    renderShell("en-US");
    project(port, withConversation({ ...state([{ agent: "claude-code", availability: "needs-sign-in" }, { agent: "hermes", availability: "ready" }]), choices: { enabled: { "claude-code": true, usher: false, codex: false, hermes: true, deepseek: false }, default: "claude-code" } }));
    await settle();

    expect(card()).toBeNull();
    expect(document.querySelector("[data-setup=not-ready]")).not.toBeNull();
  });

  it("a stored default with nothing ready shows the setup card", async () => {
    renderShell("en-US");
    project(port, withConversation({ ...state([{ agent: "claude-code", availability: "needs-sign-in" }, { agent: "hermes", availability: "missing" }]), choices: { enabled: { "claude-code": true, usher: false, codex: false, hermes: true, deepseek: false }, default: "claude-code" } }));
    await settle();

    expect(card()).not.toBeNull();
    expect(document.querySelector("[data-setup=not-ready]")).toBeNull();
  });

  it("is not shown once the owner's default is Hermes (a stored choice is kept)", async () => {
    renderShell("en-US");
    project(port, withConversation({ ...state([{ agent: "claude-code", availability: "needs-sign-in" }, { agent: "hermes", availability: "ready" }]), choices: { enabled: { "claude-code": true, usher: false, codex: false, hermes: true, deepseek: false }, default: "hermes" } }));
    await settle();

    expect(card()).toBeNull();
    expect(screen.getByRole("button", { name: /^Agent: Hermes/ })).toBeTruthy();
  });

  it("is not shown while the worker has not reported any agent", async () => {
    await open([]);

    expect(card()).toBeNull();
  });

  it("is not shown while a first-open candidate is still being checked: checking is not reported yet (Usher the default)", async () => {
    renderShell("en-US");
    project(
      port,
      withConversation({
        ...state([{ agent: "claude-code", availability: "missing" }, { agent: "usher", availability: "checking" }, { agent: "hermes", availability: "missing" }]),
        choices: { enabled: { "claude-code": true, usher: true, codex: false, hermes: true, deepseek: false }, default: "usher" },
      }),
    );
    await settle();

    expect(card()).toBeNull();
  });

  it("#94 S6 a stored default with the setup needed shows the card even while Hermes, which is not a first-open candidate, is still being checked", async () => {
    renderShell("en-US");
    project(
      port,
      withConversation({
        ...state([{ agent: "claude-code", availability: "needs-sign-in" }, { agent: "hermes", availability: "checking" }]),
        choices: { enabled: { "claude-code": true, usher: false, codex: false, hermes: true, deepseek: false }, default: "claude-code" },
      }),
    );
    await settle();

    expect(card()).not.toBeNull();
    expect(document.querySelector("[data-setup=not-ready]")).toBeNull();
  });

  it("#94 S6 with no default the card shows once Claude Code and Usher have reported, whatever Hermes is doing", async () => {
    renderShell("en-US");
    project(
      port,
      withConversation({
        ...state([{ agent: "claude-code", availability: "missing" }, { agent: "usher", availability: "needs-install" }, { agent: "hermes", availability: "checking" }]),
        choices: { enabled: { "claude-code": true, usher: true, codex: false, hermes: true, deepseek: false }, default: null },
      }),
    );
    await settle();

    expect(card()).not.toBeNull();
  });

  it("#94 S6 an agent switched off and still being checked does not hold the card back", async () => {
    renderShell("en-US");
    // Usher is off in this fixture (state()): its check has not answered, and nobody is waiting for it.
    project(port, withConversation(state([{ agent: "claude-code", availability: "missing" }, { agent: "usher", availability: "checking" }, { agent: "hermes", availability: "missing" }])));
    await settle();

    expect(card()).not.toBeNull();
  });

  it("#94 S6 it still waits while Claude Code is being checked, and for a stored default that is switched on", async () => {
    renderShell("en-US");
    project(port, withConversation(state([{ agent: "claude-code", availability: "checking" }, { agent: "hermes", availability: "missing" }])));
    await settle();
    expect(card()).toBeNull();

    // The owner's default is Hermes (on) and its check has not answered: the card waits for the chosen agent.
    project(
      port,
      withConversation({
        ...state([{ agent: "claude-code", availability: "missing" }, { agent: "hermes", availability: "checking" }]),
        choices: { enabled: { "claude-code": true, usher: false, codex: false, hermes: true, deepseek: false }, default: "hermes" },
      }),
    );
    await settle();
    expect(card()).toBeNull();
  });

  it("first run (no default): Claude Code missing and Usher checking shows the not-ready line, then the chip moves to Usher once it is ready", async () => {
    const usherOn = { "claude-code": true, usher: true, codex: false, hermes: true, deepseek: false };
    const firstRun = (usher: ConversationAgentAvailability["availability"]) =>
      withConversation({
        ...state([{ agent: "claude-code", availability: "missing" }, { agent: "usher", availability: usher }, { agent: "hermes", availability: "missing" }]),
        choices: { enabled: usherOn, default: null },
      });
    renderShell("en-US");
    project(port, firstRun("checking"));
    await settle();

    expect(card()).toBeNull();
    expect(document.querySelector("[data-setup=not-ready]")).not.toBeNull();

    project(port, firstRun("ready"));
    await settle();

    expect(card()).toBeNull();
    expect(document.querySelector("[data-setup=not-ready]")).toBeNull();
    expect(screen.getByRole("button", { name: /^Agent: Usher/ })).toBeTruthy();
  });

  it("a retired agent that happens to be ready does not stand in for a panel agent", async () => {
    await open([{ agent: "claude-code", availability: "missing" }, { agent: "hermes", availability: "missing" }, { agent: "codex", availability: "ready" }]);

    expect(card()).not.toBeNull();
  });

  describe("#94 item 3 - while the setup card shows, the composer names no agent that cannot run", () => {
    const waiting: ConversationAgentAvailability[] = [{ agent: "claude-code", availability: "needs-sign-in" }, { agent: "hermes", availability: "ready" }];

    it.each([
      ["en-US", "Choose an agent", "No agent can start yet"],
      ["zh-TW", "選擇代理程式", "還沒有可用的代理程式"],
    ] as const)("%s: the chip reads %s, and the box is disabled reading %s", async (locale, chipText, boxText) => {
      await open(waiting, locale);

      expect(card()).not.toBeNull();
      expect(agentChip().textContent).toBe(chipText);
      expect(agentChip().getAttribute("aria-label")).not.toMatch(/Claude Code|Hermes/);
      expect(box().disabled).toBe(true);
      expect(box().placeholder).toBe(boxText);
      expect(box().getAttribute("aria-label")).not.toMatch(/Claude Code|Hermes/);
    });

    it.each([
      ["en-US", "Choose an agent"],
      ["zh-TW", "選擇代理程式"],
    ] as const)("%s: the header subtitle reads %s, not an agent that cannot run, and names the agent again once one is picked", async (locale, chipText) => {
      await open(waiting, locale);

      const subtitle = () => document.querySelector(".agent-conversation-subtitle")?.textContent ?? "";
      expect(card()).not.toBeNull();
      expect(subtitle()).toMatch(new RegExp(`^${chipText} · `));
      expect(subtitle()).not.toMatch(/Claude Code|Hermes/);

      fireEvent.click(agentChip());
      fireEvent.click(within(screen.getByRole("menu")).getByRole("menuitemradio", { name: /Hermes/ }));
      await settle();
      expect(subtitle()).toMatch(/^Hermes · /);
    });

    it("the chip still opens the agent menu, where a ready Hermes can be picked; picking it makes the box usable and names Hermes", async () => {
      await open(waiting);

      fireEvent.click(agentChip());
      expect(within(screen.getByRole("menu")).getByRole("menuitemradio", { name: /Hermes/ }).hasAttribute("disabled")).toBe(false);
      fireEvent.click(within(screen.getByRole("menu")).getByRole("menuitemradio", { name: /Hermes/ }));
      await settle();

      expect(card()).toBeNull();
      expect(agentChip().textContent).toBe("Hermes");
      expect(box().disabled).toBe(false);
      expect(box().placeholder).toBe("Message to Hermes");
    });

    it("with an agent ready the chip and the box are as they were", async () => {
      await open([{ agent: "claude-code", availability: "ready" }, { agent: "hermes", availability: "missing" }]);

      expect(agentChip().textContent).toBe("Claude Code");
      expect(box().disabled).toBe(false);
      expect(box().placeholder).toBe("Message to Claude Code");
    });

    it("a stored default that is not ready (another agent ready) keeps its own not-ready line and its name", async () => {
      renderShell("en-US");
      project(port, withConversation({ ...state(waiting), choices: { enabled: { "claude-code": true, usher: false, codex: false, hermes: true, deepseek: false }, default: "claude-code" } }));
      await settle();

      expect(card()).toBeNull();
      expect(agentChip().textContent).toBe("Claude Code");
      expect(box().placeholder).toBe("Message to Claude Code");
    });
  });
});
