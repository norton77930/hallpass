import { describe, expect, it } from "vitest";
import { agentChoicesSchema, type ConversationAgentAvailability } from "@hallpass/contracts";
import { AGENT_CHOICES_STORAGE_KEY, createAgentChoicesStore } from "../src/service-worker/agent-choices.js";
import { enabledAgents, startingAgent } from "../src/side-panel/agent/conversation/agent-choice.js";

/**
 * 042 US3, R-560, FR-599 (T1160, T1161) - the first run picks an agent that works: Claude Code when it
 * is ready, else Usher when it is ready, else none (the panel then shows the setup card); an entry marked
 * `firstOpen` is a candidate (Claude Code, then Usher in entry order), Hermes is not, and the owner picks it from the picker. Retired entries (Codex, DeepSeek) are never
 * switched on and never the default; a choice made later is kept.
 */

function entry(agent: ConversationAgentAvailability["agent"], availability: ConversationAgentAvailability["availability"]) {
  return { agent, availability } as ConversationAgentAvailability;
}

function memoryStorage(seed: Record<string, unknown> = {}) {
  const store: Record<string, unknown> = { ...seed };
  return {
    store,
    area: {
      async get(keys: string[]) {
        const out: Record<string, unknown> = {};
        for (const key of keys) if (key in store) out[key] = store[key];
        return out;
      },
      async set(values: Record<string, unknown>) {
        Object.assign(store, values);
      },
      async remove(keys: string[]) {
        for (const key of keys) delete store[key];
      },
    },
  };
}

describe("T1160 first-run seeding", () => {
  it("turns on the offered agents only, and picks Claude Code when it is ready", async () => {
    const storage = memoryStorage();
    const read = await createAgentChoicesStore({ storage: () => storage.area }).read([
      entry("claude-code", "ready"),
      entry("hermes", "ready"),
    ]);

    expect(read.default).toBe("claude-code");
    expect(read.enabled).toEqual({ "claude-code": true, usher: true, codex: false, hermes: true, deepseek: false });
    expect(agentChoicesSchema.safeParse(read).success).toBe(true);
    expect(storage.store[AGENT_CHOICES_STORAGE_KEY]).toEqual(read);
  });

  it("does not pick another ready agent when Claude Code is not ready: only a first-open candidate is seeded (FR-599)", async () => {
    const storage = memoryStorage();
    const read = await createAgentChoicesStore({ storage: () => storage.area }).read([
      entry("claude-code", "needs-install"),
      entry("codex", "ready"),
      entry("hermes", "ready"),
      entry("deepseek", "ready"),
    ]);

    // Hermes is ready and offered, but it is not a first-open candidate: the owner picks it from the picker.
    expect(read.default).toBeNull();
    expect(read.enabled.hermes).toBe(true);
    expect(storage.store[AGENT_CHOICES_STORAGE_KEY]).toEqual(read);
  });

  it("with Usher present: Claude Code ready wins; Claude Code not ready and Usher ready picks Usher (T1181)", async () => {
    const both = await createAgentChoicesStore({ storage: () => memoryStorage().area }).read([
      entry("claude-code", "ready"),
      entry("usher", "ready"),
      entry("hermes", "ready"),
    ]);
    expect(both.default).toBe("claude-code");

    const second = memoryStorage();
    const usherOnly = await createAgentChoicesStore({ storage: () => second.area }).read([
      entry("claude-code", "needs-install"),
      entry("usher", "ready"),
      entry("hermes", "ready"),
    ]);
    expect(usherOnly.default).toBe("usher");
    expect(usherOnly.enabled.usher).toBe(true);
    expect(second.store[AGENT_CHOICES_STORAGE_KEY]).toEqual(usherOnly);
  });

  it("with Usher present and neither candidate ready (Hermes ready) there is no default: the setup card (T1181, FR-599)", async () => {
    const storage = memoryStorage();
    const read = await createAgentChoicesStore({ storage: () => storage.area }).read([
      entry("claude-code", "needs-sign-in"),
      entry("usher", "needs-sign-in"),
      entry("hermes", "ready"),
    ]);

    expect(read.default).toBeNull();
    expect(read.enabled.hermes).toBe(true);
    expect(storage.store[AGENT_CHOICES_STORAGE_KEY]).toEqual(read);
  });

  it("decides nothing while a first-open candidate is still being checked, and seeds once its answer comes (042 `checking`)", async () => {
    const storage = memoryStorage();
    const choices = createAgentChoicesStore({ storage: () => storage.area });
    // Claude Code's --version ran out of time: Usher being ready does not make Usher the default for good.
    const early = await choices.read([entry("claude-code", "checking"), entry("usher", "ready"), entry("hermes", "ready")]);
    expect(early.default).toBeNull();
    expect(storage.store[AGENT_CHOICES_STORAGE_KEY]).toBeUndefined();

    const answered = await choices.read([entry("claude-code", "ready"), entry("usher", "ready"), entry("hermes", "ready")]);
    expect(answered.default).toBe("claude-code");
    expect(storage.store[AGENT_CHOICES_STORAGE_KEY]).toEqual(answered);
  });

  it("decides as soon as the first candidate that is ready or checking is ready: a later candidate still being checked is not waited on", async () => {
    const storage = memoryStorage();
    const read = await createAgentChoicesStore({ storage: () => storage.area }).read([
      entry("claude-code", "ready"),
      entry("usher", "checking"),
      entry("hermes", "ready"),
    ]);

    expect(read.default).toBe("claude-code");
    expect(storage.store[AGENT_CHOICES_STORAGE_KEY]).toEqual(read);
  });

  it("an earlier candidate that cannot start is passed over, but a checking one after it is waited on", async () => {
    const storage = memoryStorage();
    const choices = createAgentChoicesStore({ storage: () => storage.area });
    const early = await choices.read([entry("claude-code", "missing"), entry("usher", "checking"), entry("hermes", "ready")]);
    expect(early.default).toBeNull();
    expect(storage.store[AGENT_CHOICES_STORAGE_KEY]).toBeUndefined();

    const answered = await choices.read([entry("claude-code", "missing"), entry("usher", "ready"), entry("hermes", "ready")]);
    expect(answered.default).toBe("usher");
  });

  it("an agent that needs to sign in is not ready: with no ready agent the default is none", async () => {
    const storage = memoryStorage();
    const read = await createAgentChoicesStore({ storage: () => storage.area }).read([
      entry("claude-code", "needs-sign-in"),
      entry("hermes", "missing"),
      entry("codex", "ready"),
    ]);

    expect(read.default).toBeNull();
    // It was decided and written: the setup card is what the panel shows, not a retry loop.
    expect(storage.store[AGENT_CHOICES_STORAGE_KEY]).toEqual(read);
  });

  it("keeps a later choice: the stored record is not decided again when Claude Code becomes ready", async () => {
    const storage = memoryStorage();
    const choices = createAgentChoicesStore({ storage: () => storage.area });
    expect((await choices.read([entry("claude-code", "missing"), entry("hermes", "ready")])).default).toBeNull();
    const outcome = await choices.set({ default: "hermes" }, [entry("claude-code", "ready"), entry("hermes", "ready")]);

    expect(outcome.ok).toBe(true);
    const fresh = createAgentChoicesStore({ storage: () => storage.area });
    expect((await fresh.read([entry("claude-code", "ready"), entry("hermes", "ready")])).default).toBe("hermes");
  });

  it("a stored record that switched a retired agent on reads it as off, and cannot make it the default", async () => {
    const storage = memoryStorage({
      [AGENT_CHOICES_STORAGE_KEY]: { enabled: { "claude-code": true, usher: true, codex: true, hermes: true, deepseek: true }, default: "codex" },
    });
    const choices = createAgentChoicesStore({ storage: () => storage.area });
    const read = await choices.read([entry("claude-code", "ready"), entry("codex", "ready")]);

    expect(read.enabled.codex).toBe(false);
    expect(read.enabled.deepseek).toBe(false);
    expect(read.default).toBeNull();
    const refused = await choices.set({ enabled: { codex: true } }, [entry("claude-code", "ready"), entry("codex", "ready")]);
    expect(refused.ok && refused.choices.enabled.codex).toBe(false);
  });
});

describe("T1161 startingAgent and the picker's list read the entries", () => {
  const ALL_ON = { "claude-code": true, usher: true, codex: true, hermes: true, deepseek: true };

  it("lists offered agents only, even when the record has a retired one on", () => {
    expect(enabledAgents({ enabled: ALL_ON, default: null })).toEqual(["claude-code", "usher", "hermes"]);
    expect(enabledAgents(undefined)).toEqual(["claude-code", "usher", "hermes"]);
  });

  it("with no default starts on the first-open candidate, ready or not (FR-599), never on a retired agent", () => {
    const choices = { enabled: ALL_ON, default: null };
    expect(startingAgent(choices, [entry("codex", "ready"), entry("hermes", "ready")])).toBe("claude-code");
    expect(startingAgent(choices, [])).toBe("claude-code");
  });

  it("with no default a first-open candidate still being checked is chosen over a later ready one: checking is not an answer", () => {
    const choices = { enabled: ALL_ON, default: null };
    expect(startingAgent(choices, [entry("claude-code", "checking"), entry("usher", "ready")])).toBe("claude-code");
    // A candidate that has answered "no" is passed over for the next one, as before.
    expect(startingAgent(choices, [entry("claude-code", "missing"), entry("usher", "ready")])).toBe("usher");
    expect(startingAgent(choices, [entry("claude-code", "missing"), entry("usher", "checking")])).toBe("usher");
    expect(startingAgent(choices, [entry("claude-code", "ready"), entry("usher", "ready")])).toBe("claude-code");
  });

  it("with no default and Claude Code switched off starts on Usher, the next first-open candidate (T1181)", () => {
    const choices = { enabled: { ...ALL_ON, "claude-code": false }, default: null };
    expect(startingAgent(choices, [entry("hermes", "ready")])).toBe("usher");
  });

  it("with no default and both candidates switched off starts on the first enabled agent that is ready", () => {
    const choices = { enabled: { ...ALL_ON, "claude-code": false, usher: false }, default: null };
    expect(startingAgent(choices, [entry("hermes", "ready")])).toBe("hermes");
  });
});

describe("T1177 F1 a conversation started in the panel with no default stored keeps its agent as the default (FR-599)", () => {
  const agents = [entry("claude-code", "needs-sign-in"), entry("hermes", "ready")];

  it("stores the started agent as the default when none is stored", async () => {
    const storage = memoryStorage();
    const store = createAgentChoicesStore({ storage: () => storage.area });
    expect((await store.read(agents)).default).toBeNull();

    const outcome = await store.rememberStart("hermes", agents);

    expect(outcome).toMatchObject({ ok: true, choices: { default: "hermes" } });
    expect((storage.store[AGENT_CHOICES_STORAGE_KEY] as { default: string }).default).toBe("hermes");
    expect((await store.read(agents)).default).toBe("hermes");
  });

  it("leaves a stored default alone: a chip pick then stays per-conversation (024)", async () => {
    const storage = memoryStorage();
    const store = createAgentChoicesStore({ storage: () => storage.area });
    await store.read([entry("claude-code", "ready"), entry("hermes", "ready")]);

    expect(await store.rememberStart("hermes", [entry("claude-code", "ready"), entry("hermes", "ready")])).toBeUndefined();
    expect((await store.read(agents)).default).toBe("claude-code");
  });

  it("stores nothing for an agent that is not ready or not offered", async () => {
    const storage = memoryStorage();
    const store = createAgentChoicesStore({ storage: () => storage.area });
    await store.read(agents);

    expect(await store.rememberStart("claude-code", agents)).toMatchObject({ ok: false, code: "agent-not-ready" });
    expect((await store.read(agents)).default).toBeNull();
  });
});
