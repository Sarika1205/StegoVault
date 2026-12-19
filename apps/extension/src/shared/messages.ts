/** Runtime messages between extension pages and the background script. */

export type Mode = 'reveal' | 'hide';

/** What the context-menu click hands to the page it opens. Nothing secret. */
export interface Handoff {
  mode: Mode;
  srcUrl: string;
  pageUrl?: string;
}

export interface GetPendingRequest {
  type: 'sv:get-pending';
}

export type GetPendingResponse = { ok: true; handoff: Handoff | null } | { ok: false };

export function isGetPendingRequest(m: unknown): m is GetPendingRequest {
  return typeof m === 'object' && m !== null && (m as { type?: unknown }).type === 'sv:get-pending';
}

export const MENU_REVEAL = 'sv-reveal';
export const MENU_HIDE = 'sv-hide';

/** Query flag on pages opened from the context menu, so they know to ask for a handoff. */
export const FROM_MENU_PARAM = 'from';
export const FROM_MENU_VALUE = 'menu';
