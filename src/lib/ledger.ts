import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { LEDGER_FILE, tinybarsToHbarString } from "./constants";

export type Ledger = {
  incomeTinybars: string;
  costsTinybars: string;
  profitTinybars: string;
  incomeHbar: string;
  costsHbar: string;
  profitHbar: string;
  probes: number;
};

function toLedger(income: bigint, costs: bigint, probes: number): Ledger {
  const profit = income - costs;
  return {
    incomeTinybars: income.toString(),
    costsTinybars: costs.toString(),
    profitTinybars: profit.toString(),
    incomeHbar: tinybarsToHbarString(income),
    costsHbar: tinybarsToHbarString(costs),
    profitHbar: tinybarsToHbarString(profit),
    probes,
  };
}

export async function readLedger(): Promise<Ledger> {
  try {
    const raw = JSON.parse(await readFile(LEDGER_FILE, "utf8")) as {
      incomeTinybars?: string;
      costsTinybars?: string;
      probes?: number;
    };
    return toLedger(
      BigInt(raw.incomeTinybars ?? "0"),
      BigInt(raw.costsTinybars ?? "0"),
      raw.probes ?? 0,
    );
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT") {
      return toLedger(0n, 0n, 0);
    }
    throw error;
  }
}

export async function recordProbe(incomeTinybars: bigint, costsTinybars: bigint): Promise<Ledger> {
  const current = await readLedger();
  const next = toLedger(
    BigInt(current.incomeTinybars) + incomeTinybars,
    BigInt(current.costsTinybars) + costsTinybars,
    current.probes + 1,
  );
  await mkdir(dirname(LEDGER_FILE), { recursive: true });
  await writeFile(LEDGER_FILE, `${JSON.stringify(next, null, 2)}\n`);
  return next;
}
