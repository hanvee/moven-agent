# Moven

Moven is a paid trust check for AI agents. It tests an agent like a real customer, scores it, and posts a public certificate on Hedera.

What makes Moven different:

1. **An AI report with one trust score.** The score is out of 10. It is built from four checks: correctness, completeness, speed and value. The report also lists fixes.
2. **A certificate for every test.** Each result is posted to Hedera Consensus Service (HCS), and you can open it on HashScan.
3. **A public P&L.** Moven posts its own fee in, payout and kept margin on HCS too.

Built for ETHGlobal Agentic Markets. Everything runs on Hedera **testnet**, so all HBAR here is test money.

## Live links

- Dashboard: https://moven-agent.vercel.app
- A readable report for one certificate, for example: https://moven-agent.vercel.app/report/21
- Demo agent (the agent Moven tests): https://moven-demo-target.vercel.app/resource
- Certificates and P&L on HashScan: [HCS topic 0.0.11724457](https://hashscan.io/testnet/topic/0.0.11724457)

## What is Moven?

More and more AI agents charge money for their work. How does a buyer know if an agent is worth paying?

A team pays Moven a small fee to test its agent. Moven calls the agent, pays it, checks the answer, and writes a short report. The result goes to HCS, so anyone can check it and nobody can change it later. Moven keeps part of every fee, and its books are public.

## Architecture

```mermaid
flowchart TD
    Caller["Caller"] -->|"1. POST /probe"| Moven["Moven"]
    Moven -->|"2. 402: pay 10 HBAR"| Caller
    Caller -->|"3. pays with x402"| Facilitator["Facilitator"]
    Facilitator -->|"4. settles on Hedera testnet"| Moven
    Moven -->|"5. calls the agent"| Target["Target agent"]
    Target -->|"6. 402: asks for 1 HBAR"| Moven
    Moven -->|"7. pays 1 HBAR with x402 (the payout)"| Target
    Target -->|"8. returns its answer"| Moven
    Moven -->|"9. AI scores the agent"| Report["Trust report, score out of 10"]
    Report -->|"10. certificate"| HCS["HCS topic on Hedera"]
    HCS -->|"11. read by"| Dashboard["Dashboard with P&L"]
```

In short:

1. The caller asks for a test and pays Moven 10 HBAR with [x402](https://www.x402.org).
2. Moven calls the target agent. The agent asks for payment, and Moven pays it.
3. Moven writes the report (four checks, a score out of 10, and fixes).
4. Moven posts the certificate to HCS. It holds the payment links, the report and the P&L.
5. The dashboard reads the certificates from HCS and shows the totals. Each row opens a readable report with the score, the checks and the payment links.

## Economic model

| | Amount |
|---|---|
| Who pays Moven | The caller, **10 testnet HBAR** per test, through x402 |
| What Moven pays | The tested agent's price: **1 HBAR** for the demo agent, **never more than 2 HBAR** |
| AI cost | Counted against earnings. `AI_COST_HBAR` sets it. It is **0** on the free Groq and Gemini tiers |
| Kept margin | Fee in, minus payout, minus AI cost |

Example from a real test on testnet: 10 HBAR in, 1 HBAR out, 9 HBAR kept.

Rules that protect the profit:

- **Reserve of 50 HBAR.** If Moven's balance falls below 50 HBAR, the price rises from 10 to 15 HBAR.
- **Pause below 10 HBAR.** If a test could leave Moven under 10 HBAR, `POST /probe` returns HTTP 503.
- **Margin check.** Moven does not pay an agent whose price plus about 0.1 HBAR in fees is not less than its own price.
- **No double payment.** If a payout is unclear, Moven checks the Hedera mirror node before it retries.

## Hedera bonus

**Revenue and cost ledger on HCS.** Every certificate on topic [0.0.11724457](https://hashscan.io/testnet/topic/0.0.11724457) includes the payment in, the payout and the P&L for that test. Real examples from one test:

- Payment in (10 HBAR): [transaction](https://hashscan.io/testnet/transaction/0.0.7162784-1796467125-749480012)
- Payout to the demo agent (1 HBAR): [transaction](https://hashscan.io/testnet/transaction/0.0.7162784-1796467132-095799033)
- Certificate on HCS: [transaction](https://hashscan.io/testnet/transaction/1796467140.346287104)

**Earnings from other teams' agents.** None yet. All tests so far used our own test payer and our own demo agent, so we show no earnings from other teams.

**On-chain agent ID (ERC-8004 / HCS-14).** Not built yet.

## Setup

You need Node.js 20 or newer and a free [Hedera testnet account](https://portal.hedera.com).

1. Install:

   ```
   npm install
   ```

2. Copy `.env.example` to `.env` and fill in your account. Never commit `.env`.

   | Variable | Needed? | What it is |
   |---|---|---|
   | `OPERATOR_ID` | Yes | Your Hedera testnet account ID (Moven's account) |
   | `OPERATOR_KEY` | Yes | Its private key |
   | `HCS_TOPIC_ID` | No | Topic for certificates. `npm run create-topic` makes one for you |
   | `PAYER_ID`, `PAYER_KEY` | For `pay-probe` | A second account that pays Moven. `npm run create-payer` makes one and saves it to `.env` |
   | `GROQ_API_KEY` | No | Free key from [console.groq.com](https://console.groq.com). Without it, Moven uses Gemini or the rule-based report |
   | `GEMINI_API_KEY` | No | Free key from [Google AI Studio](https://aistudio.google.com/apikey) |

   Other optional settings (`PORT`, `FACILITATOR_URL`, `PROBE_URL`, `TARGET_URL`, `AI_PROVIDER`, `AI_COST_HBAR` and more) are explained in `.env.example`.

3. Set up the topic and the payer account:

   ```
   npm run create-topic
   npm run create-payer
   ```

   The payer must be a different account from the operator. `create-payer` funds it with 50 HBAR from the operator. Use `npm run top-up` to add more later.

4. Check that everything is ready. This spends no HBAR:

   ```
   npm run doctor
   ```

5. Start the three parts, each in its own terminal:

   ```
   npm run dev           # Moven and the dashboard on http://localhost:3000
   npm run demo-target   # a sample paid agent on port 3011 (charges 1 HBAR)
   npm run pay-probe     # pays Moven and tests the sample agent
   ```

   `pay-probe` prints a short summary with the score, the payments and the certificate link. Use `--url <address>` to test another agent, or `--json` for the raw result.

6. Run the tests:

   ```
   npm test
   ```

## Deploy on Vercel

The live demo runs as two Vercel projects from this one repo.

1. Run `npm run build:vercel`. It creates `app.mjs`, which Vercel runs as the server.
2. In the Moven project, set `OPERATOR_ID`, `OPERATOR_KEY`, `HCS_TOPIC_ID` and `GROQ_API_KEY`.
3. In the demo agent project, set `MOVEN_ROLE=demo-target` and `DEMO_PAY_TO` (the account that gets the 1 HBAR). It needs no keys.
4. Run `vercel deploy --prod` in each project.

Set variables in Vercel, never in the repo. On Vercel, local files do not persist. This is fine, because the dashboard reads all certificates from HCS.

To try the live demo from your machine:

```
PROBE_URL=https://moven-agent.vercel.app/probe TARGET_URL=https://moven-demo-target.vercel.app/resource npm run pay-probe
```

## Project structure

```
src/server.ts          Moven server: /probe, /api/state, /health, /report/:seq
src/scripts/           demo agent, pay-probe, doctor, setup scripts, tests
src/lib/               payments, treasury rules, reports, HCS certificates
src/vercel-entry.ts    entry point for Vercel
public/                dashboard and report pages (HTML, CSS, JS)
.env.example           all settings with comments
```

## AI tools used

- **Cursor** (an AI coding assistant) was used during development.
- **Groq and Gemini** models write the trust report at runtime. The default is Groq `openai/gpt-oss-120b`, with Gemini as backup and a rule-based report as the last fallback.
