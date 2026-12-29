# SQL parser

An internal service that turns T-SQL text into the tree that Microsoft's ScriptDom reads, as JSON.
It holds no policy and no database. The SQL guard in `packages/connectors` decides what may run.

| Request                                            | Answer                              |
| -------------------------------------------------- | ----------------------------------- |
| `POST /parse`, the statement as `text/plain` UTF-8 | `{ tree, errors, batchSeparators }` |
| `GET /health`                                      | `ok`                                |

Each node of `tree` holds `$type`, its ScriptDom class name, and every property that is set. An
absent property is null, an empty list or false. `batchSeparators` counts `GO`, which the tree
does not show. An error at line 0 is a limit of this service: 400,000 bytes, 20,000 tokens,
60 nested parentheses or `CASE`, or a tree 600 nodes deep. Requests are never logged.

## Settings the server must share

The parser is `TSql160Parser` (SQL Server 2022) with quoted identifiers on. A connection that runs
checked text must first run `TSQL_SESSION_SETTINGS` from `@datapilot/connectors`.

## Development

The host needs no .NET.

```sh
# The service's own tests
docker build --target test apps/sql-parser

# A service for the guard tests, at TEST_SQL_PARSER_URL (default http://127.0.0.1:58080)
docker build -t datapilot-sql-parser apps/sql-parser
docker run -d -p 127.0.0.1:58080:8080 datapilot-sql-parser
```

The guard tests also use SQL Server, at `TEST_MSSQL_URL` (default: the `test` profile of
`compose.yaml`).
