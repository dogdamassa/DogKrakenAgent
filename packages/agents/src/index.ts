// Day 2: agents implementation lands here.
// Each agent (macro/micro/risk) exports a deliberate(state) -> Round JSON.
// Orchestrator (council.ts) sequences rounds + emits CouncilDecision.

export const PLACEHOLDER = 'agents-skeleton';

// DOG Lifecycle council (sleeve-aware, with rule-based mock fallback)
export {
  runDogCouncil,
  type DogCouncilOpts,
} from './dog-council.js';
export * from './dog-schemas.js';
export * as DogPrompts from './dog-prompts.js';
