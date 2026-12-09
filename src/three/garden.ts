import { uniform } from 'three/tsl';

/**
 * The garden used to be procedural: palms, shrubs and an instanced lawn of up to 140k grass
 * blades. All of it was removed at the user's request (low-poly look, and the grass cost a lot
 * of GPU time). The lawn is now the terrain's own green ground (shell.ts); the only plants are
 * the scanned ones in the planters (s01 / s08 GLBs).
 */

/** Shared wind uniform (0..1), still set by the engine's time-of-day table. */
export const wind = uniform(1);
