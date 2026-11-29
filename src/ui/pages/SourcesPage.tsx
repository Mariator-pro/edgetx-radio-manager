import { Button, Card, Chip, Input, Label, Link, TextField } from '@heroui/react';
import { useState } from 'react';
import { type Ask, Confirm } from '../components/Confirm.tsx';
import type { SourceCheckView, StateView } from '../../server/api.ts';
import { errorText, post } from '../api.ts';
import { date } from '../dates.ts';
import { usePrefs } from '../usePrefs.ts';

type Run = (fn: () => Promise<unknown>) => void;

function AddSource({ state, run, volume }: { state: StateView; run: Run; volume?: string }) {
  const { t } = usePrefs();
  const [repo, setRepo] = useState('');
  const [check, setCheck] = useState<SourceCheckView>();
  const [error, setError] = useState<unknown>();
  const [added, setAdded] = useState<string>();
  const checking = state.busy === 'source';

  const doCheck = async () => {
    setError(undefined);
    setAdded(undefined);
    setCheck(undefined);
    try {
      const found = await post<SourceCheckView>('/api/sources/check', { repo });
      setRepo(found.repo); // a pasted address shows as owner/name
      setCheck(found);
    } catch (e) {
      setError(e);
    }
  };

  return (
    <Card>
      <Card.Header>
        <Card.Title>{t.addSource}</Card.Title>
        <Card.Description>{t.addSourceText}</Card.Description>
      </Card.Header>
      <Card.Content className="flex flex-col gap-4">
        <form
          className="flex flex-wrap items-end gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            void doCheck();
          }}
        >
          <TextField className="min-w-64 flex-1" value={repo} onChange={setRepo} isRequired>
            <Label>{t.githubRepo}</Label>
            <Input variant="secondary" placeholder={t.repoPlaceholder} />
          </TextField>
          <Button type="submit" isDisabled={!repo.includes('/') || !!state.busy}>
            {checking ? t.checkingRepo : t.check}
          </Button>
        </form>
        {error !== undefined && (
          <p role="alert" className="m-0 text-sm text-danger">
            {errorText(t, error)}
          </p>
        )}
        {added && (
          <p role="status" className="m-0 text-sm text-success">
            {t.sourceAdded(added)}
          </p>
        )}
        {check && (
          <div className="flex flex-col gap-3 rounded-xl bg-surface-secondary p-4">
            <p className="m-0">{t.checkResult(check.name, check.tag, check.files)}</p>
            <div className="flex gap-2">
              <Button
                onPress={() =>
                  run(async () => {
                    await post('/api/sources/add', { ...check, volume });
                    setAdded(check.name);
                    setCheck(undefined);
                    setRepo('');
                  })
                }
              >
                {t.add}
              </Button>
              <Button variant="tertiary" onPress={() => setCheck(undefined)}>
                {t.cancel}
              </Button>
            </div>
          </div>
        )}
      </Card.Content>
    </Card>
  );
}

// Keyed by the saved folder, so the field shows it again once it changes (also through the folder dialog).
function LocalRepos({ state }: { state: StateView }) {
  const { t } = usePrefs();
  const [dir, setDir] = useState(state.localRepos ?? '');
  const [error, setError] = useState<unknown>();
  const found = state.sources.filter((s) => s.kind === 'project' && s.localDir).length;

  const save = async (path: string, body?: { dir: string }) => {
    setError(undefined);
    try {
      await post(path, body);
    } catch (e) {
      setError(e);
    }
  };

  return (
    <Card>
      <Card.Header>
        <Card.Title>{t.localRepos}</Card.Title>
        <Card.Description>{t.localReposText}</Card.Description>
      </Card.Header>
      <Card.Content className="flex flex-col gap-4">
        <form
          className="flex flex-wrap items-end gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            void save('/api/sources/local-repos', { dir });
          }}
        >
          <TextField className="min-w-64 flex-1" value={dir} onChange={setDir}>
            <Label>{t.folder}</Label>
            <Input variant="secondary" placeholder={t.folderPlaceholder} className="font-mono" />
          </TextField>
          {state.pickFolder && (
            <Button variant="outline" isDisabled={!!state.busy} onPress={() => void save('/api/sources/local-repos/pick')}>
              {t.chooseFolder}
            </Button>
          )}
          <Button type="submit" isDisabled={dir === (state.localRepos ?? '') || !!state.busy}>
            {t.save}
          </Button>
        </form>
        {error !== undefined ? (
          <p role="alert" className="m-0 text-sm text-danger">
            {errorText(t, error)}
          </p>
        ) : (
          state.localRepos && (
            <p role="status" className="m-0 text-sm text-muted">
              {t.localReposFound(found)}
            </p>
          )
        )}
      </Card.Content>
    </Card>
  );
}

export function SourcesPage({ state, run, volume }: { state: StateView; run: Run; volume?: string }) {
  const { t } = usePrefs();
  const [ask, setAsk] = useState<Ask>();
  return (
    <div className="flex flex-col gap-6">
      <h1 className="m-0 text-3xl font-bold tracking-tight">{t.sources}</h1>
      <Card>
        <Card.Content className="overflow-x-auto p-0">
          <table className="w-full min-w-[640px] border-collapse text-sm">
            <thead>
              <tr className="text-left text-xs text-muted">
                <th scope="col" className="px-5 py-2.5 font-medium">{t.colSource}</th>
                <th scope="col" className="px-2 py-2.5 font-medium">{t.colKind}</th>
                <th scope="col" className="px-2 py-2.5 font-medium">{t.colNewest}</th>
                <th scope="col" className="px-2 py-2.5 font-medium">{t.colMain}</th>
                <th scope="col" className="px-2 py-2.5 font-medium">{t.colLocal}</th>
                <th scope="col" className="px-5 py-2.5" />
              </tr>
            </thead>
            <tbody>
              {state.sources.map((s) => (
                <tr key={s.name} className="border-t border-separator">
                  <td className="px-5 py-3">
                    <div className="font-medium">{s.name}</div>
                    <Link className="text-xs" href={`https://github.com/${s.repo}`} target="_blank" rel="noreferrer">
                      {s.repo}
                      <Link.Icon />
                    </Link>
                  </td>
                  <td className="px-2 py-3">
                    <Chip size="sm" variant="soft">
                      {t.kinds[s.kind]}
                    </Chip>
                  </td>
                  <td className="px-2 py-3 text-xs">
                    {s.newest ? (
                      <>
                        <Link className="font-mono text-xs" href={`https://github.com/${s.repo}/releases/tag/${encodeURIComponent(s.newest.tag)}`} target="_blank" rel="noreferrer">
                          {s.newest.tag}
                          <Link.Icon />
                        </Link>{' '}
                        · <span className="tabular-nums">{date(s.newest.published, t.locale)}</span>
                      </>
                    ) : (
                      t.none
                    )}
                  </td>
                  <td className="px-2 py-3 font-mono text-xs">{s.main ?? '–'}</td>
                  <td className="px-2 py-3 font-mono text-xs" title={s.localDir}>
                    {s.local ?? '–'}
                  </td>
                  <td className="px-5 py-3 text-right">
                    {s.kind === 'project' && (
                      <Button
                        size="sm"
                        variant="danger-soft"
                        isDisabled={!!state.busy}
                        onPress={() =>
                          setAsk({
                            title: t.removeConfirm(s.name),
                            text: t.removeConfirmText,
                            confirm: t.remove,
                            then: () => run(() => post('/api/sources/remove', { name: s.name })),
                          })
                        }
                      >
                        {t.remove}
                      </Button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card.Content>
      </Card>
      <LocalRepos key={state.localRepos ?? ''} state={state} />
      <AddSource state={state} run={run} volume={volume} />
      {ask && <Confirm ask={ask} onClose={() => setAsk(undefined)} />}
    </div>
  );
}
