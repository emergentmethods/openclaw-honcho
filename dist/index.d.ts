/**
 * OpenClaw Memory (Honcho) Plugin
 *
 * AI-native memory with dialectic reasoning for OpenClaw.
 * Uses Honcho's peer paradigm for multi-party conversation memory.
 */
import type { MemoryPromptSectionBuilder } from "openclaw/plugin-sdk/memory-core";
/**
 * Memory prompt section builder for Honcho tools.
 * This is the single place for tool-selection guidance — tool descriptions
 * themselves stay short to minimize per-turn token overhead.
 */
export declare const buildPromptSection: MemoryPromptSectionBuilder;
declare const _default: {
    id: string;
    name: string;
    description: string;
    configSchema: import("openclaw/plugin-sdk").OpenClawPluginConfigSchema;
    register: NonNullable<import("openclaw/plugin-sdk/core").OpenClawPluginDefinition["register"]>;
} & Pick<import("openclaw/plugin-sdk/core").OpenClawPluginDefinition, "kind">;
export default _default;
