/**
 * Who wrote a user-role message, according to the host.
 *
 * OpenClaw stamps every user-role transcript message with a structured
 * envelope (`__openclaw`) and a `provenance`. Both are written by the host,
 * outside the message text, and a plugin hook cannot change the identity part
 * (the host drops a `senderIdentity` that differs from the one it recorded).
 *
 * This matters for operator UI turns (Control UI and other browser clients
 * that sign in through the gateway): the host deliberately leaves the hook
 * context's `senderId` empty for them, so the only place the signed-in
 * person appears is the message itself, as
 * `__openclaw.senderIdentity = { type: "profile", id }`.
 *
 * Nothing here reads message text: text can be typed or pasted by anyone.
 */

export type HostSender = {
  /** Key for the peers file: a gateway profile id, or a channel sender id. */
  senderId: string;
  /** "profile": a person signed in to the gateway. "channel": a sender a channel plugin observed. */
  kind: "profile" | "channel";
};

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

/**
 * The host-recorded author of a user-role message, or undefined when the host
 * recorded none.
 *
 * Only `senderIdentity` counts. The envelope's plain `senderId` is not an
 * author: on a sub-agent's report it names the person who asked for the
 * sub-agent, not who wrote the report.
 */
export function readHostSender(msg: unknown): HostSender | undefined {
  const message = asRecord(msg);
  if (!message || message.role !== "user") return undefined;
  const identity = asRecord(asRecord(message.__openclaw)?.senderIdentity);
  if (!identity) return undefined;
  const id = typeof identity.id === "string" ? identity.id.trim() : "";
  if (!id) return undefined;
  if (identity.type === "profile") return { senderId: id, kind: "profile" };
  if (identity.type === "observation") return { senderId: id, kind: "channel" };
  return undefined;
}

/**
 * True for user-role input no person typed: another session's hand-off
 * (sub-agent reports) or a host/plugin event (exec completion, cron, wake-ups).
 */
export function isMachineInput(msg: unknown): boolean {
  const message = asRecord(msg);
  if (!message || message.role !== "user") return false;
  const kind = asRecord(message.provenance)?.kind;
  return kind === "inter_session" || kind === "internal_system";
}

/**
 * OpenClaw session key → sender id of the last person the host recorded as
 * writing in that session. In memory only; the persisted counterpart is the
 * Honcho session's `participantSenderId`.
 *
 * `before_message_write` fills it when the user turn is stored, which for
 * gateway `chat.send` turns happens before `before_prompt_build`. So context
 * injection and the tools know the current speaker on the turn itself, not
 * one turn late.
 */
export class SessionSenders {
  private readonly bySession = new Map<string, string>();

  constructor(private readonly max = 1000) {}

  get(sessionKey: string | undefined): string | undefined {
    const key = sessionKey?.trim();
    return key ? this.bySession.get(key) : undefined;
  }

  set(sessionKey: string | undefined, senderId: string): void {
    const key = sessionKey?.trim();
    if (!key || !senderId) return;
    // Refresh insertion order so the cap evicts the least-recent session.
    this.bySession.delete(key);
    this.bySession.set(key, senderId);
    if (this.bySession.size > this.max) {
      const oldest = this.bySession.keys().next().value;
      if (oldest !== undefined) this.bySession.delete(oldest);
    }
  }

  delete(sessionKey: string | undefined): void {
    const key = sessionKey?.trim();
    if (key) this.bySession.delete(key);
  }

  get size(): number {
    return this.bySession.size;
  }
}
