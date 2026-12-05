import { hbarToTinybars, tinybarsToHbarString } from "./constants";

export type ProbePnl = {
  feeInHbar: string;
  payoutHbar: string | null;
  aiCostHbar: string;
  aiCostNote: string;
  keptHbar: string | null;
};

export function aiCostNote(aiCostHbar: number): string {
  return aiCostHbar === 0 ? "Gemini free tier, no HBAR charged" : "Set by AI_COST_HBAR";
}

export function buildProbePnl(options: {
  feeInTinybars: bigint;
  payoutTinybars: bigint | null;
  aiCostHbar: number;
}): ProbePnl {
  const aiCostTinybars = hbarToTinybars(options.aiCostHbar);
  const payoutHbar =
    options.payoutTinybars === null ? null : tinybarsToHbarString(options.payoutTinybars);
  const keptHbar =
    options.payoutTinybars === null
      ? null
      : tinybarsToHbarString(options.feeInTinybars - options.payoutTinybars - aiCostTinybars);
  return {
    feeInHbar: tinybarsToHbarString(options.feeInTinybars),
    payoutHbar,
    aiCostHbar: tinybarsToHbarString(aiCostTinybars),
    aiCostNote: aiCostNote(options.aiCostHbar),
    keptHbar,
  };
}
