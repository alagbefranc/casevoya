/** Hosts documented for LlamaCloud. Any other base URL is treated as unconfigured. */
const ALLOWED_HOSTS = new Set(["api.cloud.llamaindex.ai", "api.cloud.eu.llamaindex.ai"]);

export const DEFAULT_LLAMA_BASE_URL = "https://api.cloud.llamaindex.ai";

/** The documented API origin, or null when the value is not one of the two LlamaCloud hosts. */
export function llamaBaseUrl(raw: string | undefined): string | null {
  const value = (raw?.trim() || DEFAULT_LLAMA_BASE_URL).replace(/\/$/, "");
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash) return null;
    if (url.pathname !== "" && url.pathname !== "/") return null;
    if (!ALLOWED_HOSTS.has(url.host)) return null;
    return url.origin;
  } catch {
    return null;
  }
}

export type LlamaCloudConfig = { configured: boolean; apiKey: string; baseUrl: string };

/**
 * Absent or blank LLAMA_CLOUD_API_KEY disables the pipeline. The key is never returned unless
 * the base URL is also an allowed LlamaCloud host.
 */
export function llamaCloudConfig(env?: { LLAMA_CLOUD_API_KEY?: string; LLAMA_CLOUD_BASE_URL?: string }): LlamaCloudConfig {
  const source = env ?? process.env;
  const apiKey = source.LLAMA_CLOUD_API_KEY?.trim() ?? "";
  const baseUrl = llamaBaseUrl(source.LLAMA_CLOUD_BASE_URL);
  if (!apiKey || !baseUrl) return { configured: false, apiKey: "", baseUrl: baseUrl ?? DEFAULT_LLAMA_BASE_URL };
  return { configured: true, apiKey, baseUrl };
}
