import { createContext, type Dispatch, type SetStateAction } from 'react';
import { spacing } from './theme';
import type { Query } from './types';

/** The data of the screen around, for a part of it to load again. */
export const ScreenDataContext = createContext<Pick<Query<unknown>, 'refresh' | 'latest'> | undefined>(undefined);

export type SharedChoices = ReadonlyMap<string, string>;
export const ChoiceContext = createContext<readonly [SharedChoices, Dispatch<SetStateAction<SharedChoices>>] | undefined>(undefined);

/** Whether this tab holds an opening reply, and whether a form still needs it. */
export const TabVisitContext = createContext<{ snapshots: Set<() => boolean>; forms: Set<() => boolean> } | undefined>(undefined);

/** True inside a vertically scrolling parent, where a List must not virtualise. */
/** How far a list that reaches the bottom of the screen should pad its end. */
export const ListInsetContext = createContext(0);
export const InScrollContext = createContext(false);

/** Which row of a form's `rows` a box is in, such as "Product 2": part of its accessibility label. */
export const RowContext = createContext('');

/** Pull to refresh offered by a non-scrolling QueryScreen to the Lists inside it. */
export const RefreshContext = createContext<{ refreshing: boolean; onRefresh: () => void } | undefined>(undefined);

/** In a list item or a row, a button is as wide as what it says. */
export const SnugContext = createContext(false);

/** Inside a `hero`, on the theme's colour or on a picture: what is on it is drawn to read there. */
export const HeroContext = createContext<'fill' | 'picture' | undefined>(undefined);

/** A cell of a grid: a tile fills it, so that neighbours are equally tall. */
export const GridContext = createContext(false);

/** A part of the screen that can say where it is. */
export interface Placed {
  measureInWindow(found: (x: number, y: number, width: number, height: number) => void): void;
}

/** On an iPhone, a scrolling screen brings a tall box of text above the keyboard. Elsewhere there is none. */
export const RevealContext = createContext<((field: Placed) => () => void) | undefined>(undefined);

/** Scrolls by what the keyboard covers of the box, but not so far that its top leaves the page. */
export function reveal(field: Placed, page: Placed, keyboardTop: number, offset: number, scrollTo: (y: number) => void): void {
  page.measureInWindow((_x, pageTop) => {
    field.measureInWindow((_left, top, _width, height) => {
      const by = Math.min(top + height + spacing.md - keyboardTop, top - pageTop - spacing.md);
      if (by > 0) scrollTo(offset + by);
    });
  });
}
