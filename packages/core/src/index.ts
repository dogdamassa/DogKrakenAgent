export * from './types.js';
export { KrakenBridge, KrakenError, type KrakenBridgeOpts } from './kraken.js';
export { DogDataClient, type DogDataClientOpts } from './dogdata.js';
export { CouncilState } from './state.js';
export { AuditLogger } from './audit.js';

// DOG Lifecycle Dashboard (DCA + sleeves)
export * from './sleeve.js';
export * from './strategies.js';
export * from './config.js';
export * from './ledger.js';
export * from './pnl.js';
export {
  KrakenExecutor,
  type ExecuteBuyArgs,
  type ExecuteSellArgs,
  type ExecuteResult,
} from './kraken-executor.js';
export * from './council-store.js';
export * from './macro.js';
export * from './backtest.js';
export * from './arb.js';
export * from './arb-store.js';
export * from './prices.js';
export * from './dca-program.js';
