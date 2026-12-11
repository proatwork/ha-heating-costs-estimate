import type { StateResponse } from '../shared/api.js';

export interface ViewContext {
  state: StateResponse;
  /** Renders the view again: with `next` as the new state, or after a fresh GET api/state. */
  refresh(next?: StateResponse): Promise<void>;
}

/** Renders one view into `root`. `root` is a fresh element for each render. */
export type View = (root: HTMLElement, context: ViewContext) => void | Promise<void>;
