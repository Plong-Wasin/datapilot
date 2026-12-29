# The SQL guard walks the syntax tree and refuses what it does not know

SQL is checked against an allow-list of node types, functions, operators and names, not a deny-list, so valid but unusual queries are sometimes refused. We accept that: a missed construct on a deny-list reads or changes customer data. The guard is one of two layers: queries are also refused while the database credential is able to write.

Each dialect is parsed by its own vendor's grammar: PostgreSQL's parser compiled to WebAssembly, and Microsoft's ScriptDom for T-SQL. ScriptDom needs .NET, so it runs as a small internal service, which is one more process to operate. We first tried a JavaScript parser and running SQL regenerated from its tree. It read `\'` as an escaped quote where SQL Server does not, so a harmless-looking literal became a query on a system table. For the same reason the text that was checked is the text that runs.
