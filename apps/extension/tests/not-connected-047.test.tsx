import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentBridgeDiagnostics } from "@hallpass/contracts";
import { NotConnected, type NotConnectedVariant } from "../src/side-panel/agent/NotConnected.js";
import { mcpSetupTexts } from "../src/ui-shared/mcp-setup.js";
import { MCP_SERVER, NOT_PAIRED, installAgentPort, project, renderShell, ui, uninstallAgentPort } from "./helpers/agent-shell-harness.js";

/**
 * 047 FR-688, FR-693, R-619 - the panel's "no agent connected" page is one centred empty state: the
 * mark, a title, one next-step line, the MCP setup copy actions when the server's location is known,
 * and the folded technical details. Exactly one primary button, whichever variant.
 */

const COPY_CLAUDE = ui("agent.mcpSetup.copyClaude");
const COPY_DEFINITION = ui("agent.mcpSetup.copyDefinition");
const CHECK_AGAIN = ui("agent.retry");

function show(variant: NotConnectedVariant, diagnostics: AgentBridgeDiagnostics, onRetry: () => void = () => {}): void {
  render(<NotConnected variant={variant} diagnostics={diagnostics} locale="en-US" onRetry={onRetry} />);
}

function stubClipboard(writeText: (text: string) => Promise<void>): void {
  Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
}

const primaries = (): string[] =>
  [...document.querySelectorAll("button.agent-primary")].map((button) => button.textContent ?? "");

describe("047 the not-connected page", () => {
  const texts = mcpSetupTexts(MCP_SERVER);
  let writeText: ReturnType<typeof vi.fn<(text: string) => Promise<void>>>;

  beforeEach(() => {
    writeText = vi.fn<(text: string) => Promise<void>>().mockResolvedValue(undefined);
    stubClipboard(writeText);
  });

  afterEach(() => {
    cleanup();
    delete (navigator as { clipboard?: unknown }).clipboard;
  });

  describe("the server's location is known", () => {
    it("is a centred empty state: mark, title, the copy next-step line, then the actions", () => {
      show("not-paired", { mcpServerPath: MCP_SERVER });

      const page = document.querySelector("section.agent-empty");
      expect(page).toBeTruthy();
      expect(page?.querySelector("[data-mark]")).toBeTruthy();
      expect(screen.getByRole("heading", { name: ui("agent.notPaired.title") })).toBeTruthy();
      expect(screen.getByText(ui("agent.notPaired.bodyCopy"))).toBeTruthy();
      expect(screen.queryByText(ui("agent.notPaired.bodyInstall"))).toBeNull();
    });

    it("makes Copy MCP setup the one primary button, Check again a secondary, the other clients quiet", () => {
      show("not-paired", { mcpServerPath: MCP_SERVER });

      expect(primaries()).toEqual([COPY_CLAUDE]);
      const check = screen.getByRole("button", { name: CHECK_AGAIN });
      expect(check.className).not.toContain("agent-primary");
      expect(check.className).not.toContain("agent-quiet");
      expect(screen.getByRole("button", { name: COPY_DEFINITION }).className).toContain("agent-quiet");
    });

    it("writes exactly the Claude Code command, and says Copied in place", async () => {
      show("not-paired", { mcpServerPath: MCP_SERVER });

      fireEvent.click(screen.getByRole("button", { name: COPY_CLAUDE }));

      await waitFor(() => expect(screen.getByRole("status").textContent).toBe(ui("agent.mcpSetup.copied")));
      expect(writeText).toHaveBeenCalledTimes(1);
      expect(writeText).toHaveBeenCalledWith(texts.claudeCode);
    });

    it("writes exactly the server definition from Setup for other clients", async () => {
      show("not-paired", { mcpServerPath: MCP_SERVER });

      fireEvent.click(screen.getByRole("button", { name: COPY_DEFINITION }));

      await waitFor(() => expect(screen.getByRole("status").textContent).toBe(ui("agent.mcpSetup.copied")));
      expect(writeText).toHaveBeenCalledTimes(1);
      expect(writeText).toHaveBeenCalledWith(texts.definition);
    });

    it("marks the two copy buttons with their data handles", () => {
      show("not-paired", { mcpServerPath: MCP_SERVER });

      expect(screen.getByRole("button", { name: COPY_CLAUDE }).getAttribute("data-mcp-setup")).toBe("claude");
      expect(screen.getByRole("button", { name: COPY_DEFINITION }).getAttribute("data-mcp-setup")).toBe("definition");
    });

    it("lists the server's location under the technical details, folded", () => {
      show("not-paired", { mcpServerPath: MCP_SERVER });

      const details = screen.getByText(ui("agent.details.title")).closest("details");
      expect(details?.open).toBe(false);
      expect(details?.textContent).toContain(ui("agent.details.mcpServerPath").replace("{path}", MCP_SERVER));
      expect(details?.textContent).not.toContain(ui("agent.details.none"));
    });

    it("keeps a dollar sign in the path inert in the details line", () => {
      const odd = "D:\\hallpass\\$&host\\mcp-server.js";
      show("not-paired", { mcpServerPath: odd });

      expect(screen.getByText(ui("agent.details.title")).closest("details")?.textContent).toContain(
        ui("agent.details.mcpServerPath").replace("{path}", () => odd),
      );
    });

    it("asks to re-check the bridge from Check again", () => {
      const onRetry = vi.fn();
      show("not-paired", { mcpServerPath: MCP_SERVER }, onRetry);

      fireEvent.click(screen.getByRole("button", { name: CHECK_AGAIN }));

      expect(onRetry).toHaveBeenCalledTimes(1);
      expect(writeText).not.toHaveBeenCalled();
    });
  });

  describe("the clipboard refuses", () => {
    it("says so and opens the details with both texts and their labels", async () => {
      writeText.mockRejectedValue(new Error("NotAllowedError"));
      show("not-paired", { mcpServerPath: MCP_SERVER });

      fireEvent.click(screen.getByRole("button", { name: COPY_CLAUDE }));

      await waitFor(() => expect(screen.getByRole("status").textContent).toBe(ui("agent.mcpSetup.copyFailed")));
      expect(screen.queryByText(ui("agent.mcpSetup.copied"))).toBeNull();
      const details = screen.getByText(ui("agent.details.title")).closest("details");
      expect(details?.open).toBe(true);
      const inside = within(details as HTMLElement);
      expect(inside.getByText(ui("agent.mcpSetup.claudeLabel"))).toBeTruthy();
      expect(inside.getByText(texts.claudeCode)).toBeTruthy();
      expect(inside.getByText(ui("agent.mcpSetup.definitionLabel"))).toBeTruthy();
      expect(inside.getByText(texts.definition)).toBeTruthy();
    });

    it("treats a missing clipboard the same way", async () => {
      delete (navigator as { clipboard?: unknown }).clipboard;
      show("not-paired", { mcpServerPath: MCP_SERVER });

      fireEvent.click(screen.getByRole("button", { name: COPY_DEFINITION }));

      await waitFor(() => expect(screen.getByRole("status").textContent).toBe(ui("agent.mcpSetup.copyFailed")));
      expect(screen.getByText(ui("agent.details.title")).closest("details")?.open).toBe(true);
    });
  });

  describe("the server's location was never reported", () => {
    it("says to run the installer, with Check again as the only, primary, button", () => {
      show("not-paired", { relayPid: 4242 });

      expect(screen.getByText(ui("agent.notPaired.bodyInstall"))).toBeTruthy();
      expect(screen.queryByText(ui("agent.notPaired.bodyCopy"))).toBeNull();
      expect(primaries()).toEqual([CHECK_AGAIN]);
      expect(screen.queryByRole("button", { name: COPY_CLAUDE })).toBeNull();
      expect(screen.queryByRole("button", { name: COPY_DEFINITION })).toBeNull();
      expect(document.querySelector("[data-mcp-setup]")).toBeNull();
    });

    it("still says nothing is recorded when there are no facts at all", () => {
      show("not-paired", {});

      expect(screen.getByText(ui("agent.details.none"))).toBeTruthy();
    });
  });

  describe.each([
    ["helper-down", "agent.helperDown.title", "agent.helperDown.body"],
    ["bridge-lost", "agent.bridgeLost.title", "agent.bridgeLost.body"],
  ] as const)("the %s variant", (variant, titleKey, bodyKey) => {
    it("keeps its own title and body, in the same empty state", () => {
      show(variant, { mcpServerPath: MCP_SERVER });

      expect(document.querySelector("section.agent-empty")?.querySelector("[data-mark]")).toBeTruthy();
      expect(screen.getByRole("heading", { name: ui(titleKey) })).toBeTruthy();
      expect(screen.getByText(ui(bodyKey))).toBeTruthy();
      expect(screen.queryByText(ui("agent.notPaired.bodyCopy"))).toBeNull();
      expect(screen.queryByText(ui("agent.notPaired.bodyInstall"))).toBeNull();
    });

    it("offers the copy actions when the location is known, with Check again still the one primary", async () => {
      show(variant, { mcpServerPath: MCP_SERVER });

      expect(primaries()).toEqual([CHECK_AGAIN]);
      fireEvent.click(screen.getByRole("button", { name: COPY_CLAUDE }));
      await waitFor(() => expect(writeText).toHaveBeenCalledWith(texts.claudeCode));
      fireEvent.click(screen.getByRole("button", { name: COPY_DEFINITION }));
      await waitFor(() => expect(writeText).toHaveBeenCalledWith(texts.definition));
    });

    it("has Check again as the primary and no copy actions when it is unknown", () => {
      show(variant, { relayPid: 4242 });

      expect(primaries()).toEqual([CHECK_AGAIN]);
      expect(document.querySelector("[data-mcp-setup]")).toBeNull();
    });
  });

  describe("on the shell", () => {
    afterEach(() => {
      uninstallAgentPort();
    });

    it("takes the location from the projection's diagnostics", async () => {
      const port = installAgentPort();
      renderShell();
      project(port, { ...NOT_PAIRED, diagnostics: { relayPid: 4242, mcpServerPath: MCP_SERVER } });

      fireEvent.click(screen.getByRole("button", { name: COPY_CLAUDE }));

      await waitFor(() => expect(writeText).toHaveBeenCalledWith(texts.claudeCode));
    });
  });

  describe("the stylesheet", () => {
    const css = readFileSync(
      resolve(dirname(fileURLToPath(import.meta.url)), "../src/side-panel/agent/agent.css"),
      "utf8",
    ).replace(/\/\*[\s\S]*?\*\//g, "");
    const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
      .map((match) => ({ selector: match[1]?.trim() ?? "", body: match[2] ?? "" }))
      .filter((rule) => rule.selector.split(",").some((selector) => selector.includes("agent-empty")));

    it("centres the page and never forbids the body line to wrap", () => {
      const page = rules.find((rule) => rule.selector === ".agent-empty");
      expect(page?.body).toContain("text-align: center");
      expect(page?.body).toContain("align-items: center");
      expect(rules.length).toBeGreaterThan(0);
      for (const rule of rules) expect(rule.body).not.toContain("nowrap");
    });
  });
});
