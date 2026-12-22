import { afterEach, describe, expect, it, vi } from "vitest";
import { honchoConfigSchema } from "../config.js";
import { isSkippedSession, sessionKeyAgentId } from "../helpers.js";
import { flushMessages, registerCaptureHook } from "../hooks/capture.js";
import { registerContextHook } from "../hooks/context.js";
import { registerSubagentHooks, subagentParentMap } from "../hooks/subagent.js";
import { SessionSenders } from "../identity.js";
import type { PluginState } from "../state.js";

// Invented agents: `vault` is kept out of Honcho, `main` and `helper` are not.
const VAULT_KEY = "agent:vault:board:files:44444444-4444-4444-8444-444444444444";
const MAIN_KEY = "agent:main:board:dev:55555555-5555-4555-8555-555555555555";
const TURN = [
  { role: "user", content: "a question", timestamp: 1 },
  { role: "assistant", content: "an answer", timestamp: 2 },
];

const loggerStub = () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() });

function createState(skipAgents: string[] = ["vault"]) {
  const session = {
    metadata: {} as Record<string, unknown>,
    getMetadata: vi.fn(async () => session.metadata),
    setMetadata: vi.fn(async (next: Record<string, unknown>) => {
      session.metadata = next;
    }),
    addPeers: vi.fn(async () => undefined),
    addMessages: vi.fn(async () => undefined),
    context: vi.fn(async () => ({ peerCard: ["a fact"], peerRepresentation: null, summary: null })),
  };
  const peer = (id: string) => ({
    id,
    message: vi.fn((text: string) => ({ peerId: id, text })),
    context: vi.fn(async () => ({ peerCard: ["a fact"], representation: null })),
  });
  const state = {
    cfg: {
      noisePatterns: [],
      ownerObserveOthers: false,
      crossSessionSearch: true,
      skipReasoningSessionClasses: [],
      skipAgents,
      workspaceId: "openclaw",
      baseUrl: "https://api.honcho.dev",
    },
    honcho: { session: vi.fn(async () => session) },
    turnStartIndex: new Map<string, number>(),
    sessionSenders: new SessionSenders(),
    ensureInitialized: vi.fn(async () => undefined),
    getAgentPeer: vi.fn(async (id: string) => peer(`agent-${id}`)),
    getParticipantPeer: vi.fn(async () => peer("owner")),
    resolveCurrentParticipantPeer: vi.fn(async () => peer("owner")),
    resolveDefaultAgentId: vi.fn(() => "main"),
  } as unknown as PluginState;
  /** Every call that would reach Honcho. */
  const honchoCalls = () =>
    [state.ensureInitialized, state.honcho.session, state.getAgentPeer, state.getParticipantPeer, session.addPeers,
      session.addMessages, session.setMetadata, session.getMetadata, session.context]
      .map((fn) => (fn as ReturnType<typeof vi.fn>).mock.calls.length)
      .reduce((a, b) => a + b, 0);
  return { state, session, honchoCalls };
}

function hookApi() {
  const handlers = new Map<string, (event: unknown, ctx: unknown) => unknown>();
  const api = {
    logger: loggerStub(),
    on: (name: string, handler: (event: unknown, ctx: unknown) => unknown) => handlers.set(name, handler),
  };
  return { api: api as never, fire: (name: string, event: unknown, ctx: unknown) => handlers.get(name)!(event, ctx) };
}

afterEach(() => {
  subagentParentMap.clear();
});

describe("skipAgents config", () => {
  it("is empty by default, so every agent is saved as before", () => {
    expect(honchoConfigSchema.parse({}).skipAgents).toEqual([]);
    expect(honchoConfigSchema.parse({ skipAgents: "vault" }).skipAgents).toEqual([]);
  });

  it("keeps ids, trimmed and lowercased, once each", () => {
    expect(honchoConfigSchema.parse({ skipAgents: [" Vault ", "vault", "", 7, null, "Ledger"] }).skipAgents).toEqual([
      "vault",
      "ledger",
    ]);
  });
});

describe("isSkippedSession", () => {
  it("reads the agent a session key names", () => {
    expect(sessionKeyAgentId(VAULT_KEY)).toBe("vault");
    expect(sessionKeyAgentId("agent:Vault:cron:job-1")).toBe("vault");
    expect(sessionKeyAgentId("default")).toBeNull();
    expect(sessionKeyAgentId(undefined)).toBeNull();
  });

  it("skips when the run's agent, the key's agent or the starting agent is listed", () => {
    const list = ["vault"];
    expect(isSkippedSession(list, { sessionKey: VAULT_KEY, agentId: "vault" })).toBe(true);
    expect(isSkippedSession(list, { sessionKey: MAIN_KEY, agentId: "VAULT" })).toBe(true);
    expect(isSkippedSession(list, { sessionKey: VAULT_KEY, agentId: "main" })).toBe(true);
    expect(isSkippedSession(list, { sessionKey: VAULT_KEY })).toBe(true);
    expect(isSkippedSession(list, { sessionKey: "agent:helper:subagent:child", agentId: "helper" }, "vault")).toBe(true);
  });

  it("leaves every other session alone", () => {
    expect(isSkippedSession(["vault"], { sessionKey: MAIN_KEY, agentId: "main" })).toBe(false);
    expect(isSkippedSession(["vault"], { sessionKey: "agent:vaulted:board:x", agentId: "vaulted" })).toBe(false);
    expect(isSkippedSession(["vault"], { sessionKey: "agent:main:board:vault:1", agentId: "main" })).toBe(false);
    expect(isSkippedSession(["vault"], undefined)).toBe(false);
    expect(isSkippedSession([], { sessionKey: VAULT_KEY, agentId: "vault" })).toBe(false);
    expect(isSkippedSession(undefined, { sessionKey: VAULT_KEY, agentId: "vault" })).toBe(false);
  });
});

describe("flushMessages with skipAgents", () => {
  const cases: Array<[string, { sessionKey: string; agentId?: string }, string?]> = [
    ["the run's agent is listed", { sessionKey: VAULT_KEY, agentId: "vault" }],
    ["the hook gave no agent id and the key names the listed agent", { sessionKey: VAULT_KEY }],
    ["the hook named another agent and the key names the listed agent", { sessionKey: VAULT_KEY, agentId: "main" }],
    ["the listed agent runs as a scheduled job", { sessionKey: "agent:vault:cron:job-1", agentId: "vault" }],
    ["the listed agent runs as another agent's sub-agent", { sessionKey: "agent:vault:subagent:child-1", agentId: "vault" }, "main"],
    ["a sub-agent run was started by the listed agent", { sessionKey: "agent:helper:subagent:child-2", agentId: "helper" }, "vault"],
  ];

  for (const [name, ctx, parent] of cases) {
    it(`saves nothing and makes no Honcho call when ${name}`, async () => {
      const { state, honchoCalls } = createState();
      if (parent) subagentParentMap.set(ctx.sessionKey, parent);

      const saved = await flushMessages({ logger: loggerStub() } as never, state, TURN, ctx);

      expect(saved).toBe(0);
      expect(honchoCalls()).toBe(0);
    });
  }

  it("still saves the sessions of every other agent", async () => {
    const { state, session } = createState();

    const saved = await flushMessages({ logger: loggerStub() } as never, state, TURN, { sessionKey: MAIN_KEY, agentId: "main" });

    expect(saved).toBe(2);
    expect(session.addMessages).toHaveBeenCalledTimes(1);
  });

  it("still saves a report that a listed agent returned into another agent's session", async () => {
    const { state, session } = createState();
    const report = {
      role: "user",
      content: "the checked answer",
      timestamp: 3,
      provenance: { kind: "inter_session", sourceSessionKey: "agent:vault:subagent:child-1", sourceTool: "subagent_announce" },
    };

    const saved = await flushMessages({ logger: loggerStub() } as never, state, [report], { sessionKey: MAIN_KEY, agentId: "main" });

    expect(saved).toBe(1);
    expect(session.addMessages).toHaveBeenCalledTimes(1);
  });

  it("saves the same session again once the agent is no longer listed", async () => {
    const { state, session } = createState([]);

    const saved = await flushMessages({ logger: loggerStub() } as never, state, TURN, { sessionKey: VAULT_KEY, agentId: "vault" });

    expect(saved).toBe(2);
    expect(session.addMessages).toHaveBeenCalledTimes(1);
  });
});

describe("hooks with skipAgents", () => {
  const ctx = { sessionKey: VAULT_KEY, agentId: "vault" };

  it("sends nothing at the end of a turn, before a compaction or before a reset", async () => {
    const { state, honchoCalls } = createState();
    const { api, fire } = hookApi();
    registerCaptureHook(api, state);

    await fire("agent_end", { success: true, messages: TURN }, ctx);
    await fire("before_compaction", { messages: TURN }, ctx);
    await fire("before_reset", { messages: TURN }, ctx);

    expect(honchoCalls()).toBe(0);
  });

  it("fetches no memory context and creates no Honcho session for a listed agent", async () => {
    const { state, honchoCalls } = createState();
    const { api, fire } = hookApi();
    registerContextHook(api, state);

    const result = await fire("before_prompt_build", { prompt: "a question", messages: [] }, ctx);

    expect(result).toBeUndefined();
    expect(honchoCalls()).toBe(0);
    expect(state.turnStartIndex.size).toBe(0);
  });

  it("gives no context to a sub-agent run that a listed agent started", async () => {
    const { state, honchoCalls } = createState();
    const { api, fire } = hookApi();
    registerSubagentHooks(api);
    registerContextHook(api, state);
    const child = "agent:helper:subagent:child-3";

    fire("subagent_spawned", {}, { childSessionKey: child, requesterSessionKey: VAULT_KEY });
    const result = await fire("before_prompt_build", { prompt: "a task", messages: [] }, { sessionKey: child, agentId: "helper" });

    expect(result).toBeUndefined();
    expect(honchoCalls()).toBe(0);
  });

  it("still injects memory context for every other agent", async () => {
    const { state, session } = createState();
    const { api, fire } = hookApi();
    registerContextHook(api, state);

    const result = (await fire(
      "before_prompt_build",
      { prompt: "a question", messages: [] },
      { sessionKey: MAIN_KEY, agentId: "main" },
    )) as { appendSystemContext: string };

    expect(result.appendSystemContext).toContain("a fact");
    expect(session.context).toHaveBeenCalledTimes(1);
  });
});
