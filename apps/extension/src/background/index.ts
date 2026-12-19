import { requireBrowser } from '../shared/browser';
import { setupBackground } from './handoff';

const bg = setupBackground(requireBrowser());

// Exposed on the background global (reachable only by this extension's own code and its
// devtools) so end-to-end tests can drive the exact path a context-menu click takes.
(globalThis as unknown as { stegovault?: unknown }).stegovault = { open: bg.open };
