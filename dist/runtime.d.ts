import { type PluginState } from "./state.js";
/**
 * Build a Honcho-backed memory manager that satisfies OpenClaw's active-memory contract.
 *
 * The returned manager powers both the registered memory runtime and the direct
 * memory_search / memory_get compatibility tools.
 */
export declare function getHonchoMemorySearchManager(state: PluginState, params?: {
    agentId?: string;
    sessionKey?: string;
}): Promise<{
    manager: {
        search(query: string, opts?: {
            maxResults?: number;
            sessionKey?: string;
        }): Promise<{
            path: string;
            startLine: number;
            endLine: number;
            score: number;
            snippet: any;
            source: string;
        }[]>;
        readFile(params: {
            relPath: string;
            from?: number;
            lines?: number;
        }): Promise<{
            path: string;
            text: string;
        }>;
        status(): {
            backend: string;
            provider: string;
            model: string;
            sources: string[];
            custom: {
                searchMode: string;
                workspaceId: string;
                baseUrl: string;
            };
        };
        probeEmbeddingAvailability(): Promise<{
            ok: boolean;
        }>;
        probeVectorAvailability(): Promise<boolean>;
    };
}>;
/** Resolve the memory backend descriptor expected by the OpenClaw memory slot. */
export declare function resolveHonchoMemoryBackendConfig(params?: {
    sessionKey?: string;
    agentId?: string;
}): {
    backend: string;
    qmd: {};
    sessionKey: string;
};
/** Register the Honcho runtime adapter when the host exposes memory runtime registration. */
export declare function registerHonchoMemoryRuntime(api: any, state: PluginState): void;
