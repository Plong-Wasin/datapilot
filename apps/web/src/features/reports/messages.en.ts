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
    'Everyone with a role in this workspace, viewers included, will see the rows this answer shows.',
  saveConfirm: 'Save and share',
  saved: 'Saved as a report.',
  open: 'Open the report',
  download: 'Download CSV',
  downloadNumbered: 'Download CSV of result {number}',
  refresh: 'Refresh rows',
  refreshing: 'Refreshing…',
  refreshHelp: 'Runs the same SQL again as you. All results change together, or none.',
  rename: 'Rename',
  delete: 'Delete report',
  deleteConsequence:
    'The report and its saved rows are removed for everyone. This cannot be undone.',
  deleteConfirm: 'Delete for everyone',
  outdated:
    'The text in this answer was written about the data of {date}, when the report was saved. The rows were refreshed since, so it may no longer match them.',
  madeUp: 'Made-up sample data',
  sql: 'SQL behind this report',
  hidden: {
    title: 'The rows of this report are hidden.',
    table_not_allowed:
      'A table behind this report is not open for questions now. A workspace admin can allow it again.',
    data_source_removed: 'A data source behind this report was removed.',
    data_source_changed:
      'A data source behind this report points to another database now. Ask the question again and save a new report.',
  },
  badge: 'Rows hidden',
};

export type ReportMessages = typeof reportsEn;

export const reportErrorsEn = {
  RESULTS_UNREADABLE: 'The results of this answer can no longer be read. Ask the question again.',
  NOTHING_TO_SAVE: 'This answer shows no result that can be saved.',
  REPORT_HIDDEN: 'This report reads data that is no longer open, so it cannot be refreshed.',
  REPORT_MOVED: 'Someone else refreshed this report just now. Reload the page to see it.',
  REFRESH_FAILED: 'The queries did not all work, so the report keeps its old rows.',
};
