import type { AccountId, Client } from "@hiero-ledger/sdk";
import {
  EST_FEES_HBAR,
  LOW_BALANCE_PRICE_HBAR,
  MAX_TARGET_PAY_HBAR,
  MIN_BALANCE_HBAR,
  PROBE_PRICE_HBAR,
  RESERVE_HBAR,
  hbarToTinybars,
  tinybarsToHbarString,
} from "./constants";
import { getHbarBalance } from "./hedera";

export type TreasuryState = {
  balanceTinybars: bigint;
  balanceHbar: string;
  priceHbar: number;
  priceTinybars: string;
  paused: boolean;
  reason?: string;
};

export async function getTreasuryState(client: Client, operatorId: AccountId): Promise<TreasuryState> {
  const hbars = await getHbarBalance(client, operatorId);
  const balanceTinybars = BigInt(hbars.toTinybars().toString());
  const priceHbar =
    balanceTinybars < hbarToTinybars(RESERVE_HBAR) ? LOW_BALANCE_PRICE_HBAR : PROBE_PRICE_HBAR;
  const priceTinybars = hbarToTinybars(priceHbar);
  const maxOutflow = hbarToTinybars(MAX_TARGET_PAY_HBAR) + hbarToTinybars(EST_FEES_HBAR);
  const projected = balanceTinybars + priceTinybars - maxOutflow;
  const paused = projected < hbarToTinybars(MIN_BALANCE_HBAR);

  return {
    balanceTinybars,
    balanceHbar: tinybarsToHbarString(balanceTinybars),
    priceHbar,
    priceTinybars: priceTinybars.toString(),
    paused,
    reason: paused
      ? `Paused: the next probe would leave the operator below ${MIN_BALANCE_HBAR} HBAR.`
      : undefined,
  };
}

export function hasMargin(ourPriceTinybars: bigint, targetPriceTinybars: bigint): boolean {
  return targetPriceTinybars + hbarToTinybars(EST_FEES_HBAR) < ourPriceTinybars;
}
