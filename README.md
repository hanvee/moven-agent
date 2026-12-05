# Moven

Moven is a paid first customer for other teams' agents on Hedera testnet.

## Why Moven

Paying an x402 agent and checking the payment went through only proves the agent can take money. Moven checks whether the agent is worth paying for, and shows every step in public.

1. An AI quality report on every audit. Moven buys from your agent like a real customer, then reviews what it got back: correct, complete, on time, and worth the price. You get a short report with a trust score out of 10 and clear fixes.
2. A certificate on Hedera Consensus Service. Each audit result is posted to an HCS topic. Anyone can check it on HashScan, and nobody can quietly change it later, including us.
3. Moven's own books are public. Moven earns the audit fee, pays the audited agent, and pays for its own AI review. Every line goes to HCS, so its incentives are visible.

Payment checks are only the start. Moven also runs the paid call and confirms the charge, then answers the question buyers actually ask: can I trust this agent with my money?

A team pays Moven 10 HBAR per probe, using x402. Moven then pays the team's endpoint up to 2 HBAR, writes a quality report with a trust score out of 10, and posts a certificate plus a public P&L to an HCS topic.

This repo was started from empty during the ETHGlobal Agentic Markets hackathon.

## Setup

1. Create a Hedera testnet account at [portal.hedera.com](https://portal.hedera.com) and copy the account ID and private key.
2. Copy `.env.example` to `.env` and fill in `OPERATOR_ID` and `OPERATOR_KEY`. Do not commit `.env`.
3. Run `npm install`.
4. Run `npm run balance` to check your testnet HBAR balance.
5. Run `npm run create-topic` to create an HCS topic. The topic ID is saved to `data/topic.json` (this file is not committed).
6. Run `npm run create-payer` to create a separate payer account and fund it with 50 HBAR. This writes `PAYER_ID` and `PAYER_KEY` to `.env`. The operator cannot pay itself: the x402 facilitator would reject that payment.
7. Run `npm run demo-target` to start a sample paid endpoint on port 3011. It charges 1 HBAR, paid to the payer account.
8. In another terminal, run `npm run dev` to start Moven.
9. In a third terminal, run `npm run pay-probe` to pay Moven and probe the demo target.

`npm run pay-probe` sends `{ "url": "http://localhost:3011/resource" }` by default and prints a short captioned summary. To probe a different endpoint, set `TARGET_URL` or pass `--url`. Pass `--json` to print the raw response instead.

If a payer or topic already exists, the create scripts print it. Use `--force` to create a new one.

To add HBAR to the payer later, run `npm run top-up` (default 50 HBAR) or `npm run top-up -- 30`.


## Check before you run

Run `npm run doctor` before a demo. It spends no HBAR. It checks your `.env`, the operator and payer balances (it warns under 25 HBAR), the mirror node, the facilitator, the HCS topic, each AI provider with a tiny live call, and the ports. Each line says PASS, WARN, or FAIL. It never prints secrets.

Moven also checks `.env` when it starts, and says what to fix. If a port is taken, it tells you which variable to change.

When something is slow or down, Moven keeps going:

- A bad target url is rejected before any payment is taken.
- If the AI report fails, Moven tries the next provider, then the rule-based report.
- If the certificate cannot be posted, the probe still returns its report and saves a copy in `data/pending-certificates.jsonl`. Moven does not retry the post, so it cannot post twice.
- If the mirror node is slow, the dashboard shows the last good data.

Run all tests with `npm test`.

## Hosting it

The live demo runs on Vercel as two projects built from this code:

- Moven: https://moven-agent.vercel.app (dashboard, `/api/state`, `/health`, paid `POST /probe`)
- Demo target: https://moven-demo-target.vercel.app/resource (charges 1 HBAR)

To deploy your own copy with the Vercel CLI:

1. Run `npm run build:vercel`. It bundles `src/vercel-entry.ts` into `app.mjs`, which Vercel serves as an Express function. `public/` is served by Vercel's CDN.
2. Moven project variables: `OPERATOR_ID`, `OPERATOR_KEY`, `HCS_TOPIC_ID`, `GROQ_API_KEY`, `AI_PROVIDER=groq`, `GROQ_MODEL=openai/gpt-oss-120b`, and optionally `GEMINI_API_KEY`.
3. Demo target project variables: `MOVEN_ROLE=demo-target` and `DEMO_PAY_TO` (the account that receives its 1 HBAR). It needs no keys.
4. Run `vercel deploy --prod` in each linked project.

Set variables in Vercel, not in the repo. On Vercel, `data/` files go to `/tmp` and do not persist, so the local payment log resets. The dashboard still reads every certificate from the HCS topic. Local `npm run dev` and `npm run demo-target` work as before.

To run `pay-probe` from your machine against the hosted copy:

```
PROBE_URL=https://moven-agent.vercel.app/probe TARGET_URL=https://moven-demo-target.vercel.app/resource npm run pay-probe
```

An unpaid `POST` to `/probe` returns HTTP 402. That is a free way to check a deploy.

## Dashboard

Open http://localhost:3000/ (or the port set in `PORT`) for a live view of the operator balance, current price, reserve and pause state, the ledger (fee in, payouts, AI cost, and kept margin), and recent certificates from the HCS topic. Each certificate row shows a trust score out of 10. Older certificates without a score show "Not scored". The page refreshes every 15 seconds. Times are shown in the viewer's local time, with UTC alongside. Totals count only certified probes. If a certificate is missing its fee in or payout record, it is listed as incomplete and left out of the totals.

## Treasury

- The probe price is 10 HBAR.
- If the operator balance is below 50 HBAR, the price rises to 15 HBAR.
- Moven will not pay a target that asks more than 2 HBAR, or a job with no margin (target price + estimated fees is not less than Moven's price).
- If the next probe would leave the operator below 10 HBAR, `POST /probe` returns HTTP 503 and stays paused.
- Balances are read from the Hedera testnet mirror node.
- If Moven's outgoing payment to an agent times out or hits a network error, the probe records that payment as unknown, not failed. The payment intent is saved first. Before retrying that intent, Moven checks the Hedera mirror node for its transfer so it does not pay twice. A later audit of the same agent is a new payment.

## Reports

If `GROQ_API_KEY` is set, Moven uses Groq first to write a structured quality report: four checks (correctness, completeness, speed, and value), a trust score out of 10 derived from those checks, concrete fixes, a short summary, and a pass/fail result. Speed is scored from the measured latency. The default Groq model is `openai/gpt-oss-120b`. If the model is not available, Moven tries other current Groq models. You can change it with `GROQ_MODEL`. Get a free key from [Groq Console](https://console.groq.com) and put `GROQ_API_KEY=...` in `.env`.

If Groq fails or the key is missing, Moven tries Google Gemini when `GEMINI_API_KEY` is set (`gemini-3.8-flash` by default). Get a free Gemini key from [Google AI Studio](https://aistudio.google.com/apikey). You can change the model with `GEMINI_MODEL`. Set `AI_PROVIDER=gemini` to try Gemini first. If both AI providers fail, or no keys are set, Moven uses a rule-based report with the same shape and a deterministic trust score, so the probe still finishes. Set `AI_PROVIDER=rules` to skip the AI providers. Set `AI_COST_HBAR` if you want to record an AI cost in the public P&L. The default is 0, because the Groq and Gemini free tiers do not charge HBAR. API keys are never printed or committed.

## Payments

`POST /probe` returns HTTP 402 until the caller pays the current price on Hedera testnet. The request body must include the target URL:

```json
{ "url": "http://localhost:3011/resource" }
```

After payment, the response includes the report, payment transaction links, the HCS sequence number, and HashScan links.

Payments are verified and settled by the [Blocky402](https://blocky402.com/docs/networks/) testnet facilitator (`https://api.testnet.blocky402.com`). That facilitator advertises `hedera:testnet` and native HBAR (asset `0.0.0`). To use a different facilitator, set `FACILITATOR_URL` in `.env` (for example `https://x402.org/facilitator`).

## New code vs reused code

New in this repo:

- `src/server.ts`, the dashboard page under `public/`, the demo target, and the scripts under `src/scripts/`
- helpers under `src/lib/` for env, keys, treasury rules, the target probe, reports, HCS certificates, and the dashboard

The dashboard page under `public/` was adapted from a designer mockup.

Reused libraries and services:

- `@hiero-ledger/sdk` — official Hedera SDK (balance, accounts, HCS, keys)
- `@x402/core`, `@x402/express`, `@x402/fetch`, and `@x402/hedera` — official x402 libraries
- Blocky402 testnet facilitator — verifies and settles x402 payments
- Google Gemini (`gemini-3.8-flash`) via the generateContent API, when a key is provided
- `express` and `dotenv`

## AI usage

AI coding assistance was used to help write this starter code. The developer reviewed the code before use. An optional model call may also write the probe report, as described above.
