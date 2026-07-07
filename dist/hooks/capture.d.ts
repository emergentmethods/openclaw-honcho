import type { OpenClawPluginApi } from "openclaw/plugin-sdk";
import type { PluginState } from "../state.js";
/**
 * sessionKey → last inbound human sender, recorded from `message_received`.
 * On some host paths (observed on openclaw 2026.6.11 Discord runs) the
 * `agent_end` hook context arrives without `senderId`, so capture falls back
 * to the sender seen when the inbound message was dispatched. The host
 * documents sessionKey equality between message hooks and agent-runtime hooks.
 * Exported for tests.
 */
export declare const lastSenderBySessionKey: Map<string, string>;
/**
 * Core message capture logic shared by agent_end, before_compaction, and before_reset.
 * Returns the number of new messages saved (or 0 if none).
 * Exported for testability.
 */
export declare function flushMessages(api: OpenClawPluginApi, state: PluginState, messages: unknown[], ctx: {
    sessionKey?: string;
    agentId?: string;
    sessionId?: string;
    messageProvider?: string;
    /** Sender identity for channel-originated runs, populated by the host. */
    senderId?: string;
}): Promise<number>;
export declare function registerCaptureHook(api: OpenClawPluginApi, state: PluginState): void;
