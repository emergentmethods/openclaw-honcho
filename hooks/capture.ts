// @ts-ignore - resolved by openclaw runtime
import type { OpenClawPluginApi } from "openclaw/plugin-sdk";
import type { PluginState } from "../state.js";
import { OWNER_ID } from "../state.js";
import {
  buildSessionKey,
  classifySession,
  cleanMessageContent,
  isSkippedSession,
  isSubagentSession,
  normalizeSessionKey,
  extractMessages,
  extractSenderId,
  getRawContent,
  shouldSkipMessage,
} from "../helpers.js";
import { isMachineInput, readHostSender } from "../identity.js";
import { subagentParentMap } from "./subagent.js";

/**
 * sessionKey → last inbound human sender, recorded from `message_received`.
 * On some host paths (observed on openclaw 2026.6.11 Discord runs) the
 * `agent_end` hook context arrives without `senderId`, so capture falls back
 * to the sender seen when the inbound message was dispatched. The host
 * documents sessionKey equality between message hooks and agent-runtime hooks.
 * Exported for tests.
 */
export const lastSenderBySessionKey = new Map<string, string>();
const LAST_SENDER_CACHE_MAX = 1000;

/**
 * True for a message `noisePatterns` keeps out of Honcho. Such text is not
 * saved, so it must not decide who a session's participant is either: a
 * command or an automatic notice can carry the identity of someone who is not
 * the person the thread is working for (an approver, for one).
 */
export function isNoiseMessage(msg: unknown, noisePatterns: string[] | undefined): boolean {
  if (!noisePatterns?.length) return false;
  const content = cleanMessageContent(getRawContent(msg)).trim();
  return content.length > 0 && shouldSkipMessage(content, noisePatterns);
}

/**
 * Core message capture logic shared by agent_end, before_compaction, and before_reset.
 * Returns the number of new messages saved (or 0 if none).
 * Exported for testability.
 */
export async function flushMessages(
  api: OpenClawPluginApi,
  state: PluginState,
  messages: unknown[],
  ctx: {
    sessionKey?: string;
    agentId?: string;
    sessionId?: string;
    messageProvider?: string;
    /** Sender identity for channel-originated runs, populated by the host. */
    senderId?: string;
  },
): Promise<number> {
  if (!messages?.length) return 0;

  const agentId = ctx.agentId ?? state.resolveDefaultAgentId();
  const isSubagent = isSubagentSession(ctx);
  const parentAgentId = isSubagent ? subagentParentMap.get(ctx.sessionKey ?? "") : undefined;
  // A session of a `skipAgents` agent never reaches Honcho. Every path that
  // saves messages (agent_end, before_compaction, before_reset) goes through
  // here, and this runs before the first Honcho call.
  if (isSkippedSession(state.cfg.skipAgents, { sessionKey: ctx.sessionKey, agentId }, parentAgentId)) {
    return 0;
  }
  const sessionKey = buildSessionKey({ sessionKey: ctx.sessionKey, agentId });
  const openclawSessionKey = normalizeSessionKey(ctx.sessionKey);
  const sessionClass = classifySession(openclawSessionKey);

  await state.ensureInitialized();
  const agentPeer = await state.getAgentPeer(agentId);
  const parentPeer =
    isSubagent && parentAgentId && parentAgentId !== agentId
      ? await state.getAgentPeer(parentAgentId)
      : null;

  const sessionMeta: Record<string, unknown> = {
    agentId,
    openclawSessionKey,
    sessionClass,
    ...(typeof ctx.messageProvider === "string" && ctx.messageProvider.length > 0
      ? { messageProvider: ctx.messageProvider }
      : {}),
    ...(typeof ctx.sessionId === "string" && ctx.sessionId.length > 0
      ? { lastSessionId: ctx.sessionId }
      : {}),
    ...(isSubagent ? {
      isSubagent: true,
      ...(parentPeer ? { parentPeerId: parentPeer.id } : {}),
    } : {}),
  };

  // Don't pass metadata: it replaces persisted metadata on existing sessions,
  // wiping lastSavedIndex.
  const session = await state.honcho.session(sessionKey);
  const meta = await session.getMetadata();
  const existingMeta: Record<string, unknown> =
    meta && typeof meta === "object" ? (meta as Record<string, unknown>) : {};

  const turnStartIndex = Math.min(
    Math.max(state.turnStartIndex.get(sessionKey) ?? 0, 0),
    messages.length,
  );
  const rawLastSavedIndex =
    typeof existingMeta.lastSavedIndex === "number" ? existingMeta.lastSavedIndex : 0;
  const lastSavedIndex = Math.min(Math.max(rawLastSavedIndex, 0), messages.length);
  const startIndex = Math.max(turnStartIndex, lastSavedIndex);

  if (messages.length <= startIndex) {
    return 0;
  }

  const newRawMessages = messages.slice(startIndex);

  // Hook-context sender for channel-originated runs. The host stopped embedding
  // the "Conversation info" block in message content, so per-message extraction
  // rarely fires; ctx.senderId is the reliable identity for the triggering
  // sender, with the message_received cache as fallback (agent_end loses
  // senderId on some host paths). Not used for subagent sessions — their
  // "user" messages are agent-authored task prompts, not the human's words.
  const ctxSenderId = isSubagent
    ? undefined
    : (typeof ctx.senderId === "string" && ctx.senderId.length > 0
        ? ctx.senderId
        : undefined) ??
      (ctx.sessionKey ? lastSenderBySessionKey.get(ctx.sessionKey) : undefined);

  // Pre-resolve participant peers for all unique sender IDs in this batch.
  // Each user message names its own author where it can: the host's record on
  // the message (the only place a signed-in operator UI user appears), else
  // the inline block of old hosts. Machine input (sub-agent reports, exec and
  // cron events) has no human author. Only what is left falls back to the
  // run's sender.
  const senderIds = new Set<string>();
  let lastSenderId: string | undefined;
  let lastSenderFromHost = false;
  let userMsgCount = 0;
  let runSenderMsgCount = 0;
  for (const msg of newRawMessages) {
    if (!msg || typeof msg !== "object") continue;
    const m = msg as Record<string, unknown>;
    if (m.role !== "user") continue;
    // Text that is not saved does not name the session's participant.
    if (isNoiseMessage(msg, state.cfg.noisePatterns)) continue;
    userMsgCount++;
    const rawContent = getRawContent(msg);
    const hostSenderId = readHostSender(msg)?.senderId;
    const senderId = hostSenderId ?? extractSenderId(rawContent);
    if (senderId) {
      senderIds.add(senderId);
      lastSenderId = senderId;
      lastSenderFromHost = hostSenderId !== undefined;
    } else if (!isMachineInput(msg)) {
      runSenderMsgCount++;
      const hasConvInfo = rawContent.includes("Conversation info (untrusted metadata):");
      api.logger.debug?.(`[honcho] User message without sender_id (hasConvInfo=${hasConvInfo}, contentLen=${rawContent.length})`);
    }
  }
  if (ctxSenderId && runSenderMsgCount > 0) {
    senderIds.add(ctxSenderId);
    // Per-message extraction is more precise when present; ctx is the fallback.
    lastSenderId = lastSenderId ?? ctxSenderId;
  }
  if (senderIds.size > 0) {
    api.logger.debug?.(`[honcho] Resolved ${senderIds.size} unique sender(s) from ${userMsgCount} user message(s)`);
  }

  // Parallel peer resolution — avoids sequential await bottleneck in group chats.
  const resolvedPeers = new Map<string, Awaited<ReturnType<typeof state.getParticipantPeer>>>();
  const senderIdArray = [...senderIds];
  const peers = await Promise.all(senderIdArray.map((id) => state.getParticipantPeer(id)));
  for (let i = 0; i < senderIdArray.length; i++) {
    resolvedPeers.set(senderIdArray[i], peers[i]);
  }

  const defaultParticipantPeer = await state.getParticipantPeer();
  // User messages whose content carries no sender block fall back to the
  // hook-context sender (when known) instead of the catch-all owner peer.
  const fallbackParticipantPeer =
    (ctxSenderId ? resolvedPeers.get(ctxSenderId) : undefined) ?? defaultParticipantPeer;

  // Build peer configs: default owner + all resolved participant peers + agent + parent
  const peerConfigMap = new Map<string, { observeMe: boolean; observeOthers: boolean }>();
  peerConfigMap.set(OWNER_ID, { observeMe: true, observeOthers: state.cfg.ownerObserveOthers });
  for (const [, peer] of resolvedPeers) {
    if (peer.id !== OWNER_ID) {
      peerConfigMap.set(peer.id, { observeMe: true, observeOthers: state.cfg.ownerObserveOthers });
    }
  }
  peerConfigMap.set(agentPeer.id, { observeMe: true, observeOthers: true });
  if (parentPeer) {
    peerConfigMap.set(parentPeer.id, { observeMe: false, observeOthers: true });
  }

  const peerConfigs = Array.from(peerConfigMap.entries()) as Array<
    [string, { observeMe: boolean; observeOthers: boolean }]
  >;
  await session.addPeers(peerConfigs);

  // Extract one-by-one to pair each output with its raw index — needed to
  // advance the saved-watermark safely when the batch is chunked below.
  type ExtractedMessage = ReturnType<typeof extractMessages>[number];
  const extracted: Array<{ message: ExtractedMessage; rawIndex: number }> = [];
  for (let offset = 0; offset < newRawMessages.length; offset++) {
    const raw = newRawMessages[offset];
    const hostSender = readHostSender(raw);
    const hostPeer = hostSender ? resolvedPeers.get(hostSender.senderId) : undefined;
    const [message] = extractMessages(
      [raw],
      // The host's record of the author wins. Machine input never inherits
      // the run's human sender: it goes to the default peer.
      hostPeer ?? (isMachineInput(raw) ? defaultParticipantPeer : fallbackParticipantPeer),
      agentPeer,
      state.cfg.noisePatterns,
      hostPeer ? undefined : (senderId) => resolvedPeers.get(senderId),
    );
    if (message) extracted.push({ message, rawIndex: startIndex + offset });
  }

  // Operational sessions (cron runs, subagent tasks, ...) are kept searchable as raw
  // messages but must not feed the deriver: their task envelopes and status reports
  // otherwise become "facts" about the owner and the agents. Honcho honours a
  // per-message reasoning switch, so the session is stored, just never derived.
  if ((state.cfg.skipReasoningSessionClasses ?? []).includes(sessionClass as never)) {
    for (const e of extracted) {
      e.message = { ...e.message, configuration: { reasoning: { enabled: false } } };
    }
  }

  // participantSenderId = last active sender, used by tools to resolve the
  // session's current participant peer. Named "sender" (not "peer") to
  // distinguish raw channel IDs from resolved Honcho peer IDs.
  const updatedMeta: Record<string, unknown> = {
    ...existingMeta,
    ...sessionMeta,
    lastSavedIndex: messages.length,
  };
  if (lastSenderId) {
    updatedMeta.participantSenderId = lastSenderId;
    // Keep the in-memory note in step for senders known only here (old
    // hosts, the run's sender). An author the host recorded was already noted
    // when the message was stored; noting it again from this late, async flush
    // could overwrite a newer speaker.
    if (!isSubagent && !lastSenderFromHost) state.sessionSenders?.set(ctx.sessionKey, lastSenderId);
  }

  if (extracted.length === 0) {
    await session.setMetadata(updatedMeta);
    return 0;
  }

  // Honcho rejects >100 messages per request (HTTP 422). Advance the watermark
  // per chunk so a mid-batch failure doesn't re-send persisted chunks. Last
  // chunk jumps to messages.length to cover trailing filtered noise messages.
  const addMessagesLimit = 100;
  for (let i = 0; i < extracted.length; i += addMessagesLimit) {
    const chunk = extracted.slice(i, i + addMessagesLimit);
    await session.addMessages(chunk.map((e) => e.message));
    const isLastChunk = i + addMessagesLimit >= extracted.length;
    const lastSavedIndex = isLastChunk
      ? messages.length
      : chunk[chunk.length - 1].rawIndex + 1;
    await session.setMetadata({ ...updatedMeta, lastSavedIndex });
  }
  return extracted.length;
}

export function registerCaptureHook(api: OpenClawPluginApi, state: PluginState): void {
  /**
   * message_received — record the inbound sender per session so agent_end
   * capture can attribute user messages even when its own hook context
   * arrives without senderId (see lastSenderBySessionKey).
   */
  api.on("message_received", (_event, mctxRaw) => {
    // The SDK type stub may lag the host: sessionKey/senderId are documented
    // on the message hook context but absent from some published typings.
    const mctx = mctxRaw as { sessionKey?: unknown; senderId?: unknown } | undefined;
    const sessionKey = typeof mctx?.sessionKey === "string" ? mctx.sessionKey : "";
    const senderId = typeof mctx?.senderId === "string" ? mctx.senderId : "";
    if (!sessionKey) return;
    if (!senderId) {
      // An inbound turn with no channel sender (operator UI): the sender
      // cached from an earlier channel message is not this turn's author.
      lastSenderBySessionKey.delete(sessionKey);
      return;
    }
    // Refresh insertion order so the cap evicts the least-recent session.
    lastSenderBySessionKey.delete(sessionKey);
    lastSenderBySessionKey.set(sessionKey, senderId);
    if (lastSenderBySessionKey.size > LAST_SENDER_CACHE_MAX) {
      const oldest = lastSenderBySessionKey.keys().next().value;
      if (oldest !== undefined) lastSenderBySessionKey.delete(oldest);
    }
  });

  /**
   * before_message_write — note who the host recorded as the author of a user
   * turn, as it is stored. Gateway `chat.send` turns store the user message
   * before the prompt is built, so context injection and the tools see the
   * signed-in person on the turn itself. Synchronous by contract: it only
   * reads the message and never changes or blocks the write.
   */
  api.on("before_message_write", (event, wctxRaw) => {
    const message = (event as { message?: unknown } | undefined)?.message;
    if (!message || (message as { role?: unknown }).role !== "user") return;
    const wctx = wctxRaw as { sessionKey?: unknown } | undefined;
    const sessionKey =
      typeof wctx?.sessionKey === "string"
        ? wctx.sessionKey
        : typeof (event as { sessionKey?: unknown }).sessionKey === "string"
          ? ((event as { sessionKey?: string }).sessionKey as string)
          : "";
    if (!sessionKey || isSubagentSession({ sessionKey })) return;
    // Messages with no recorded author (sub-agent reports, exec and cron
    // events) leave the note alone, so a report arriving in a person's thread
    // keeps that person's context. So does text `noisePatterns` drops: it can
    // carry someone else's identity (an approver's command, a notice sent in
    // their name) without that person becoming who the thread is for.
    const hostSender = readHostSender(message);
    if (hostSender && !isNoiseMessage(message, state.cfg.noisePatterns)) {
      state.sessionSenders.set(sessionKey, hostSender.senderId);
    }
  });

  /**
   * agent_end — primary capture hook. Saves conversation messages after each turn.
   */
  api.on("agent_end", async (event, ctx) => {
    if (!event.success || !event.messages?.length) return;

    try {
      await flushMessages(api, state, event.messages, ctx);
    } catch (error) {
      api.logger.error(`[honcho] Failed to save messages to Honcho: ${error}`);
      if (error instanceof Error) {
        api.logger.error(`[honcho] Stack: ${error.stack}`);
        const anyError = error as unknown as Record<string, unknown>;
        if (anyError.status) api.logger.error(`[honcho] Status: ${anyError.status}`);
        if (anyError.body) api.logger.error(`[honcho] Body: ${JSON.stringify(anyError.body)}`);
      }
    } finally {
      const sessionKey = buildSessionKey(
        { sessionKey: ctx.sessionKey, agentId: ctx.agentId },
        state.resolveDefaultAgentId,
      );
      state.turnStartIndex.delete(sessionKey);
      if (isSubagentSession(ctx)) subagentParentMap.delete(ctx.sessionKey ?? "");
    }
  });

  /**
   * before_compaction — flush unsaved messages before compaction truncates them.
   * OpenClaw fires this before compacting the session transcript. Messages on
   * disk are preserved (via sessionFile), but the in-memory array will be
   * truncated. We save everything we haven't saved yet.
   */
  api.on("before_compaction", async (event, ctx) => {
    if (!event.messages?.length) return;

    try {
      const saved = await flushMessages(api, state, event.messages, ctx);
      if (saved > 0) {
        api.logger.debug?.(`[honcho] Flushed ${saved} messages before compaction`);
      }
    } catch (error) {
      api.logger.warn?.(`[honcho] Failed to flush messages before compaction: ${error}`);
    }
  });

  /**
   * before_reset — flush unsaved messages before /new or /reset clears the session.
   * This ensures no conversation data is lost when the user resets.
   */
  api.on("before_reset", async (event, ctx) => {
    if (!event.messages?.length) return;

    try {
      const saved = await flushMessages(api, state, event.messages, ctx);
      if (saved > 0) {
        api.logger.debug?.(`[honcho] Flushed ${saved} messages before session reset`);
      }
    } catch (error) {
      api.logger.warn?.(`[honcho] Failed to flush messages before reset: ${error}`);
    }
  });
}
