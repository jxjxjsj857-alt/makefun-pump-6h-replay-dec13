// Entry point for the pump.fun 6h paper replay bot. The strategy itself
// lives in strategy.ts; this file only wires it to the vendored SDK shim
// (vendor/makefun-bot.ts, a byte-identical copy of the kit's sdk/ts file).
import { runBot } from './vendor/makefun-bot.ts';
import { createStrategy, DEFAULT_PARAMS } from './strategy.ts';

await runBot(createStrategy(DEFAULT_PARAMS));
