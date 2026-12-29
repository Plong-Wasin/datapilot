// A chart and a table of one result would show the same rows twice: the chart keeps them, as its
// own "show as table", and the table is not drawn.
import { type Element, isElement, type Props } from '@datapilot/answer-ui';
import { createContext, type ReactNode, useContext } from 'react';
import type { ResultData } from './results';

interface Tree {
  charted: Set<string>;
  tables: Map<string, Props<'DataTable'>[]>;
}

function read(element: Element, found: Tree) {
  const { resultId, children } = element.props;
  if (element.typeName === 'Chart' && typeof resultId === 'string') found.charted.add(resultId);
  if (element.typeName === 'DataTable' && typeof resultId === 'string') {
    const same = found.tables.get(resultId) ?? [];
    found.tables.set(resultId, [...same, element.props as Props<'DataTable'>]);
  }
  if (Array.isArray(children))
    for (const child of children) if (isElement(child)) read(child, found);
  return found;
}

const Context = createContext<Tree>({ charted: new Set(), tables: new Map() });

export function TablesProvider({ tree, children }: { tree: Element | null; children: ReactNode }) {
  const empty: Tree = { charted: new Set(), tables: new Map() };
  return <Context value={tree ? read(tree, empty) : empty}>{children}</Context>;
}

/** Whether a table of this result is left to a chart. */
export const useTableOf = (resultId: string) => useContext(Context).charted.has(resultId);

/** The columns a chart's table takes over from the tables of its result, if there are any. */
export function useTableOfChart(resultId: string) {
  const tables = useContext(Context).tables.get(resultId);
  if (!tables) return undefined;
  return (data: ResultData) => {
    const found = new Map<string, string | undefined>();
    for (const table of tables) {
      const names = table.columns ?? data.columns.map((column) => column.name);
      names.forEach((name, at) => {
        if (data.columns.some((column) => column.name === name)) {
          found.set(name, table.labels?.[at] ?? found.get(name));
        }
      });
    }
    return [...found].map(([name, label]) => ({ name, label }));
  };
}
