import type { ReactNode } from 'react';
import type { Place } from './api';

export type Target = {
  /** `tables` is a data source's table chooser, with its id as `itemId`. */
  screen: 'list' | 'new' | 'item' | 'edit' | 'review' | 'discovery' | 'tables' | 'models';
  place: Place;
  itemId?: string;
  /** For `item` and `edit` of the organization, the workspace it is read from. */
  within?: string;
  /** For `edit`, the version to start from. */
  versionId?: string;
  /** For `list`, the data source whose items wait for a check. */
  check?: string;
  /** For `new` and `edit`, the feedback on an answer that asked for it. */
  feedbackId?: string;
};

/** A row of a list, a button, or by default a link among text. */
export type LinkStyle = 'row' | 'primary' | 'outline';

/** Where the screens lead. The routes supply it, so that the screens need no router. */
export type Nav = {
  link: (to: Target, children: ReactNode, as?: LinkStyle) => ReactNode;
  go: (to: Target) => void;
};
