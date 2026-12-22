/**
 * Configuration schema and parsing for the Honcho memory plugin.
 */
export declare const DEFAULT_NOISE_PATTERNS: string[];
export type HonchoConfig = {
    apiKey?: string;
    workspaceId: string;
    baseUrl: string;
    timeoutMs?: number;
    noisePatterns: string[];
    disableDefaultNoisePatterns: boolean;
    ownerObserveOthers: boolean;
    crossSessionSearch: boolean;
    /** Session classes whose messages are stored but never derived into facts. */
    skipReasoningSessionClasses: SkipReasoningSessionClass[];
    /** Agents whose sessions are never sent to Honcho: nothing saved, no context fetched. Lowercased ids. */
    skipAgents: string[];
};
export declare const SKIP_REASONING_SESSION_CLASSES: readonly ["cron", "subagent", "thread", "chat", "unknown"];
export type SkipReasoningSessionClass = (typeof SKIP_REASONING_SESSION_CLASSES)[number];
export declare const honchoConfigSchema: {
    parse(value: unknown): HonchoConfig;
};
