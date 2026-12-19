/**
 * The StegoVault icon set. 24×24 grid, 1.5px stroke, round joins, drawn by
 * hand for this project. Decorative by default (aria-hidden); pass a `label`
 * when an icon carries meaning on its own.
 */
import type { JSX } from 'preact';

type IconName =
  | 'upload'
  | 'paste'
  | 'eye'
  | 'eyeOff'
  | 'lock'
  | 'key'
  | 'download'
  | 'copy'
  | 'alert'
  | 'check'
  | 'empty'
  | 'file'
  | 'mask'
  | 'image'
  | 'close'
  | 'arrow'
  | 'cross';

const PATHS: Record<IconName, JSX.Element> = {
  upload: (
    <>
      <path d="M12 15.5V4.5" />
      <path d="M7.5 9 12 4.5 16.5 9" />
      <path d="M4.5 14.5v4a1 1 0 0 0 1 1h13a1 1 0 0 0 1-1v-4" />
    </>
  ),
  paste: (
    <>
      <path d="M9 4.5H6.5a1 1 0 0 0-1 1v13a1 1 0 0 0 1 1h11a1 1 0 0 0 1-1v-13a1 1 0 0 0-1-1H15" />
      <rect x="9" y="3" width="6" height="3" rx=".5" />
      <path d="M9 11h6M9 14.5h4" />
    </>
  ),
  eye: (
    <>
      <path d="M2.5 12C5 7.5 8.3 5.5 12 5.5s7 2 9.5 6.5c-2.5 4.5-5.8 6.5-9.5 6.5S5 16.5 2.5 12Z" />
      <circle cx="12" cy="12" r="3" />
    </>
  ),
  eyeOff: (
    <>
      <path d="M2.5 12C5 7.5 8.3 5.5 12 5.5s7 2 9.5 6.5c-2.5 4.5-5.8 6.5-9.5 6.5S5 16.5 2.5 12Z" />
      <path d="M4 20 20 4" />
    </>
  ),
  lock: (
    <>
      <rect x="5" y="10.5" width="14" height="9.5" rx="1" />
      <path d="M8 10.5V8a4 4 0 0 1 8 0v2.5" />
      <path d="M12 14.2v2.3" />
    </>
  ),
  key: (
    <>
      <circle cx="8" cy="12" r="3.5" />
      <path d="M11.5 12h9M17.5 12v3M20.5 12v2.2" />
    </>
  ),
  download: (
    <>
      <path d="M12 4.5v11" />
      <path d="M7.5 11 12 15.5 16.5 11" />
      <path d="M4.5 19.5h15" />
    </>
  ),
  copy: (
    <>
      <rect x="8.5" y="8.5" width="11" height="11" rx="1" />
      <path d="M15.5 8.5v-3a1 1 0 0 0-1-1h-9a1 1 0 0 0-1 1v9a1 1 0 0 0 1 1h3" />
    </>
  ),
  alert: (
    <>
      <path d="M12 4 21 19.5H3L12 4Z" />
      <path d="M12 10v4.5" />
      <path d="M12 17.2v.1" />
    </>
  ),
  check: <path d="m5 12.5 4.5 4.5L19 7.5" />,
  empty: <rect x="5.5" y="5.5" width="13" height="13" rx="1" />,
  cross: <path d="m7 7 10 10M17 7 7 17" />,
  file: (
    <>
      <path d="M6.5 3.5h7l4 4v12a1 1 0 0 1-1 1h-10a1 1 0 0 1-1-1v-15a1 1 0 0 1 1-1Z" />
      <path d="M13.5 3.5v4h4" />
    </>
  ),
  mask: (
    <>
      <path d="M3 8.5c3-1.4 6-1.4 9 0 3-1.4 6-1.4 9 0-.2 4.7-2.3 7.5-5 7.5-1.8 0-3-1.2-4-3-1 1.8-2.2 3-4 3-2.7 0-4.8-2.8-5-7.5Z" />
      <path d="M6.5 11c.8-.6 1.8-.6 2.6 0M14.9 11c.8-.6 1.8-.6 2.6 0" />
    </>
  ),
  image: (
    <>
      <rect x="3.5" y="4.5" width="17" height="15" rx="1" />
      <path d="m3.5 16 5-5 4 4 2.5-2.5 5.5 5.5" />
      <circle cx="15.5" cy="9" r="1.5" />
    </>
  ),
  close: <path d="m6.5 6.5 11 11M17.5 6.5l-11 11" />,
  arrow: <path d="M4.5 12h15M14 6.5l5.5 5.5-5.5 5.5" />,
};

export function Icon({
  name,
  label,
  size = 20,
  class: cls,
}: {
  name: IconName;
  label?: string;
  size?: number;
  class?: string;
}) {
  return (
    <svg
      class={`icon${cls ? ` ${cls}` : ''}`}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="1.5"
      stroke-linecap="round"
      stroke-linejoin="round"
      focusable="false"
      {...(label ? { role: 'img', 'aria-label': label } : { 'aria-hidden': 'true' })}
    >
      {PATHS[name]}
    </svg>
  );
}

/**
 * The mark (docs/brand/logo.svg): an image frame with a horizon line and one
 * hidden pixel in signal green. Frame and line use currentColor.
 */
export function Logo({ size = 40, title }: { size?: number; title?: string }) {
  return (
    <svg
      class="logo"
      width={size}
      height={size}
      viewBox="0 0 32 32"
      focusable="false"
      {...(title ? { role: 'img', 'aria-label': title } : { 'aria-hidden': 'true' })}
    >
      <rect
        x="3"
        y="3"
        width="26"
        height="26"
        rx="3"
        fill="none"
        stroke="currentColor"
        stroke-width="2.5"
      />
      <path
        d="M3 22l8-7 6 5 4-3 8 6"
        fill="none"
        stroke="currentColor"
        stroke-width="2.5"
        stroke-linejoin="round"
        stroke-linecap="round"
      />
      <rect class="logo-pixel" x="20" y="8" width="5" height="5" />
    </svg>
  );
}
