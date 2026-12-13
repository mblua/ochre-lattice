// Salaria CLI (backend / operator use). Reads ../.env (network, devnet
// connection) and the gitignored .env (mnemonics, provider key).
//
//   npx tsx src/cli.ts status
//   npx tsx src/cli.ts deploy                      # launch fee Settings (admin), write deployments/<net>.json
//   npx tsx src/cli.ts fund <address> <ada>        # send ADA from MNEMONIC (e.g. to the admin)
//   npx tsx src/cli.ts fee                         # current / pending fee
//   npx tsx src/cli.ts grant <beneficiary> <ada> <minutes>   # one ADA grant vesting over <minutes>
//   npx tsx src/cli.ts list
//   npx tsx src/cli.ts claim <receiptUnit>         # as BENEFICIARY_MNEMONIC
//   npx tsx src/cli.ts recover <receiptUnit>       # as MNEMONIC, review payout before signing
//   npx tsx src/cli.ts close-settings              # as ADMIN_MNEMONIC, irreversible
//   npx tsx src/cli.ts propose <feeBps> <flatAda>  # as ADMIN_MNEMONIC
//   npx tsx src/cli.ts apply                       # as ADMIN_MNEMONIC

import { createInterface } from "node:readline/promises";
import { pathToFileURL } from "node:url";
import { output, TxBuilder } from "@meshsdk/core";

import { hasBundledBlueprint, keyHashOf, launchOchre, assertSafeReceiptParams, type FeeConfig } from "./contract.js";
import {
  createOchreClientFromEnv,
  createProvider,
  loadDeployment,
  loadEnv,
  type OchreEnv,
  resolveNetwork,
  saveDeployment,
  walletFromMnemonic,
} from "./node.js";

const ADA = 1_000_000n;

/** Default launch parameters (same on devnet and preprod, per the audit). */
export const LAUNCH_DEFAULTS = {
  feeBps: 20,
  flatFeeLovelace: 5_000_000n,
  lovelaceCap: 5_000_000,
  minRecoveryGapMs: 2_592_000_000, // 30 days
};

/** Commit of the contracts-library-aiken v0.2.0 tag (aiken.lock pins the tag). */
const LIBRARY_AIKEN_COMMIT = "14845802e638f57c1a241a667fcc3fda1ba042fe";

const networkName = (env: OchreEnv) => (env.provider.kind === "yaci" ? "devnet" : env.network);

function need<T>(v: T | undefined, what: string): T {
  if (v === undefined) throw new Error(`Missing ${what} (see .env.example)`);
  return v;
}

async function confirm(expected: string): Promise<string> {
  if (!process.stdin.isTTY || !process.stdout.isTTY) throw new Error("Confirmation requires an interactive terminal");
  const terminal = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const answer = await terminal.question(`Type "${expected}" to sign and submit: `);
    if (answer !== expected) throw new Error("Cancelled without signing");
    return answer;
  } finally {
    terminal.close();
  }
}

export async function main(argv: string[]): Promise<void> {
  const [cmd = "status", ...args] = argv;
  if (!hasBundledBlueprint()) {
    console.log("No blueprint bundled. Build the on-chain component first: just -f ../on-chain/Justfile build");
    return;
  }
  const loaded = loadEnv();
  if (!loaded.ok) {
    console.log("To submit transactions, set (see .env.example):");
    for (const key of loaded.missing) console.log(`  - ${key}`);
    return;
  }
  const env = loaded.env;
  const net = networkName(env);

  if (cmd === "fund") {
    const [to, ada] = args;
    const provider = createProvider(env.provider);
    const network = await resolveNetwork(env, provider);
    const wallet = await walletFromMnemonic(env.mnemonic, provider, env.networkId);
    const tx = await new TxBuilder({ network, provider }).build(
      [output({ address: need(to, "<address>"), value: { lovelace: BigInt(Math.round(Number(ada) * 1e6)) } })],
      { payer: wallet },
    );
    await tx.sign();
    await tx.submit();
    console.log(`Sent ${ada} ADA to ${to}: ${tx.txHash}`);
    return;
  }

  if (cmd === "deploy") {
    if (loadDeployment(net)) throw new Error(`deployments/${net}.json exists; refusing to launch a second instance`);
    const treasury = need(process.env.TREASURY_ADDRESS?.trim() || undefined, "TREASURY_ADDRESS");
    // 1 day on public networks: customers see a price change 24 h ahead.
    const applyDelayMs = Number(process.env.APPLY_DELAY_MS?.trim() || (net === "devnet" ? 20_000 : 86_400_000));
    if (!(applyDelayMs > 0)) throw new Error("APPLY_DELAY_MS must be > 0");
    // Audit L-6: the delay is fixed in the Settings hash forever.
    if (net !== "devnet" && applyDelayMs < 3_600_000)
      throw new Error("APPLY_DELAY_MS must be >= 3600000 (1 h) off-devnet; the default is 1 day");
    assertSafeReceiptParams(LAUNCH_DEFAULTS);
    const provider = createProvider(env.provider);
    const network = await resolveNetwork(env, provider);
    const admin = await walletFromMnemonic(need(env.adminMnemonic, "ADMIN_MNEMONIC"), provider, env.networkId);
    const deployer = await walletFromMnemonic(env.mnemonic, provider, env.networkId);
    if (keyHashOf(await admin.getChangeAddress()) === keyHashOf(await deployer.getChangeAddress()))
      throw new Error("ADMIN_MNEMONIC must differ from MNEMONIC (admin key != deployer key)");
    const feeConfig: FeeConfig = { feeBps: LAUNCH_DEFAULTS.feeBps, flatFeeLovelace: LAUNCH_DEFAULTS.flatFeeLovelace, treasury };
    const { tx, deployment } = await launchOchre({
      provider,
      network,
      networkName: net,
      networkId: env.networkId,
      adminWallet: admin,
      feeConfig,
      applyDelayMs,
      lovelaceCap: LAUNCH_DEFAULTS.lovelaceCap,
      minRecoveryGapMs: LAUNCH_DEFAULTS.minRecoveryGapMs,
    });
    deployment.library.aikenCommit = LIBRARY_AIKEN_COMMIT;
    await tx.sign();
    await tx.submit();
    console.log(`Settings launched: ${tx.txHash}`);
    console.log(`Deployment written: ${saveDeployment(deployment)}`);
    return;
  }

  const deployment = loadDeployment(net);
  if (!deployment) {
    console.log(`No deployments/${net}.json. Run: npx tsx src/cli.ts deploy`);
    return;
  }
  const { provider, client } = await createOchreClientFromEnv(env, deployment);
  const employer = () => walletFromMnemonic(env.mnemonic, provider, env.networkId);

  switch (cmd) {
    case "status":
      console.log(JSON.stringify(deployment, null, 2));
      break;
    case "fee": {
      const f = await client.readFeeSettings();
      console.log({ current: f.current, next: f.next, nextApply: f.nextApplyMs && new Date(f.nextApplyMs).toISOString() });
      break;
    }
    case "grant": {
      const [beneficiary, ada, minutes] = args;
      const now = Date.now();
      const { tx, receiptUnits, fee, networkFee, lockedLovelace } = await client.createGrants(await employer(), [
        {
          beneficiary: need(beneficiary, "<beneficiary>"),
          assets: [{ unit: "lovelace", quantity: BigInt(Math.round(Number(ada) * 1e6)) }],
          startTime: now,
          endTime: now + Number(minutes ?? 60) * 60_000,
        },
      ]);
      console.log("Grant preview (lovelace)", {
        locked: lockedLovelace, protocolFee: fee, networkFee, total: lockedLovelace + fee + networkFee,
      });
      await tx.sign();
      await tx.submit();
      console.log(`Grant tx ${tx.txHash} · fee ${Number(fee) / 1e6} ADA · receipt ${receiptUnits[0]}`);
      break;
    }
    case "list":
      for (const g of await client.listGrants()) {
        const date = new Date(g.datum.recoveryTime);
        const deadline = Number.isNaN(date.getTime()) ? `${g.datum.recoveryTime} ms` : date.toISOString();
        console.log(g.receiptUnit, g.utxo.input.txHash + "#" + g.utxo.input.outputIndex, deadline, g.assets);
      }
      break;
    case "claim": {
      const wallet = await walletFromMnemonic(need(env.beneficiaryMnemonic, "BENEFICIARY_MNEMONIC"), provider, env.networkId);
      const grant = await client.findGrant(need(args[0], "<receiptUnit>"));
      if (!grant) throw new Error("Grant not found");
      const tx = await client.claim(wallet, grant);
      await tx.sign();
      await tx.submit();
      console.log(`Claim tx ${tx.txHash}`);
      break;
    }
    case "recover": {
      const receipt = need(args[0], "<receiptUnit>");
      const { tx, assets, destination } = await client.recover(await employer(), receipt);
      console.log(`Recover grant ${receipt} on ${net} to ${destination}`);
      console.log("Remaining assets including the receipt (wallet pays the network fee separately):");
      for (const asset of assets) console.log(`  ${asset.quantity} ${asset.unit}`);
      await confirm("recover");
      await tx.sign();
      await tx.submit();
      console.log(`Recovery tx ${tx.txHash}`);
      break;
    }
    case "close-settings": {
      const { policyId } = deployment.settings;
      console.log(`Close Settings on ${net} (policy ID ${policyId}).`);
      console.log("Burning this NFT permanently stops new grants under this deployment. Existing grants remain claimable.");
      const confirmedPolicy = await confirm(policyId);
      const admin = await walletFromMnemonic(need(env.adminMnemonic, "ADMIN_MNEMONIC"), provider, env.networkId);
      const tx = await client.closeSettings(admin, confirmedPolicy);
      await tx.sign();
      await tx.submit();
      console.log(`Settings closure tx ${tx.txHash}`);
      break;
    }
    case "propose":
    case "apply": {
      const admin = await walletFromMnemonic(need(env.adminMnemonic, "ADMIN_MNEMONIC"), provider, env.networkId);
      const current = (await client.readFeeSettings()).current;
      const tx =
        cmd === "propose"
          ? await client.proposeFee(admin, {
              ...current,
              feeBps: Number(args[0]),
              flatFeeLovelace: BigInt(Math.round(Number(args[1]) * Number(ADA))),
            })
          : await client.applyFee(admin);
      await tx.sign();
      await tx.submit();
      console.log(`${cmd} tx ${tx.txHash}`);
      break;
    }
    default:
      throw new Error(`Unknown command: ${cmd}`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exitCode = 1;
  });
}
