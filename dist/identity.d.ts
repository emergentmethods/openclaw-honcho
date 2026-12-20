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
/**
 * The host-recorded author of a user-role message, or undefined when the host
 * recorded none.
 *
 * Only `senderIdentity` counts. The envelope's plain `senderId` is not an
 * author: on a sub-agent's report it names the person who asked for the
 * sub-agent, not who wrote the report.
 */
export declare function readHostSender(msg: unknown): HostSender | undefined;
/**
 * True for user-role input no person typed: another session's hand-off
 * (sub-agent reports) or a host/plugin event (exec completion, cron, wake-ups).
 */
export declare function isMachineInput(msg: unknown): boolean;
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
export declare class SessionSenders {
    private readonly max;
    private readonly bySession;
    constructor(max?: number);
    get(sessionKey: string | undefined): string | undefined;
    set(sessionKey: string | undefined, senderId: string): void;
    delete(sessionKey: string | undefined): void;
    get size(): number;
}
