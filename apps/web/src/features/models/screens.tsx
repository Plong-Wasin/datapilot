import { MODEL_PROVIDERS, MODEL_TASKS, type ModelProvider } from '@datapilot/contracts';
import { LoadFailure, Loading, NoPermission, Page, Section } from '@/components/ui/states';
import { fill, useI18n } from '@/i18n';
import { useLoad } from '@/lib/use-load';
import {
  type Access,
  accessValue,
  type Choice,
  currentModel,
  listConnections,
  organizationChoice,
  workspaceChoice,
} from './api';
import { ChoiceEditor } from './choice-editor';
import { Connections } from './connections';
import { CurrentChoice } from './current';
import { Sharing, type SourceLink } from './sharing';

type Words = ReturnType<typeof useI18n>['t']['models'];

function accessList(
  words: Words,
  connections: { id: string; name: string; provider: ModelProvider }[],
  platform: ModelProvider[],
): Access[] {
  const own = connections.map(({ id, name, provider }) => ({
    value: accessValue({ connectionId: id }),
    label: `${name} (${words.providers[provider]})`,
    provider,
    ref: { connectionId: id },
  }));
  const offered = MODEL_PROVIDERS.filter((provider) => platform.includes(provider)).map(
    (provider) => ({
      value: accessValue({ platform: provider }),
      label: fill(words.platform, { provider: words.providers[provider] }),
      provider,
      ref: { platform: provider },
    }),
  );
  return [...own, ...offered];
}

/** The organization's connections and its choice, for its owners and admins. */
export function OrganizationModels(props: {
  organizationId: string;
  admin: boolean;
  workspaces: { id: string; name: string }[];
  sourceLink: SourceLink;
}) {
  const { t } = useI18n();
  const words = t.models;
  const { organizationId } = props;
  const loaded = useLoad(`${organizationId}/${props.admin}`, async () => {
    if (!props.admin) return undefined;
    const [list, choice, workspaces] = await Promise.all([
      listConnections(organizationId),
      organizationChoice(organizationId),
      Promise.all(
        props.workspaces.map(async ({ id, name }) => ({
          name,
          choice: (await workspaceChoice(organizationId, id)).choice,
        })),
      ),
    ]);
    return { list, choice, workspaces };
  });

  if (!props.admin) return <NoPermission />;
  if (loaded.error) return <LoadFailure error={loaded.error} onRetry={loaded.reload} />;
  if (!loaded.data) return <Loading />;
  const { list, choice, workspaces } = loaded.data;

  /** Every task of every choice that names this connection. */
  const usesOf = (connectionId: string) => {
    const tasksIn = (found: Choice) =>
      [undefined, ...MODEL_TASKS].flatMap((task) => {
        const entries = task ? found.tasks[task] : found.default;
        const named = entries?.some(
          ({ connection }) => accessValue(connection) === accessValue({ connectionId }),
        );
        return named ? [words.tasks[task ?? 'default']] : [];
      });
    return [
      ...tasksIn(choice).map((task) => fill(words.connections.organizationUse, { task })),
      ...workspaces.flatMap((workspace) =>
        tasksIn(workspace.choice).map((task) =>
          fill(words.connections.workspaceUse, { workspace: workspace.name, task }),
        ),
      ),
    ];
  };

  return (
    <Page title={words.title} help={words.organizationHelp}>
      <Section title={words.connections.title}>
        <p className="max-w-prose text-muted-foreground">{words.connections.help}</p>
        {list.platform.length > 0 ? (
          <p>
            {fill(words.connections.offered, {
              providers: list.platform.map((each) => words.providers[each]).join(', '),
            })}
          </p>
        ) : null}
        <Connections
          organizationId={organizationId}
          connections={list.connections}
          suggested={list.suggestedModels}
          usesOf={usesOf}
          onChanged={loaded.reload}
        />
      </Section>
      <Section title={words.choice.organizationTitle}>
        <p className="text-muted-foreground">{words.choice.organizationHelp}</p>
        <ChoiceEditor
          scope={{ organizationId }}
          choice={choice}
          noAccess={words.choice.addAbove}
          access={accessList(words, list.connections, list.platform)}
          suggested={list.suggestedModels}
          onSaved={loaded.reload}
        />
      </Section>
      <Sharing
        organizationId={organizationId}
        workspaces={props.workspaces}
        sourceLink={props.sourceLink}
      />
    </Page>
  );
}

/** What answers in a workspace. Its managers also choose; everyone else only reads. */
export function WorkspaceModels(props: {
  organizationId: string;
  workspace: { id: string; name: string };
  manage: boolean;
  /** An owner or admin of the organization, who can add a connection. */
  organizationAdmin?: boolean;
  sourceLink: SourceLink;
}) {
  const { t } = useI18n();
  const words = t.models;
  const { organizationId, workspace, manage } = props;
  const loaded = useLoad(`${workspace.id}/${manage}`, async () => {
    const [current, own] = await Promise.all([
      currentModel(organizationId, workspace.id),
      manage ? workspaceChoice(organizationId, workspace.id) : undefined,
    ]);
    return { current, own };
  });

  if (loaded.error) return <LoadFailure error={loaded.error} onRetry={loaded.reload} />;
  if (!loaded.data) return <Loading />;
  const { current, own } = loaded.data;

  return (
    <Page title={words.title} help={words.workspaceHelp}>
      <Section title={words.current.title}>
        <CurrentChoice current={current} />
        {manage ? null : <p className="text-muted-foreground">{words.current.askAdmin}</p>}
      </Section>
      {own ? (
        <Section title={words.choice.workspaceTitle}>
          <p className="text-muted-foreground">{words.choice.workspaceHelp}</p>
          <ChoiceEditor
            scope={{ organizationId, workspaceId: workspace.id }}
            choice={own.choice}
            noAccess={
              props.organizationAdmin ? words.choice.addOnOrganization : words.choice.noAccess
            }
            access={accessList(words, own.connections, own.platform)}
            suggested={own.suggestedModels}
            onSaved={loaded.reload}
          />
        </Section>
      ) : null}
      <Sharing
        organizationId={organizationId}
        workspaces={[workspace]}
        sourceLink={props.sourceLink}
      />
    </Page>
  );
}
