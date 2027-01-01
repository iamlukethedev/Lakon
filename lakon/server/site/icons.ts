// The site's icons are the app's: one set of drawings, on a 24 grid with a line of 2.
import { ICONS, type IconName } from '../../../app/src/ui/icon-data.ts';
import { el, type Html } from './html.ts';

export { ICONS, type IconName };

export function icon(name: IconName): Html {
  if (!Object.hasOwn(ICONS, name)) throw new Error(`No icon ${String(name)}: use one of ${Object.keys(ICONS).join(', ')}`);
  return el(
    'svg',
    { class: 'icon', viewBox: '0 0 24 24', width: 20, height: 20, fill: 'none', stroke: 'currentColor', 'stroke-width': '2', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true', focusable: 'false' },
    ICONS[name].map((d) => el('path', { d })),
  );
}
