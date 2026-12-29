import { type CsvFile, exportQueryResult, exportReportResult } from '@datapilot/core';
import { Elysia } from 'elysia';
import { type IdentityDeps, session } from '../../auth/plugin.ts';

/** The name twice: plain ASCII for old clients, and as written (RFC 6266), Thai included. */
function download({ filename, content }: CsvFile) {
  const ascii = filename.replace(/[^\x20-\x7e]/g, '_');
  const encoded = encodeURIComponent(filename).replace(
    /['()*]/g,
    (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return new Response(content, {
    headers: {
      'content-type': 'text/csv; charset=utf-8',
      'content-disposition': `attachment; filename="${ascii}"; filename*=UTF-8''${encoded}`,
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
    },
  });
}

export function exportRoutes(deps: IdentityDeps) {
  const { db } = deps;
  return new Elysia({ prefix: '/api/organizations/:organizationId/workspaces/:workspaceId' })
    .use(session(deps))
    .get('/query-results/:resultId/csv', async ({ actorFor, params }) =>
      download(
        await exportQueryResult(
          db,
          await actorFor(params.organizationId),
          params.workspaceId,
          params.resultId,
        ),
      ),
    )
    .get('/reports/:reportId/results/:resultId/csv', async ({ actorFor, params }) =>
      download(
        await exportReportResult(
          db,
          await actorFor(params.organizationId),
          params.workspaceId,
          params.reportId,
          params.resultId,
        ),
      ),
    );
}
