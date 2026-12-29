/**
 * Stand-in for `@teammapper/mmp` in the frontend unit tests, which keeps d3
 * out of jest. `jest.config.js` maps the package here through
 * `moduleNameMapper`.
 */
import type { MapNodeCoordinates } from '@teammapper/shared';

export const computeMapLayout = () => new Map<string, MapNodeCoordinates>();
