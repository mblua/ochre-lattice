import type { AppConfig } from "../config";
import type { OchreApi } from "./types";

/**
 * The API for the configured mode. Live mode is loaded on demand, so the
 * off-chain client (and most of Mesh) is not in the mock-mode bundle path.
 */
export async function createApi(cfg: AppConfig): Promise<OchreApi> {
  if (cfg.apiMode === "live") {
    const { createLiveApi } = await import("./live");
    return createLiveApi(cfg);
  }
  const { createMockApi } = await import("./mock");
  return createMockApi({ storage: window.localStorage });
}

export type { OchreApi } from "./types";
