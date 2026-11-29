import type { WeDataTransport } from "../core/transport.js";

/**
 * Shared context passed to modular WeData API clients.
 *
 * Each domain under `src/api/<domain>/` owns its TypeScript types,
 * query/codec helpers, and an API class accepting a `WeDataTransport`
 * instance so new WeData endpoints can be added without modifying core
 * transport or authentication code.
 */
export interface WeDataApiContext {
  readonly transport: WeDataTransport;
}
