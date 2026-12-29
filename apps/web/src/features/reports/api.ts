import { conversationsApi, type Place } from '@/features/conversations/api';
import { ApiError, call } from '@/lib/api';

export type { Place };

const reports = (place: Place) => conversationsApi(place).reports;
const report = (place: Place, reportId: string) => reports(place)({ reportId });

export const listReports = (place: Place) => call(reports(place).get());
export const getReport = (place: Place, reportId: string) => call(report(place, reportId).get());
export const saveReport = (place: Place, runId: string, title: string) =>
  call(reports(place).post({ runId, title }));
export const renameReport = (place: Place, reportId: string, title: string) =>
  call(report(place, reportId).patch({ title }));
export const refreshReport = (place: Place, reportId: string) =>
  call(report(place, reportId).refresh.post());
export const deleteReport = (place: Place, reportId: string) =>
  call(report(place, reportId).delete());

export type ReportSummary = Awaited<ReturnType<typeof listReports>>[number];
export type Report = Awaited<ReturnType<typeof getReport>>;

const workspacePath = ({ organizationId, workspaceId }: Place) =>
  `/api/organizations/${organizationId}/workspaces/${workspaceId}`;

export const resultCsvPath = (place: Place, resultId: string) =>
  `${workspacePath(place)}/query-results/${resultId}/csv`;
export const reportCsvPath = (place: Place, reportId: string, resultId: string) =>
  `${workspacePath(place)}/reports/${reportId}/results/${resultId}/csv`;

/** The file of an export, fetched first so that a refusal is shown rather than saved. */
export async function downloadCsv(path: string): Promise<void> {
  let response: Response;
  try {
    response = await fetch(new URL(path, window.location.origin));
  } catch {
    throw new ApiError(0, 'network');
  }
  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as { error?: { code?: string } } | null;
    throw new ApiError(response.status, body?.error?.code ?? 'generic');
  }
  const named = /filename\*=UTF-8''([^;]+)/.exec(
    response.headers.get('content-disposition') ?? '',
  )?.[1];
  const url = URL.createObjectURL(await response.blob());
  const link = document.createElement('a');
  link.href = url;
  link.download = named ? decodeURIComponent(named) : 'export.csv';
  link.click();
  // Not at once: some browsers read the address after the click returns.
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
