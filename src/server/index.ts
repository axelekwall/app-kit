/**
 * The app contract over HTTP, as far as `/auth` needs it: the Host check, the
 * frame policy, body limits and the order they go in (see `middleware.ts`).
 * Web APIs and Hono only, so it bundles into a Worker.
 */

export { hostnameOf, isAllowedHost, isLoopbackName, type HostPolicy } from "./host.ts"
export {
  bodyLimitOf,
  errorBody,
  frameAncestorsNone,
  hostCheck,
  withFrameAncestorsNone,
  type ErrorBody,
} from "./middleware.ts"
