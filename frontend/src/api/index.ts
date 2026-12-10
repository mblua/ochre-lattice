import type { AppConfig } from "../config";
import { createLiveApi } from "./live";
import { createMockApi } from "./mock";
import type { OchreApi } from "./types";

export function createApi(cfg: AppConfig): OchreApi {
  return cfg.apiMode === "live" ? createLiveApi(cfg) : createMockApi();
}

export type { OchreApi } from "./types";
