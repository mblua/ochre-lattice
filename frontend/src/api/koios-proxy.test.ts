import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { loadConfigFromFile, preview, type ProxyOptions } from "vite";
import { expect, it, vi } from "vitest";
import { readConfig } from "../config";
import { KOIOS_PREPROD_URL, KOIOS_PROXY_PATH } from "./koios";
import { createProvider } from "./live";

it("proxies Mesh reads, evaluation and CBOR to the preprod path only", async () => {
  const config = await loadConfigFromFile({ command: "serve", mode: "test" });
  const route = config?.config.server?.proxy?.[KOIOS_PROXY_PATH] as ProxyOptions;
  expect(route.target).toBe(KOIOS_PREPROD_URL);
  const host = "127.0.0.1";
  const seen: string[] = [];
  const upstream = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk);
    seen.push(req.url!);
    if (req.url === "/api/v1/address_info") {
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify([{ utxo_set: [{
        tx_hash: "ab".repeat(32), tx_index: 0, value: "3000000", asset_list: [], inline_datum: { bytes: "d87980" },
      }] }]));
      return;
    }
    res.writeHead(req.url === "/api/v1/submittx" ? 202 : 200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({
      auth: req.headers.authorization, cookie: req.headers.cookie, type: req.headers["content-type"],
      data: Buffer.concat(chunks).toString("hex"), result: [],
    }));
  });
  await new Promise<void>((resolve) => upstream.listen(0, host, resolve));
  const target = `http://${host}:${(upstream.address() as AddressInfo).port}/api/v1`;
  const server = await preview({
    configFile: false, envFile: false, logLevel: "silent",
    server: { proxy: { [KOIOS_PROXY_PATH]: { ...route, target } } },
    preview: { host, port: 0 },
  });
  try {
    const origin = `http://${host}:${(server.httpServer.address() as AddressInfo).port}`;
    vi.stubGlobal("location", new URL(origin));
    const base = origin + KOIOS_PROXY_PATH;
    const provider = createProvider(readConfig({ VITE_PROVIDER: "koios" }));
    // Keep even dummy evaluation and submission strictly on the local mock.
    expect(provider).toHaveProperty("_axiosInstance.defaults.baseURL", base);
    const [utxo] = await provider.fetchAddressUTxOs("test");
    expect(utxo.output.plutusData).toBe("d87980");
    await provider.evaluateTx("00");
    expect(await provider.submitTx("00ff")).toEqual({ type: "application/cbor", data: "00ff", result: [] });
    expect(seen).toEqual(["/api/v1/address_info", "/api/v1/ogmios", "/api/v1/submittx"]);

    const headers = { origin, cookie: "private=local", authorization: "Bearer test" };
    const asset = await fetch(base + "/asset_info", { method: "POST", headers });
    expect(await asset.json()).toEqual({ auth: "Bearer test", data: "", result: [] });
    for (const path of ["/tip", "/epoch_params?_epoch_no=331"]) {
      expect((await fetch(base + path)).status).toBe(200);
    }
    expect((await fetch(base + "/tip", { headers: { origin: "https://example.org" } })).status).toBe(404);
    expect((await fetch(base + "/submittx")).status).toBe(404);
    expect((await fetch(base + "//example.org")).status).toBe(404);
    for (const path of ["/tx_info", "/tx_cbor", "/block_info"]) {
      expect((await fetch(base + path, { method: "POST" })).status).toBe(200);
    }
    expect(seen).toHaveLength(9);
    vi.stubGlobal("location", new URL("https://example.org"));
    const remote = createProvider(readConfig({ VITE_PROVIDER: "koios" }));
    expect(remote).toHaveProperty("_axiosInstance.defaults.baseURL", KOIOS_PREPROD_URL);
  } finally {
    vi.unstubAllGlobals();
    await server.close();
    upstream.close();
  }
});
