/** The source of the message shape: `messages.th.ts` must hold exactly these keys. */
export const reportsEn = {
  title: 'Reports',
  help: 'Answers saved for everyone in this workspace.',
  empty: 'No report yet. Save an answer from a conversation.',
  emptyViewer: 'No report yet. An analyst or a workspace admin can save one from a conversation.',
  ask: 'Ask a question',
  back: 'All reports',
  savedBy: 'Saved by {name} on {date}',
  refreshedBy: 'Refreshed by {name} on {date}',
  someone: 'a former member',
  save: 'Save as report',
  name: 'Report title',
  shares:
    'Everyone in this workspace, including view-only members, can see and download this data.',
  saveConfirm: 'Save and share',
  saved: 'Saved. Colleagues can open it from Reports.',
  open: 'Open the report',
  downloadTable: 'Download this table (CSV, {rows})',
  downloadChart: 'Download this chart’s data (CSV, {rows})',
  downloadData: 'Download this data (CSV, {rows})',
  downloadCut: 'Download CSV (first {rows} only)',
  rows: { one: '{count} row', other: '{count} rows' },
  downloadRefused: {
    result:
      'Could not download. The result may have expired or your access changed. Reload this page.',
    report:
      'Could not download. The report may have been deleted or your access changed. Reload this page.',
  },
  dataAsOf: 'Data as of {date}',
  askSaver: 'For newer data, ask the person who saved this report.',
  refresh: 'Refresh rows',
  refreshing: 'Refreshing…',
  refreshHelp:
    'Gets the latest data using your access. Everyone who opens this report will see it in place of the old data.',
  rename: 'Rename',
  delete: 'Delete report',
  deleteConsequence:
    'Delete “{title}”? No one in this workspace will be able to open it, and it cannot be restored.',
  deleteConfirm: 'Delete for everyone',
  outdated: 'Data refreshed. The written summary is the old one and may not match the tables.',
  madeUp: 'Made-up sample data',
  sql: 'SQL behind this report',
  hidden: {
    title: 'The rows of this report are hidden.',
    removedTitle: 'This report can no longer show data',
    table_not_allowed:
      'A table this report uses is closed to questions. Ask a workspace admin to open it.',
    data_source_removed: 'Its data source was deleted. Ask the person who saved it.',
    data_source_changed:
      'Its data source now points to another database. Ask the question again and save a new report.',
  },
  badge: 'Rows hidden',
};

export type ReportMessages = typeof reportsEn;

export const reportErrorsEn = {
  RESULTS_UNREADABLE: 'The results of this answer can no longer be read. Ask the question again.',
  NOTHING_TO_SAVE: 'This answer shows no result that can be saved.',
  REPORT_HIDDEN: 'This report reads data that is no longer open, so it cannot be refreshed.',
  REPORT_MOVED: 'Someone else refreshed this report just now. Reload the page to see it.',
  REFRESH_FAILED:
    'Could not refresh. You are still seeing the old data. Try again or ask a workspace admin.',
};
