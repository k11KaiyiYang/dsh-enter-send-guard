/**
 * Host half of dsh-enter-send-guard.
 *
 * The entire feature is browser-side (client.js): it watches the composer's
 * Enter keydown and rewrites the gesture, shows an overlay hint, and adds a
 * configuration card to the Plugins page. Nothing is needed on the Host, so
 * this export only keeps the bundle row resolvable in the Cordis composition.
 */
export function apply() {}
