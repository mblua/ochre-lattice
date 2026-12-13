/**
 * Live API: real preprod transactions through the connected CIP-30 wallet.
 * A thin adapter over `OchreClient` from the off-chain package
 * (ochre-lattice-off-chain, browser-safe root export). The provider
 * (Blockfrost or Koios) reads the chain; the wallet signs.
 */
import { BlockfrostProvider, KoiosProvider, TxPlanError } from "@meshsdk/core";
import {
  MAX_GRANTS_PER_TX,
  OchreClient,
  type FeeSettingsView,
  type Grant as ClientGrant,
  type GrantInput as ClientGrantInput,
  type OchreDeployment,
} from "ochre-lattice-off-chain";
import type { AppConfig } from "../config";
import type { FeeSettings } from "../lib/fee";
import type { ConnectedWallet } from "../wallet/cip30";
import type { Grant, GrantBatch, GrantInput, OchreApi } from "./types";
import { CONFIRM_TIMEOUT_MS, TxNotConfirmedError, TxScriptFailedError } from "./types";
import { validateGrants, verifyBatch } from "./batches";
import { KOIOS_PROXY_PATH, koiosMintTxOf } from "./koios";

// Mesh needs an absolute URL. Only local Vite dev/preview serves this proxy.
function koiosProxyUrl(): string | undefined {
  const loc = globalThis.location;
  if (loc && ["localhost", "127.0.0.1", "[::1]"].includes(loc.hostname)) {
    return loc.origin + KOIOS_PROXY_PATH;
  }
}

export function createProvider(cfg: AppConfig): BlockfrostProvider | KoiosProvider {
  if (cfg.provider === "blockfrost") {
    if (!cfg.blockfrostProjectId) throw new Error("Set VITE_BLOCKFROST_PROJECT_ID in frontend/.env.local");
    return new BlockfrostProvider(cfg.blockfrostProjectId);
  }
  const proxy = koiosProxyUrl();
  if (proxy) {
    // Mesh 2.0.1 accepts a token with a custom URL but only declares the URL argument.
    const LocalKoios: new (url: string, token?: string) => KoiosProvider = KoiosProvider;
    return new LocalKoios(proxy, cfg.koiosToken || undefined);
  }
  // Mesh sends "Authorization: Bearer <token>" for any string, even "": pass no token when empty.
  return cfg.koiosToken ? new KoiosProvider("preprod", cfg.koiosToken) : new KoiosProvider("preprod", undefined as unknown as string);
}

// deployments/<network>.json is written by the on-chain deploy. Globbed so the
// build still works before it exists (the live API then explains what is missing).
const deployments = import.meta.glob<OchreDeployment>("../../../deployments/*.json", { eager: true, import: "default" });

export function findDeployment(network: string, files: Record<string, OchreDeployment> = deployments): OchreDeployment {
  const entry = Object.entries(files).find(([path]) => path.endsWith(`/${network}.json`));
  if (!entry) {
    throw new Error(`deployments/${network}.json was not found. The contracts are not deployed to ${network} yet; use VITE_API_MODE=mock.`);
  }
  const d = entry[1];
  if (d.network !== network || d.networkId !== 0) throw new Error(`deployments/${network}.json is for "${d.network}" (networkId ${d.networkId})`);
  return d;
}

// ---------------------------------------------------------------- mapping

export function toClientInput(g: GrantInput): ClientGrantInput {
  const assets: ClientGrantInput["assets"] = [];
  if (g.adaLovelace > 0n) assets.push({ unit: "lovelace", quantity: g.adaLovelace });
  if (g.token) assets.push({ unit: g.token.policyId + g.token.assetName, quantity: g.token.quantity });
  return { beneficiary: g.beneficiaryAddress, assets, startTime: g.startMs, endTime: g.endMs, recoveryTime: g.recoveryMs };
}

export function fromClientGrant(g: ClientGrant): Grant {
  const { datum } = g;
  const assets = g.assets.map((a) =>
    a.unit === "lovelace"
      ? { policyId: "", assetName: "", total: a.total, locked: a.locked }
      : { policyId: a.unit.slice(0, 56), assetName: a.unit.slice(56), total: a.total, locked: a.locked },
  );
  // The client lists only scheduled units. Token-only outputs also hold ADA.
  if (!assets.some((a) => !a.policyId)) {
    const ada = g.utxo.output.amount.find((a) => a.unit === "lovelace");
    if (ada) assets.unshift({ policyId: "", assetName: "", total: 0n, locked: BigInt(ada.quantity) });
  }
  return {
    receiptUnit: g.receiptUnit,
    utxo: { txHash: g.utxo.input.txHash, outputIndex: g.utxo.input.outputIndex },
    beneficiaryKeyHash: datum.beneficiary.hash,
    lockerKeyHash: datum.locker.hash,
    assets,
    startMs: datum.startTime,
    endMs: datum.endTime,
    recoveryMs: datum.recoveryTime,
  };
}

export function fromFeeView(v: Pick<FeeSettingsView, "current" | "next" | "nextApplyMs">): FeeSettings {
  return { current: v.current, next: v.next, nextApplyMs: v.nextApplyMs };
}

/** Make wallet errors readable (users decline, wallets throw objects). */
export function walletError(e: unknown): Error {
  const declined = "You declined the signature in your wallet.";
  // Mesh wraps CIP-30 code 2 in a TxPlanError before the adapter sees it.
  if (TxPlanError.is(e, "SIGN_DECLINED")) return new Error(declined);
  if (e instanceof Error) return e;
  if (e && typeof e === "object") {
    const o = e as { info?: unknown; message?: unknown; code?: unknown };
    if (o.code === 2 || o.code === -3 || /declin|reject|cancel/i.test(String(o.info ?? o.message ?? ""))) {
      return new Error(declined);
    }
    return new Error(String(o.info ?? o.message ?? JSON.stringify(e)));
  }
  return new Error(String(e));
}

// ---------------------------------------------------------------- api

/** The subset of OchreClient the adapter uses (lets tests pass a fake). */
export type ClientLike = Pick<
  OchreClient,
  "readFeeSettings" | "minRecoveryTime" | "planGrants" | "grantStatus" | "createGrants" | "listGrants" | "findGrant" | "claim"
>;

function cip30(wallet: ConnectedWallet) {
  if (!wallet.api) throw new Error("Connect a real wallet (the demo wallet only works in mock mode)");
  return wallet.api;
}

type BuiltBatch = Awaited<ReturnType<ClientLike["createGrants"]>>;

function quote(batch: BuiltBatch, settings: FeeSettingsView): GrantBatch {
  const { txHash, outputIndex } = settings.utxo.input;
  if (!batch.tx.referenceInputs.some((ref) => ref.txHash === txHash && ref.outputIndex === outputIndex)) {
    throw new Error("Fee settings changed during the build. Refresh the preview.");
  }
  return {
    count: batch.receiptUnits.length,
    settingsRef: `${txHash}#${outputIndex}`,
    feeLovelace: batch.fee,
    networkFee: batch.networkFee,
    lockedLovelace: batch.lockedLovelace,
  };
}

export function createLiveApiFromClient(client: ClientLike): OchreApi {
  /** Last raw grants seen, by receipt unit, so a claim uses the UTxO the user saw. */
  const seen = new Map<string, ClientGrant>();
  /** Submitted txs, kept until confirmed, so the UI can wait for them. */
  const pending = new Map<string, { tx: { awaitInclusion(o?: { timeoutMs?: number }): Promise<unknown> }; input?: string }>();
  // A lagging scan (including on another tab) can repopulate the cache after submit.
  const submittedInputs = new Set<string>();
  const remember = (gs: ClientGrant[]) => {
    for (const g of gs) seen.set(g.receiptUnit, g);
    return gs.map(fromClientGrant);
  };

  return {
    mode: "live",

    minRecoveryTime: (endMs, nowMs) => client.minRecoveryTime(endMs, nowMs),

    async readFeeSettings() {
      return fromFeeView(await client.readFeeSettings());
    },

    maxGrantsPerTx: MAX_GRANTS_PER_TX,
    async grantStatus({ txHash, receiptUnits, recovery }) {
      const status = await client.grantStatus(txHash, receiptUnits, recovery);
      if (status !== "pending") pending.delete(txHash);
      return status;
    },

    async planGrants(wallet, inputs) {
      const nowMs = Date.now();
      validateGrants(inputs, nowMs, (e, n) => client.minRecoveryTime(e, n));
      try {
        const batches = await client.planGrants(cip30(wallet), inputs.map(toClientInput), { nowMs });
        const settings = await client.readFeeSettings();
        const units = batches.flatMap((b) => b.receiptUnits);
        if (new Set(units).size !== inputs.length || units.length !== inputs.length ||
            batches.some((b) => !b.receiptUnits.length || b.receiptUnits.length > MAX_GRANTS_PER_TX)) {
          throw new Error("The preview must include one unique receipt per grant.");
        }
        return batches.map((b) => quote(b, settings));
      } catch (e) {
        throw walletError(e);
      }
    },

    async createGrants(wallet, inputs, approval) {
      if (inputs.length > MAX_GRANTS_PER_TX) throw new Error(`At most ${MAX_GRANTS_PER_TX} grants per transaction`);
      const nowMs = Date.now();
      validateGrants(inputs, nowMs, (e, n) => client.minRecoveryTime(e, n));
      try {
        const built = await client.createGrants(cip30(wallet), inputs.map(toClientInput), { nowMs });
        const { tx, receiptUnits, fee, networkFee, lockedLovelace, seed } = built;
        const fresh = quote(built, await client.readFeeSettings());
        verifyBatch(approval, { ...fresh, count: inputs.length }, receiptUnits);
        const payer = tx.inputs.find((u) => u.txHash === seed.txHash && u.outputIndex === seed.outputIndex);
        const invalidHereafter = tx.validity?.invalidHereafter;
        const recovery = payer && invalidHereafter !== undefined ? { seed, address: payer.address, invalidHereafter } : undefined;
        const result = { txHash: tx.txHash, receiptUnits, feeLovelace: fee, networkFee, lockedLovelace, recovery };
        await tx.sign();
        approval.beforeSubmit(result);
        await tx.submit();
        pending.set(tx.txHash, { tx });
        return result;
      } catch (e) {
        throw walletError(e);
      }
    },

    // One scan of the (shared) vesting address, then filter by every key the
    // wallet holds: multi-address wallets may receive at a non-change address.
    async listGrantsByReceipt(wallet) {
      cip30(wallet);
      const all = await client.listGrants({});
      return remember(all.filter((g) => g.datum.locker.kind === "key" && wallet.keyHashes.includes(g.datum.locker.hash)));
    },

    async listGrantsForBeneficiary(wallet) {
      cip30(wallet);
      const all = await client.listGrants({});
      return remember(all.filter((g) => g.datum.beneficiary.kind === "key" && wallet.keyHashes.includes(g.datum.beneficiary.hash)));
    },

    async awaitConfirmation(txHash) {
      const entry = pending.get(txHash);
      if (!entry) return; // not ours, or already confirmed
      try {
        await entry.tx.awaitInclusion({ timeoutMs: CONFIRM_TIMEOUT_MS });
        pending.delete(txHash);
      } catch (e) {
        const code = (e as { code?: unknown })?.code;
        if (code === "CONFIRM_TIMEOUT") throw new TxNotConfirmedError(txHash);
        if (code === "SCRIPT_FAILED") {
          if (entry.input) submittedInputs.delete(entry.input);
          pending.delete(txHash);
          throw new TxScriptFailedError();
        }
        throw walletError(e);
      }
    },

    async claim(wallet, grant) {
      const api = cip30(wallet);
      let raw = seen.get(grant.receiptUnit);
      if (!raw || raw.utxo.input.txHash !== grant.utxo.txHash || raw.utxo.input.outputIndex !== grant.utxo.outputIndex) {
        raw = await client.findGrant(grant.receiptUnit);
      }
      if (!raw) throw new Error("This grant is no longer on chain (fully claimed or recovered).");
      if (raw.datum.beneficiary.kind !== "key" || !wallet.keyHashes.includes(raw.datum.beneficiary.hash)) {
        throw new Error("Only the beneficiary can claim this grant");
      }
      const input = `${raw.utxo.input.txHash}#${raw.utxo.input.outputIndex}`;
      if (submittedInputs.has(input)) throw new Error("A claim for this output was already submitted. Refresh grants before trying again.");
      submittedInputs.add(input);
      try {
        const tx = await client.claim(api, raw);
        await tx.sign();
        await tx.submit();
        pending.set(tx.txHash, { tx, input });
        seen.delete(grant.receiptUnit); // the UTxO moved; re-list to see the continuation
        return { txHash: tx.txHash };
      } catch (e) {
        submittedInputs.delete(input);
        throw walletError(e);
      }
    },
  };
}

export function createLiveApi(cfg: AppConfig): OchreApi {
  const client = new OchreClient({
    provider: createProvider(cfg),
    network: cfg.network,
    deployment: findDeployment(cfg.network),
    // Receipt provenance (audit M-3/L-7): the default lookup is Blockfrost-style; Koios needs its own.
    mintTxOf: cfg.provider === "koios" ? koiosMintTxOf({ baseUrl: koiosProxyUrl(), token: cfg.koiosToken || undefined }) : undefined,
  });
  return createLiveApiFromClient(client);
}
