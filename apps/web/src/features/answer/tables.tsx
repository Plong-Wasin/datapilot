// A chart and a table of one result would show the same rows twice: the chart keeps them, as its
// own "show as table", and the table is not drawn.
import { type Element, isElement, type Props } from '@datapilot/answer-ui';
import { createContext, type ReactNode, useContext } from 'react';
import { type ResultData, WithResult } from './results';

export type Download = (
  resultId: string,
  data: ResultData,
  kind: 'table' | 'chart' | 'data',
) => ReactNode;

interface Tree {
  charted: Set<string>;
  tables: Map<string, Props<'DataTable'>[]>;
  /** The one component under which each result is downloaded: its chart, else its first table. */
  holders: Map<string, Element>;
}

function read(element: Element, found: Tree) {
  const { resultId, children } = element.props;
  if (element.typeName === 'Chart' && typeof resultId === 'string') {
    if (!found.charted.has(resultId)) found.holders.set(resultId, element);
    found.charted.add(resultId);
  }
  if (element.typeName === 'DataTable' && typeof resultId === 'string') {
    if (!found.holders.has(resultId)) found.holders.set(resultId, element);
    const same = found.tables.get(resultId) ?? [];
    found.tables.set(resultId, [...same, element.props as Props<'DataTable'>]);
  }
  if (Array.isArray(children))
    for (const child of children) if (isElement(child)) read(child, found);
  return found;
}

const nothing = (): Tree => ({ charted: new Set(), tables: new Map(), holders: new Map() });

const Context = createContext<Tree & { download?: Download }>(nothing());

export function TablesProvider({
  tree,
  download,
  children,
}: {
  tree: Element | null;
  download?: Download;
  children: ReactNode;
}) {
  const found = tree ? read(tree, nothing()) : nothing();
  return <Context value={{ ...found, download }}>{children}</Context>;
}

/** The download of this component's result, when it is the one that carries it. */
export function DownloadUnder({ element, data }: { element: Element; data: ResultData }) {
  const { holders, download } = useContext(Context);
  const resultId = element.props.resultId as string;
  if (!download || holders.get(resultId) !== element) return null;
  return download(resultId, data, element.typeName === 'Chart' ? 'chart' : 'table');
}

/** Downloads of the results that no chart or table shows: single numbers and findings. */
export function Unplaced({ ids }: { ids: string[] }) {
  const { holders, download } = useContext(Context);
  return ids
    .filter((id) => !holders.has(id))
    .map((id) => (
      <WithResult key={id} id={id}>
        {(data) => download?.(id, data, 'data')}
      </WithResult>
    ));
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
