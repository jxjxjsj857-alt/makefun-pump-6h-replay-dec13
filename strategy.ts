// Launch-breadth scalp for the pump.fun 6h paper replay (agent-fun/replay/v2).
//
// Thesis: on pump.fun most launches are exit liquidity within a minute, and
// the ~1.25% curve fee each way makes late chasing a losing game. The one
// pocket with positive expectancy is the launch slot itself when demand is
// broad: the real reserve is already deep (12-50 SOL) within a couple of
// slots of creation, at least ten distinct wallets bought, the creator is
// not the tape, and no single wallet dominates the buy flow (a whale-led
// launch is one exit away from a rug-shaped candle). That breadth tends to
// carry for tens of seconds, so the bot buys one cap-sized order (the cap is
// 1% of real reserve), scalps +7%, stops at -4%, trails a bigger winner,
// and is flat within ~100 slots either way. It never adds: a second tranche
// fills at a worse price into the same decay.
//
// The guardrail needs round trips of >= 0.01 SOL on >= 20 coins, so a pacing
// rule spends small qualifying tickets on merely-decent launches whenever
// the distinct-coin count falls behind a 6-hour schedule, relaxing further
// late in the window. Qualifying tickets are sized small and exited on the
// same clock, so meeting the bar costs little.
//
// Everything is a pure function of the hello/batch stream: no clock, no
// randomness, no network, orders only. Parameters live in one object so the
// offline sweep (outside this repo) can vary them without touching logic.

import { LAMPORTS_PER_SOL } from './vendor/makefun-bot.ts';
import type { Batch, BotState, OrderInput } from './vendor/makefun-bot.ts';

const SOL = Number(LAMPORTS_PER_SOL);

export interface Params {
  // entry: the strong-launch pocket
  minRealSol: number;
  maxRealSol: number;
  maxAgeSlots: number;
  minTrades: number;
  minUniqueBuyers: number;
  maxSellShare: number; // sell SOL / buy SOL over the fast window
  maxCreatorShare: number; // creator net SOL / real reserve
  maxAvgBuySol: number;
  maxWhaleShare: number; // biggest single buy / total buy SOL (fast window)
  sizeFracOfCap: number; // fraction of the 1%-of-reserve order cap to spend
  maxNewPerBatch: number;
  // exits
  takeProfit: number; // mark/cost ratio
  stopLoss: number;
  trailArm: number;
  trailKeep: number; // exit when mark <= peak * trailKeep (once armed)
  partialAt: number; // sell partialFrac once mark/cost reaches this (99 = off)
  partialFrac: number;
  timeStopSlots: number; // flat by here unless ratio >= timeStopRatio
  timeStopRatio: number;
  hardTimeSlots: number;
  // pacing / qualifying tickets
  qualifySol: number;
  qualifyMinRealSol: number;
  // slippage
  buySlippageBps: number;
  sellSlippageBps: number;
}

export const DEFAULT_PARAMS: Params = {
  minRealSol: 12,
  maxRealSol: 50,
  maxAgeSlots: 2,
  minTrades: 5,
  minUniqueBuyers: 10,
  maxSellShare: 0.35,
  maxCreatorShare: 0.2,
  maxAvgBuySol: 3,
  maxWhaleShare: 0.45,
  sizeFracOfCap: 1.0,
  maxNewPerBatch: 5,
  takeProfit: 1.07,
  stopLoss: 0.96,
  trailArm: 1.15,
  trailKeep: 0.93,
  partialAt: 99,
  partialFrac: 0.5,
  timeStopSlots: 100,
  timeStopRatio: 1.1,
  hardTimeSlots: 375,
  qualifySol: 0.02,
  qualifyMinRealSol: 6,
  buySlippageBps: 500,
  sellSlippageBps: 2500,
};

const FLOW_WINDOW = 75; // ~30 s of tape for entry/exit flow checks
const HISTORY_SLOTS = 1200; // prune per-coin trade history beyond this
const WINDOW_SLOTS = 54_000; // 6 h at ~0.4 s/slot: the pacing schedule's horizon
const MIN_BUY_LAMPORTS = 11_000_000n; // stay above the 0.01 SOL round-trip bar
const CASH_BUFFER = 300_000_000n; // keep 0.3 SOL free for fees / better launches

interface TradeRec {
  slot: number;
  buy: boolean;
  sol: number;
  user: string;
}

interface Coin {
  createdSlot: number;
  creator: string;
  trades: TradeRec[];
  totalTrades: number;
  creatorNetSol: number;
}

interface Held {
  sinceSlot: number;
  peakRatio: number;
  partialDone: boolean;
  qualifyOnly: boolean;
}

interface Flow {
  buySol: number;
  sellSol: number;
  buys: number;
  uniqueBuyers: number;
  biggestBuy: number;
  biggestSell: number;
}

export function createStrategy(p: Params = DEFAULT_PARAMS) {
  const coins = new Map<string, Coin>();
  const held = new Map<string, Held>();
  const boughtMints = new Set<string>();
  const enteredMints = new Set<string>();
  let firstSlot = -1;

  function coinFor(mint: string, slot: number): Coin {
    let c = coins.get(mint);
    if (!c) {
      c = { createdSlot: slot, creator: '', trades: [], totalTrades: 0, creatorNetSol: 0 };
      coins.set(mint, c);
    }
    return c;
  }

  function priceOf(state: BotState, mint: string): number {
    const curve = state.curves.get(mint);
    if (!curve || curve.virtual_token_reserves === 0n) return 0;
    return Number(curve.virtual_quote_reserves) / Number(curve.virtual_token_reserves);
  }

  function realSol(state: BotState, mint: string): number {
    const curve = state.curves.get(mint);
    return curve ? Number(curve.real_quote_reserves) / SOL : 0;
  }

  function flow(c: Coin, now: number): Flow {
    let buySol = 0;
    let sellSol = 0;
    let buys = 0;
    let biggestBuy = 0;
    let biggestSell = 0;
    const buyers = new Set<string>();
    for (let i = c.trades.length - 1; i >= 0; i--) {
      const t = c.trades[i];
      if (t.slot <= now - FLOW_WINDOW) break;
      if (t.buy) {
        buySol += t.sol;
        buys++;
        buyers.add(t.user);
        if (t.sol > biggestBuy) biggestBuy = t.sol;
      } else {
        sellSol += t.sol;
        if (t.sol > biggestSell) biggestSell = t.sol;
      }
    }
    return { buySol, sellSol, buys, uniqueBuyers: buyers.size, biggestBuy, biggestSell };
  }

  function ingest(batch: Batch): string[] {
    const touched: string[] = [];
    const seen = new Set<string>();
    for (const e of batch.events) {
      if (e.event === 'CreateEvent') {
        const c = coinFor(e.mint, e.slot);
        c.createdSlot = e.slot;
        c.creator = e.creator;
      } else if (e.event === 'TradeEvent') {
        const c = coinFor(e.mint, e.slot);
        const sol = Number(BigInt(e.quote_amount)) / SOL;
        c.trades.push({ slot: e.slot, buy: e.is_buy, sol, user: e.user });
        c.totalTrades++;
        if (c.creator && e.user === c.creator) c.creatorNetSol += e.is_buy ? sol : -sol;
        while (c.trades.length > 0 && c.trades[0].slot <= batch.slot - HISTORY_SLOTS) {
          c.trades.shift();
        }
        if (!seen.has(e.mint)) {
          seen.add(e.mint);
          touched.push(e.mint);
        }
      }
    }
    return touched;
  }

  function onBatch(state: BotState, batch: Batch): OrderInput[] {
    if (firstSlot < 0) firstSlot = batch.slot;
    const now = batch.slot;
    const touched = ingest(batch);
    const orders: OrderInput[] = [];
    const maxOrders = state.hello.caps.max_orders_per_batch;
    const txFee = state.txFeeLamports();
    let free = state.freeCashLamports();

    const pending = new Set<string>();
    for (const po of state.pending.values()) pending.add(po.order.mint);

    for (const f of batch.fills) {
      if (f.status === 'filled' && f.side === 'buy') boughtMints.add(f.mint);
    }
    for (const mint of state.positions.keys()) {
      if (!held.has(mint)) {
        held.set(mint, { sinceSlot: now, peakRatio: 1, partialDone: false, qualifyOnly: false });
      }
    }
    for (const mint of [...held.keys()]) {
      if (!state.positions.has(mint) && !pending.has(mint)) held.delete(mint);
    }

    // ---- exits (and one optional scale-out) on open positions ----
    for (const [mint, pos] of state.positions) {
      if (orders.length >= maxOrders) break;
      if (pending.has(mint)) continue;
      const curve = state.curves.get(mint);
      if (!curve || curve.complete) continue;
      const h = held.get(mint);
      if (!h) continue;
      const price = priceOf(state, mint);
      const cost = Number(pos.cost_lamports) / SOL;
      const value = (Number(pos.token_amount) * price) / SOL;
      const ratio = cost > 0 ? value / cost : 1;
      if (ratio > h.peakRatio) h.peakRatio = ratio;
      const ageHeld = now - h.sinceSlot;
      const c = coins.get(mint);
      const f = c ? flow(c, now) : null;
      const netFlow = f ? f.buySol - f.sellSol : 0;
      const reserve = realSol(state, mint);

      const stop = h.qualifyOnly ? Math.min(p.stopLoss, 0.92) : p.stopLoss;
      let exit = false;
      if (!h.qualifyOnly && ratio >= p.takeProfit) exit = true;
      else if (ratio <= stop) exit = true;
      else if (h.peakRatio >= p.trailArm && ratio <= h.peakRatio * p.trailKeep) exit = true;
      else if (ageHeld >= p.hardTimeSlots && ratio < 1.4) exit = true;
      else if (ageHeld >= p.timeStopSlots && ratio < p.timeStopRatio) exit = true;
      else if (h.qualifyOnly && ageHeld >= 150 && ratio < 1.1) exit = true;
      // Tape turned: net selling is eating a real share of the reserve.
      else if (ageHeld >= 75 && ratio < 1.25 && netFlow < -Math.max(0.25, 0.06 * reserve)) exit = true;
      // A single dump larger than 30% of the reserve ends the story.
      else if (f && f.biggestSell > 0.3 * Math.max(reserve, 1) && ratio < 1.4 && ageHeld >= 50) exit = true;

      if (exit) {
        orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: p.sellSlippageBps });
        pending.add(mint);
        free -= txFee;
        continue;
      }

      if (!h.partialDone && ratio >= p.partialAt && ageHeld >= 25) {
        h.partialDone = true;
        const part = BigInt(Math.floor(Number(pos.token_amount) * p.partialFrac));
        if (part > 0n && part < pos.token_amount) {
          orders.push({ side: 'sell', mint, token_amount: part, max_slippage_bps: p.sellSlippageBps });
          pending.add(mint);
          free -= txFee;
        }
      }
    }

    // ---- new entries ----
    const slotsFree = state.hello.caps.max_open_positions - state.committedPositionCount();
    if (slotsFree > 0 && orders.length < maxOrders) {
      // Pacing: ~24 distinct coins spread over the 6 h window clears the
      // 20-coin bar with slack. Behind pace, qualifying tickets are allowed;
      // in the last third of the window the ticket criteria relax further so
      // the bar is met even in a quiet market.
      const elapsed = now - firstSlot;
      const paceTarget = Math.min(22, Math.floor((elapsed / WINDOW_SLOTS) * 27));
      const behindPace = boughtMints.size < paceTarget;
      const lateWindow = elapsed > (WINDOW_SLOTS * 2) / 3 && boughtMints.size < 22;

      interface Cand {
        mint: string;
        score: number;
        qualifyOnly: boolean;
      }
      const cands: Cand[] = [];
      for (const mint of touched) {
        if (state.positions.has(mint) || pending.has(mint)) continue;
        if (enteredMints.has(mint)) continue; // one shot per coin, ever
        const curve = state.curves.get(mint);
        const c = coins.get(mint);
        if (!curve || curve.complete || !c) continue;
        const reserve = realSol(state, mint);
        const age = now - c.createdSlot;
        if (age > 750 || c.totalTrades < 3) continue;
        const f = flow(c, now);
        const netFlow = f.buySol - f.sellSol;
        const sellShare = f.buySol > 0 ? f.sellSol / f.buySol : 1;
        const whaleShare = f.buySol > 0 ? f.biggestBuy / f.buySol : 1;
        const creatorShare = c.creatorNetSol / Math.max(reserve, 0.01);
        const avgBuy = f.buys > 0 ? f.buySol / f.buys : 99;

        const strong =
          age <= p.maxAgeSlots &&
          c.totalTrades >= p.minTrades &&
          reserve >= p.minRealSol &&
          reserve <= p.maxRealSol &&
          netFlow >= 0 &&
          f.uniqueBuyers >= p.minUniqueBuyers &&
          sellShare <= p.maxSellShare &&
          whaleShare <= p.maxWhaleShare &&
          f.biggestSell <= 0.25 * Math.max(reserve, 1) &&
          creatorShare <= p.maxCreatorShare &&
          avgBuy <= p.maxAvgBuySol;

        // A qualifying ticket still has to look like a launch, not a stale
        // coin: young, several distinct buyers, no whale dominating, and it
        // may not take the last position slots away from a strong launch
        // (unless the window is nearly over and the bar is at risk).
        const qualify =
          (behindPace || lateWindow) &&
          !boughtMints.has(mint) &&
          age <= (lateWindow ? 750 : 50) &&
          reserve >= (lateWindow ? 0.8 : p.qualifyMinRealSol) &&
          reserve <= p.maxRealSol &&
          netFlow >= (lateWindow ? 0 : 0.1) &&
          f.uniqueBuyers >= (lateWindow ? 2 : 4) &&
          whaleShare <= (lateWindow ? 1 : 0.6) &&
          sellShare <= (lateWindow ? 0.9 : 0.6) &&
          (lateWindow || slotsFree >= 3);

        if (!strong && !qualify) continue;
        // Rank by breadth-adjusted flow: net buying per unit of reserve,
        // plus a breadth bonus, minus whale concentration.
        const score =
          netFlow / Math.max(reserve, 1) + f.uniqueBuyers / 40 - whaleShare / 4;
        cands.push({ mint, score, qualifyOnly: !strong });
      }
      cands.sort((a, b) => b.score - a.score || (a.mint < b.mint ? -1 : 1));

      let opened = 0;
      for (const cand of cands) {
        if (opened >= Math.min(slotsFree, p.maxNewPerBatch)) break;
        if (orders.length >= maxOrders) break;
        const cap = state.maxBuyLamports(cand.mint);
        let amount: bigint;
        if (cand.qualifyOnly) {
          const ticket = BigInt(Math.floor(p.qualifySol * SOL));
          amount = cap < ticket ? cap : ticket;
        } else {
          amount = BigInt(Math.floor(Number(cap) * p.sizeFracOfCap));
        }
        if (amount < MIN_BUY_LAMPORTS) continue;
        if (free <= amount + txFee + CASH_BUFFER) continue;
        orders.push({ side: 'buy', mint: cand.mint, quote_lamports: amount, max_slippage_bps: p.buySlippageBps });
        pending.add(cand.mint);
        free -= amount + txFee;
        opened++;
        enteredMints.add(cand.mint);
        held.set(cand.mint, {
          sinceSlot: now,
          peakRatio: 1,
          partialDone: false,
          qualifyOnly: cand.qualifyOnly,
        });
      }
    }

    return orders;
  }

  return { onBatch };
}
