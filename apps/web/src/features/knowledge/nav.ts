import type { ReactNode } from 'react';
import type { Place } from './api';

export type Target = {
  screen: 'list' | 'new' | 'item' | 'edit' | 'review';
  place: Place;
  itemId?: string;
  /** For `edit`, the version to start from. */
  versionId?: string;
  /** For `new`, the feedback on an answer that asked for it. */
  feedbackId?: string;
};

/** A row of a list, a button, or by default a link among text. */
export type LinkStyle = 'row' | 'primary' | 'outline';

/** Where the screens lead. The routes supply it, so that the screens need no router. */
export type Nav = {
  link: (to: Target, children: ReactNode, as?: LinkStyle) => ReactNode;
  go: (to: Target) => void;
};
