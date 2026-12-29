# DataPilot

An analytics workspace where people ask questions about their own databases in natural language, and answers rest on business knowledge that people approve.

## Tenancy

**Organization**:
The company or unit that owns everything in DataPilot. All data belongs to exactly one.
_Avoid_: Tenant, account, company

**Workspace**:
A team's area inside an organization, holding its data sources, knowledge and conversations.
_Avoid_: Project, team

**Member**:
A person who belongs to an organization. Access to a workspace is granted separately.
_Avoid_: Seat

**Invitation**:
A single-use offer to join an organization with a given role, meant for one email address.
_Avoid_: Invite (as a noun)

**Audit entry**:
A lasting record that an actor changed something: who, what and when, never the values.
_Avoid_: Log, history

**Actor**:
The person on whose behalf an action happens, together with their current roles. An agent run acts for its actor and can never do more than them.
_Avoid_: Caller, principal

## Data

**Data source**:
A connection to one customer database, belonging to one workspace.
_Avoid_: Connection, database (when the saved connection is meant)

**Customer database**:
The outside database a data source points to. DataPilot only reads it.
_Avoid_: Target, warehouse

**Connector**:
The part that knows how to talk to one kind of database.
_Avoid_: Driver, adapter

**Schema snapshot**:
The tables, columns and foreign keys found in a customer database at one moment.
_Avoid_: Metadata, catalog

**Schema sync**:
Reading the customer database to make a new schema snapshot.
_Avoid_: Refresh, import

**Allowed table**:
A table that a workspace admin opened for questions. A table that is not allowed is invisible to analysis.
_Avoid_: Enabled table, visible table

**Schema difference**:
What changed between one schema snapshot and the one before it.
_Avoid_: Diff, migration

**Model sharing**:
The choice, made for each data source, of what may reach a model provider: the schema only, or the schema and result rows.
_Avoid_: AI access, data policy

**Query execution**:
One attempt to run one statement against a data source, refused attempts included.
_Avoid_: Job, query run

**Query result**:
The rows a query execution returned, kept under an id that answers refer to.
_Avoid_: Dataset, output

## Models

**Model provider**:
A service that runs language models, such as Anthropic, OpenAI or a local Ollama server.
_Avoid_: LLM vendor, AI

**Provider connection**:
An organization's saved access to one model provider, with its key.
_Avoid_: Integration, API key (when the saved access is meant)

**Platform access**:
The operator's own access to a model provider, offered to every organization of the installation.
_Avoid_: Shared key, default provider

**Model choice**:
Which model does which kind of work in an organization or a workspace, and what takes over when it fails.
_Avoid_: Routing, model config

## Knowledge

**Knowledge item**:
One piece of business understanding, such as a term, a rule, a metric or a relationship, with a type and a scope.
_Avoid_: Document, fact, entry

**Knowledge version**:
The content of a knowledge item at one point. An approved version never changes.
_Avoid_: Revision, draft (as a noun for the content)

**Scope**:
Where a knowledge item applies: the whole organization, one workspace or one data source.
_Avoid_: Level

**Proposal**:
A suggested new knowledge item or new version, with evidence and confidence, waiting for a person's decision.
_Avoid_: Suggestion, recommendation

**Approve**:
A person's decision that a knowledge version is true and may be used in analysis. Only people approve.
_Avoid_: Verify, confirm, publish

**Send back**:
A person's decision that a waiting version is not right, with a note. Someone who may write can start again from it.
_Avoid_: Decline, return

**Reject**:
A person's decision that a waiting version is wrong. It ends there: nobody starts again from it.
_Avoid_: Decline, refuse

**Still right**:
A person's word that an approved item holds after its data source was pointed to another database, or after a column it names was removed. Until then answers do not use it.
_Avoid_: Re-approve, verify

**Deprecate**:
Marking an approved knowledge item as no longer true. It stays readable and is not used in analysis.
_Avoid_: Archive, retire, delete

**Discovery**:
A search by DataPilot through a data source's schema that ends in proposals.
_Avoid_: Scan, learning, training

**Override**:
What an approved item does to one with the same type and title in a wider scope: the narrower one is used.
_Avoid_: Shadow, replace

**Conflict**:
Two approved items that disagree and apply to the same data, or an item that disagrees with the database. A person settles it.
_Avoid_: Clash, duplicate

**Correction**:
A new version of a knowledge item written from an answer that used the item wrongly or had it wrong. It is approved like any other version.
_Avoid_: Fix, edit

**Origin**:
How a knowledge version came to exist: written by a person, inferred by AI, discovered in a database, or imported.
_Avoid_: Source (it reads as data source)

## Analysis

**Conversation**:
A thread of questions and answers between a member and the analyst agent in one workspace.
_Avoid_: Chat, session

**Example question**:
A question the start screen offers, built from the allowed tables without asking a model.
_Avoid_: Suggestion, suggested question

**Example**:
A question and its query that a person kept from a right answer. Once approved, later questions like it start from the query.
_Avoid_: Template, saved query

**Agent run**:
The work done to answer one message, from question to finished answer.
_Avoid_: Job, execution

**Run event**:
One recorded step of an agent run, in order.
_Avoid_: Log line

**Run attempt**:
One try at completing an agent run. A run taken up again after a failure gets a new attempt.
_Avoid_: Retry (as a noun)

**Answer**:
What an agent run shows the member: text and components that refer to query results and to the knowledge used.
_Avoid_: Response, output

**Answer feedback**:
What the member who asked says about an answer: right, or wrong and why. It approves nothing and changes no knowledge.
_Avoid_: Rating, vote, review

**Answer component**:
One approved building block of an answer, such as a chart or a table, that names a query result instead of holding its values.
_Avoid_: Widget, card

**Report**:
An answer that a member saved for their workspace, with a copy of the rows it shows. Everyone with a role in the workspace can read it.
_Avoid_: Dashboard, saved answer

**Refresh**:
Running the SQL of a report again and replacing its rows.
_Avoid_: Sync (that is for schemas), re-run

**Usage**:
How many tokens the models read and wrote, by month, model, workspace and member. A cost made from it is an estimate.
_Avoid_: Billing, consumption
