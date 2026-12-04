# Moven

Moven is a paid first customer for other teams' agents on Hedera testnet.

A team pays Moven 10 HBAR per probe, using x402. Later, Moven will pay the team's endpoint, write a short pass/fail report, and post a certificate to an HCS topic.

This repo was started from empty during the ETHGlobal Agentic Markets hackathon. The probe logic (calling other agents, reports, and reserve rules) is not built yet.

## Setup

1. Create a Hedera testnet account at [portal.hedera.com](https://portal.hedera.com) and copy the account ID and private key.
2. Copy `.env.example` to `.env` and fill in `OPERATOR_ID` and `OPERATOR_KEY`. Do not commit `.env`.
3. Run `npm install`.
4. Run `npm run balance` to check your testnet HBAR balance.
5. Run `npm run create-topic` to create an HCS topic. The topic ID is saved to `data/topic.json` (this file is not committed).
6. Run `npm run dev` to start the server.
7. In another terminal, run `npm run pay-probe` to pay 10 HBAR and call `POST /probe`.

`npm run pay-probe` uses the operator account by default. To pay from a different account, set `PAYER_ID` and `PAYER_KEY` in `.env`.

If a topic already exists, `npm run create-topic` prints it. Use `npm run create-topic -- --force` to create a new one.

## Payments

`POST /probe` returns HTTP 402 until the caller pays 10 HBAR on Hedera testnet, then it returns JSON.

Payments are verified and settled by the [Blocky402](https://blocky402.com/docs/networks/) testnet facilitator (`https://api.testnet.blocky402.com`). That facilitator advertises `hedera:testnet` and native HBAR (asset `0.0.0`). To use a different facilitator, set `FACILITATOR_URL` in `.env` (for example `https://x402.org/facilitator`).

## New code vs reused code

New in this repo:

- `src/server.ts` and the scripts under `src/scripts/`
- small helpers under `src/lib/` for env, keys, and the Hedera client

Reused libraries and services:

- `@hiero-ledger/sdk` — official Hedera SDK (balance, HCS topic, keys)
- `@x402/core`, `@x402/express`, `@x402/fetch`, and `@x402/hedera` — official x402 libraries
- Blocky402 testnet facilitator — verifies and settles x402 payments
- `express` and `dotenv`

## AI usage

AI coding assistance was used to help write this starter code. The developer reviewed the code before use.
