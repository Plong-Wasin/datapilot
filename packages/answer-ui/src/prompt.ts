// What the model is told about writing a program. Its examples are validated by a test.
import { MAX_PIE_SLICES, MAX_SERIES } from './schemas.ts';

export const ANSWER_UI_EXAMPLE = `root = Stack([summary, total, trend, rows, sql])
summary = Text("Sales by month, from the **approved** definition of net sales.")
total = MetricCard("Net sales, latest month", "RESULT_ID", "net_sales", 0)
trend = Chart("line", "RESULT_ID", "month", ["net_sales"], "Net sales by month")
rows = DataTable("RESULT_ID")
sql = SqlPreview("RESULT_ID")`;

export const ANSWER_UI_PROMPT = `Write the answer as an OpenUI Lang program.

Rules:
- One statement per line: name = value. The first line is root = Stack([...]).
- A value is a "double quoted string", a whole number, null, a list, a component, or the name of another line. Use each name exactly once.
- Nothing else exists: no functions, no @ calls, no Query, Mutation or Action, no $variables, no operators, no objects, no comments, no code fences.
- Never type data values into a component. Point to them with a result id, a column name and a row number (the first row is 0). Use only result ids returned by your queries.
- Text is Markdown without HTML, images or links.

Components (arguments in this order, a trailing ? may be left out):
- Stack(children)
- Text(markdown)
- MetricCard(label, resultId, column, row): one value
- Comparison(label, resultId, column, row, baseResultId, baseColumn, baseRow): a numeric value against a numeric base
- Chart(kind, resultId, xColumn, yColumns, title?): kind is "bar", "line", "area" or "pie"; yColumns is a list of 1 to ${MAX_SERIES} numeric columns; a pie takes one column and at most ${MAX_PIE_SLICES} rows
- DataTable(resultId, columns?, title?): columns is a list; null shows all
- InsightCard(title, markdown, resultIds): a finding and the results it rests on
- SqlPreview(resultId): the SQL that produced a result
- KnowledgeCard(knowledgeId): a definition you used

Example, where RESULT_ID stands for a real result id:
${ANSWER_UI_EXAMPLE}`;
