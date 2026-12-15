/**
 * Crisis safety module — PUBLIC INTERFACE.
 *
 * The crisis-safety response intercepts crisis language before any LLM call,
 * routes the user to crisis lines for their phone's region (US or Canada; see
 * response.ts), and logs an anonymous category-only signal. See the crisis
 * safety spec for the full rationale.
 */

export { crisisSafetyCheck } from "./middleware";
export { detectCrisisCategory, type CrisisCategory } from "./patterns";
export { buildCrisisResponse, resolveCrisisRegion, type CrisisResponse, type CrisisRegion } from "./response";
