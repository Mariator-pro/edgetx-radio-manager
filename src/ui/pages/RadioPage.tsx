import { Alert, Button, Card, Chip, CloseButton, Description, Dropdown, Header, Label, ListBox, Select, Spinner, Switch, ToggleButton, ToggleButtonGroup, Tooltip } from '@heroui/react';
import { EditRadio } from '../components/EditRadio.tsx';
import { Fragment, type ReactNode, useEffect, useState } from 'react';
import type { ProgressEvent, RadioSourceView, RadioView, ReleaseChoicesView, VoiceView } from '../../server/api.ts';
import { errorText, get, post } from '../api.ts';
import { date } from '../dates.ts';
import { ArrowIcon, CheckIcon, ChevronIcon, WarningIcon } from '../components/icons.tsx';
import { backupLabel, isNewer, languageName } from '../format.ts';
import type { Texts } from '../texts.ts';
import { usePrefs } from '../usePrefs.ts';

type Run = (fn: () => Promise<unknown>) => void;

// The release a project gets on this radio: the newest one, or one kept until chosen otherwise. Opening the menu loads
// the releases the app knows; "Show all versions" adds the ones on GitHub. One not downloaded is loaded when chosen.
function VersionMenu({ radio, s, run }: { radio: RadioView; s: RadioSourceView; run: Run }) {
  const { t } = usePrefs();
  const [list, setList] = useState<ReleaseChoicesView>();
  const [failed, setFailed] = useState<string>();
  const load = (all: boolean) => {
    setFailed(undefined);
    const q = new URLSearchParams({ volume: radio.volume, source: s.name, ...(all ? { all: '1' } : {}) });
    get<ReleaseChoicesView>(`/api/radio/versions?${q}`).then(setList, (e) => setFailed(errorText(t, e)));
  };
  const choose = (key: string) => {
    if (key === 'more') return load(true);
    const version = key === 'newest' ? null : key.slice(2);
    if (version === (s.kept ?? null)) return;
    run(() => post('/api/radio/selection', { volume: radio.volume, source: s.name, version }));
  };
  const newest = s.kept ? s.newest : s.available;
  const installed = s.installed;
  return (
    <Dropdown onOpenChange={(open) => open && load(false)}>
      <Button size="sm" variant="ghost" isIconOnly aria-label={t.chooseVersion(s.name)} isDisabled={!s.on || s.reading}>
        <ChevronIcon size={14} />
      </Button>
      <Dropdown.Popover placement="bottom start" className="min-w-72">
        {/* one scroll area of about the short list's height, so the menu keeps its size and place when all versions
            come in; the scrollbar gets its own room instead of covering the text */}
        <Dropdown.Menu
          className="max-h-80 [scrollbar-gutter:stable]"
          aria-label={t.chooseVersion(s.name)}
          selectionMode="single"
          selectedKeys={new Set([s.kept ? `v:${s.kept}` : 'newest'])}
          onAction={(k) => choose(String(k))}
        >
          <Dropdown.Item id="newest" textValue={t.newestVersion}>
            <Dropdown.ItemIndicator />
            <div className="flex flex-col">
              <Label>{t.newestVersion}</Label>
              {newest && <Description>{t.newestVersionHint(newest)}</Description>}
            </div>
          </Dropdown.Item>
          <Dropdown.Section>
            <Header>{t.keepVersion}</Header>
            {(list?.versions ?? []).map((v) => (
              <Dropdown.Item key={v.tag} id={`v:${v.tag}`} textValue={v.tag}>
                <Dropdown.ItemIndicator />
                <span className="w-20 font-mono text-xs">{v.tag}</span>
                <span className="flex-1 text-xs text-muted">{date(v.published, t.locale)}</span>
                <span className="text-xs text-muted">{v.tag === installed ? t.versionOnCard : ''}</span>
              </Dropdown.Item>
            ))}
            {!list && !failed && (
              <Dropdown.Item id="loading" textValue={t.loadingVersions} isDisabled>
                <Spinner size="sm" />
                <span className="text-xs text-muted">{t.loadingVersions}</span>
              </Dropdown.Item>
            )}
            {failed ? (
              <Dropdown.Item id="failed" textValue={failed} isDisabled>
                <span className="text-xs text-danger">{failed}</span>
              </Dropdown.Item>
            ) : null}
          </Dropdown.Section>
          {list?.more ? (
            <Dropdown.Item id="more" textValue={t.allVersions} shouldCloseOnSelect={false}>
              <span className="text-sm text-accent">{t.allVersions}</span>
            </Dropdown.Item>
          ) : null}
        </Dropdown.Menu>
      </Dropdown.Popover>
    </Dropdown>
  );
}

function Versions({ radio, s, run }: { radio: RadioView; s: RadioSourceView; run: Run }) {
  const { t } = usePrefs();
  const [open, setOpen] = useState(false);
  if (s.checking) {
    return (
      <span className="flex items-center gap-1.5 text-xs text-muted">
        <Spinner size="sm" />
        {t.initializing}
      </span>
    );
  }
  const changes = s.on && s.available && s.available !== s.installed;
  const missing = s.missing ?? [];
  const changed = s.changed ?? [];
  const custom = missing.length + changed.length > 0;
  return (
    <div className="flex flex-wrap items-center gap-1.5 font-mono text-xs">
      <span className="rounded-md bg-surface-secondary px-2 py-0.5 whitespace-nowrap text-muted">{s.installed ?? t.notInstalled}</span>
      {custom && (
        <Tooltip delay={200}>
          <Tooltip.Trigger className="inline-flex">
            <button
              type="button"
              aria-expanded={open}
              aria-label={t.showCustom(s.name)}
              onClick={() => setOpen(!open)}
              className="rounded-md bg-warning-soft px-2 py-0.5 whitespace-nowrap text-warning-soft-foreground hover:underline"
            >
              {t.custom}
            </button>
          </Tooltip.Trigger>
          <Tooltip.Content showArrow>
            <Tooltip.Arrow />
            <span className="text-sm">{t.customTip}</span>
          </Tooltip.Content>
        </Tooltip>
      )}
      {changes && (
        <>
          <ArrowIcon size={14} className="text-warning" />
          <span className="rounded-md bg-warning-soft px-2 py-0.5 text-warning-soft-foreground">{s.available}</span>
        </>
      )}
      {s.kept && (
        <Tooltip delay={200}>
          <Tooltip.Trigger className="inline-flex font-sans text-muted">{t.kept}</Tooltip.Trigger>
          <Tooltip.Content showArrow>
            <Tooltip.Arrow />
            <span className="text-sm">{t.keptTip(s.kept, s.newest)}</span>
          </Tooltip.Content>
        </Tooltip>
      )}
      {s.kind === 'project' && s.origin === 'release' && s.hasRelease && !s.removed && <VersionMenu radio={radio} s={s} run={run} />}
      {!changes && s.voicesChanged && (
        <span className="rounded-md bg-warning-soft px-2 py-0.5 text-warning-soft-foreground">{t.voicesChanged}</span>
      )}
      {!s.on && s.installed && <span className="text-muted">{t.removedNext}</span>}
      {custom && open && (
        <div className="flex basis-full flex-col gap-1 pt-1 font-sans">
          {[
            [t.missingFiles(missing.length), missing],
            [t.changedFiles(changed.length), changed],
          ].map(([title, files]) =>
            files.length > 0 ? (
              <div key={title as string}>
                <span className="font-medium">{title as string}</span>
                <ul className="m-0 max-h-40 list-none overflow-y-auto p-0 font-mono text-muted">
                  {(files as string[]).map((f) => (
                    <li key={f}>{f}</li>
                  ))}
                </ul>
              </div>
            ) : null,
          )}
          <span className="text-muted">{t.customHint}</span>
        </div>
      )}
    </div>
  );
}

function originLabel(origin: RadioSourceView['origin'], t: Texts): string {
  return { release: t.tagRelease, main: t.tagMain, local: t.tagLocal }[origin];
}

// rows with a pending update carry a stripe on the left, in the colour of the update tags
const STRIPE = 'shadow-[inset_3px_0_0_var(--warning)]';

function SourceRow({ radio, s, run, pending }: { radio: RadioView; s: RadioSourceView; run: Run; pending: boolean }) {
  const { t } = usePrefs();
  const origins = (
    [
      ['release', s.hasRelease, t.tagRelease],
      ['main', s.hasMain, t.tagMain],
      ['local', s.hasLocal, t.tagLocal],
    ] as const
  ).filter(([id, has]) => has || id === s.origin || (id === 'main' && !s.releaseOnly)); // main is fetched when chosen
  const set = (change: { on?: boolean; origin?: string }) =>
    run(() => post('/api/radio/selection', { volume: radio.volume, source: s.name, ...change }));
  return (
    <tr id={`source-${s.name}`} className="scroll-mt-4 border-t border-separator">
      <td className={`px-5 py-2.5 ${pending ? STRIPE : ''}`}>
        <span className={`font-semibold ${s.on ? '' : 'text-muted'}`}>{s.name}</span>
        <div className="text-xs text-muted">{s.removed ? t.noLongerSource : s.repo}</div>
      </td>
      <td className="px-3 py-2.5">
        {s.kind === 'project' && !s.removed && origins.length > 1 ? (
          <ToggleButtonGroup
            aria-label={t.originOf(s.name)}
            isDisabled={!s.on || s.reading}
            selectionMode="single"
            disallowEmptySelection
            selectedKeys={new Set([s.origin])}
            onSelectionChange={(keys) => {
              const origin = [...keys][0];
              if (origin && origin !== s.origin) set({ origin: String(origin) });
            }}
          >
            {origins.map(([id, , label]) => (
              <ToggleButton key={id} id={id}>
                {label}
              </ToggleButton>
            ))}
          </ToggleButtonGroup>
        ) : (
          <Chip size="sm" variant="soft">
            {s.fixed ? `${originLabel(s.origin, t)} · ${t.tagRequired}` : originLabel(s.origin, t)}
          </Chip>
        )}
      </td>
      <td className="px-3 py-2.5">
        <Versions radio={radio} s={s} run={run} />
      </td>
      <td className="px-5 py-2.5">
        <div className="flex justify-end">
          {!s.checking && !s.removed && (
            <Switch aria-label={t.onThisRadio(s.name)} isSelected={s.on} isDisabled={s.fixed || s.reading} onChange={(on) => set({ on })}>
              <Switch.Content>
                <Switch.Control>
                  <Switch.Thumb />
                </Switch.Control>
              </Switch.Content>
            </Switch>
          )}
        </div>
      </td>
    </tr>
  );
}

// The state of a card in "What's next", the same marks on all three: up to date, update ready, something to do, or nothing to say yet.
type StepState = 'done' | 'update' | 'action' | 'idle';
const MARKS: Record<StepState, { circle: string; icon: ReactNode }> = {
  done: { circle: 'bg-success-soft text-success-soft-foreground', icon: <CheckIcon size={13} /> },
  update: { circle: 'bg-accent-soft text-accent-soft-foreground', icon: <ArrowIcon size={13} /> },
  action: { circle: 'bg-warning-soft text-warning-soft-foreground', icon: <WarningIcon size={13} /> },
  idle: { circle: 'bg-surface-secondary text-muted', icon: <span className="size-1.5 rounded-full bg-current" /> },
};

function Step(props: { state: StepState; primary?: boolean; title: string; tag?: ReactNode; children: ReactNode; action: ReactNode }) {
  const { state, primary, title, tag, children, action } = props;
  const { circle, icon } = MARKS[state];
  return (
    <Card className={primary ? 'border-2 border-accent shadow-none' : undefined}>
      <Card.Content className="flex h-full flex-col gap-3.5">
        <div className="flex items-center justify-between gap-2">
          <span className="flex items-center gap-2 font-semibold">
            <span className={`inline-flex size-[22px] items-center justify-center rounded-full text-xs font-semibold ${circle}`}>
              {icon}
            </span>
            {title}
          </span>
          {tag}
        </div>
        {children}
        <div className="mt-auto flex flex-col">{action}</div>
      </Card.Content>
    </Card>
  );
}

// The voices of the sound packs, right below the sounds source in the table: one small field per language.
function SoundsRow({ radio, run, pending }: { radio: RadioView; run: Run; pending: boolean }) {
  const { t } = usePrefs();
  const [voices, setVoices] = useState<VoiceView[]>([]);
  useEffect(() => {
    get<VoiceView[]>('/api/voices').then(setVoices, () => {});
  }, []);
  const save = (sounds: string[]) => run(() => post('/api/radio/sounds', { volume: radio.volume, sounds }));
  const name = (code: string) => languageName(code, t.locale);
  const used = radio.sounds.map((id) => voices.find((v) => v.id === id)?.language ?? id.split(/[_-]/)[0]!);
  const addable = [...new Set(voices.map((v) => v.language))].filter((l) => !used.includes(l));
  return (
    <tr>
      <td colSpan={4} className={`px-5 pt-0.5 pb-3 ${pending ? STRIPE : ''}`}>
        <div role="group" aria-label={t.sounds} className="flex flex-wrap items-center gap-x-4 gap-y-2">
          {radio.language && <span className="basis-full text-xs text-muted">{t.ttsLanguage(name(radio.language))}</span>}
          {radio.sounds.length === 0 && <span className="basis-full text-xs text-muted">{t.noSounds}</span>}
          {radio.sounds.map((id, i) => {
            const lang = used[i]!;
            const options = voices.filter((v) => v.language === lang);
            return (
              <div key={id} className="flex items-center gap-1.5">
                <span className="text-sm font-medium">{name(lang)}</span>
                {options.length > 1 && (
                  <Select
                    variant="secondary"
                    className="w-36"
                    selectedKey={id}
                    aria-label={t.voiceFor(name(lang))}
                    onSelectionChange={(key) => key !== null && save(radio.sounds.map((x) => (x === id ? String(key) : x)))}
                  >
                    <Select.Trigger>
                      <Select.Value />
                      <Select.Indicator />
                    </Select.Trigger>
                    <Select.Popover className="field-list">
                      <ListBox>
                        {options.map((v) => (
                          <ListBox.Item key={v.id} id={v.id} textValue={v.label}>
                            {v.label}
                            <ListBox.ItemIndicator />
                          </ListBox.Item>
                        ))}
                      </ListBox>
                    </Select.Popover>
                  </Select>
                )}
                <CloseButton aria-label={t.removeLanguage(name(lang))} onPress={() => save(radio.sounds.filter((x) => x !== id))} />
              </div>
            );
          })}
          {addable.length > 0 && (
            <Select
              variant="secondary"
              className="w-48"
              selectedKey={null}
              placeholder={t.addLanguage}
              aria-label={t.addLanguage}
              onSelectionChange={(key) => key !== null && save([...radio.sounds, String(key)])}
            >
              <Select.Trigger>
                <Select.Value />
                <Select.Indicator />
              </Select.Trigger>
              <Select.Popover className="field-list">
                <ListBox>
                  {addable.map((l) => (
                    <ListBox.Item key={l} id={l} textValue={name(l)}>
                      {name(l)}
                      <ListBox.ItemIndicator />
                    </ListBox.Item>
                  ))}
                </ListBox>
              </Select.Popover>
            </Select>
          )}
        </div>
      </td>
    </tr>
  );
}

// The radio's heading, its own name and its pilot: optional, kept on the SD card, to tell radios apart.
function RadioName({ radio, run }: { radio: RadioView; run: Run }) {
  const { t } = usePrefs();
  const [editing, setEditing] = useState(false);
  return (
    <div className="flex flex-wrap items-center gap-3">
      <h1 className="m-0 text-3xl font-bold tracking-tight">{radio.label}</h1>
      {radio.cardName && <span className="text-sm text-muted">{radio.name}</span>}
      {radio.cardPilot && <span className="text-sm text-muted">· {t.pilot} {radio.cardPilot}</span>}
      {radio.board && (
        <Button size="sm" variant="ghost" isDisabled={radio.checking} onPress={() => setEditing(true)}>
          {t.editRadio}
        </Button>
      )}
      {editing && <EditRadio volume={radio.volume} name={radio.cardName} pilot={radio.cardPilot} run={run} onClose={() => setEditing(false)} />}
    </div>
  );
}

function ChooseBoard({ radio, run }: { radio: RadioView; run: Run }) {
  const { t } = usePrefs();
  const [board, setBoard] = useState<string>();
  const [boards, setBoards] = useState<{ board: string; name: string }[]>();
  useEffect(() => {
    get<{ board: string; name: string }[]>('/api/boards').then(setBoards, () => setBoards([]));
  }, []);
  if (boards?.length === 0) {
    return (
      <Alert status="warning">
        <Alert.Indicator />
        <Alert.Content>
          <Alert.Title>{t.whichRadio}</Alert.Title>
          <Alert.Description>{t.noBoards}</Alert.Description>
        </Alert.Content>
      </Alert>
    );
  }
  return (
    <Card>
      <Card.Header>
        <Card.Title>{t.whichRadio}</Card.Title>
        <Card.Description>{t.noRadioYml}</Card.Description>
      </Card.Header>
      <Card.Content className="flex flex-wrap items-end gap-3">
        <Select variant="secondary" className="min-w-56" selectedKey={board ?? null} onSelectionChange={(k) => setBoard(k === null ? undefined : String(k))}>
          <Label>{t.radioType}</Label>
          <Select.Trigger>
            <Select.Value />
            <Select.Indicator />
          </Select.Trigger>
          <Select.Popover className="field-list">
            <ListBox>
              {(boards ?? []).map((b) => (
                <ListBox.Item key={b.board} id={b.board} textValue={b.name}>
                  {b.name}
                  <ListBox.ItemIndicator />
                </ListBox.Item>
              ))}
            </ListBox>
          </Select.Popover>
        </Select>
        <Button isDisabled={!board} onPress={() => run(() => post('/api/radio/board', { volume: radio.volume, board }))}>
          {t.useType}
        </Button>
      </Card.Content>
    </Card>
  );
}

export function RadioPage(props: {
  radio: RadioView;
  busy?: string;
  progress?: ProgressEvent;
  keep: number;
  run: Run;
  onPlan: () => void;
  onFlash: () => void;
  onSources: () => void;
}) {
  const { radio, busy, progress, keep, run, onPlan, onFlash, onSources } = props;
  // "Back up now" fills up as the backup goes
  const backupPct = busy === 'backup' && progress?.op === 'backup' && progress.total ? Math.round(((progress.done ?? 0) / progress.total) * 100) : undefined;
  const { t } = usePrefs();
  const n = radio.updates.length;
  const newer = !!radio.firmwareAvailable && (!radio.firmware || isNewer(radio.firmwareAvailable, radio.firmware));
  const firmwareDone = !!radio.firmware && !newer && !radio.belowMin;
  // the full release title of the version the card shows, e.g. 'EdgeTX "Queen Anne's Revenge" v2.12.5'
  const shownName = radio.firmwareNames[(newer ? radio.firmwareAvailable : radio.firmware) ?? ''];
  const sdPrimary = !radio.belowMin && !radio.checking && n > 0;
  // changed files don't count as updates, but the plan is where you choose to overwrite them
  const sdNothing = n === 0 && !radio.sources.some((s) => s.on && s.changed?.length);
  const [showOff, setShowOff] = useState(false);
  // switched off and not on the card: nothing to see or do, folded away below the others
  const isOff = (s: RadioSourceView) => !s.on && !s.removed && !s.checking && !s.installed;
  const shown = radio.sources.filter((s) => !isOff(s));
  const off = radio.sources.filter(isOff);
  const showUpdates = () => document.getElementById(`source-${radio.updates[0]}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  const chip = (label: string, color: 'default' | 'success' | 'warning') => (
    <Chip size="sm" variant="soft" color={color}>
      {label}
    </Chip>
  );
  return (
    <div className="flex flex-col gap-6">
      <RadioName radio={radio} run={run} />

      {!radio.board ? (
        <ChooseBoard radio={radio} run={run} />
      ) : (
        <>
          {radio.belowMin && (
            <Alert status="warning">
              <Alert.Indicator />
              <Alert.Content>
                <Alert.Title>{t.tooOld(radio.firmware ?? '')}</Alert.Title>
                <Alert.Description>{t.tooOldText}</Alert.Description>
              </Alert.Content>
            </Alert>
          )}

          {/* In the order they should happen: firmware first, then the SD card that matches it. */}
          <section aria-labelledby="next" className="flex flex-col gap-3">
            <h2 id="next" className="m-0 text-xs font-semibold tracking-wider text-muted uppercase">
              {t.whatsNext}
            </h2>
            <div className="grid gap-3 [grid-template-columns:repeat(auto-fit,minmax(240px,1fr))]">
              <Step
                state={radio.belowMin ? 'action' : newer ? 'update' : firmwareDone ? 'done' : 'idle'}
                primary={radio.belowMin}
                title={t.firmware}
                tag={
                  radio.belowMin
                    ? chip(t.neededFirst, 'warning')
                    : newer
                      ? chip(t.newVersion, 'warning')
                      : firmwareDone && chip(t.current, 'success')
                }
                action={
                  <Button variant={radio.belowMin ? 'primary' : 'outline'} isDisabled={!!busy} onPress={onFlash}>
                    {t.flashFirmware}
                  </Button>
                }
              >
                <div className="flex items-center gap-2.5 font-mono text-xl">
                  {newer && (
                    <>
                      <span className="text-muted">{radio.firmware ?? t.unknown}</span>
                      <ArrowIcon className="text-warning" />
                    </>
                  )}
                  <span>{newer ? radio.firmwareAvailable : (radio.firmware ?? t.unknown)}</span>
                </div>
                {shownName && <span className="text-sm text-muted">{shownName}</span>}
              </Step>

              <Step
                state={radio.belowMin || radio.checking ? 'idle' : n > 0 ? 'update' : 'done'}
                primary={sdPrimary}
                title={t.sdCard}
                tag={
                  radio.checking ? undefined : n > 0 ? (
                    <button type="button" aria-label={t.showUpdates} onClick={showUpdates} className="cursor-pointer rounded-full">
                      {chip(t.updatesReady(n), radio.belowMin ? 'default' : 'warning')}
                    </button>
                  ) : (
                    !radio.belowMin && chip(t.upToDate, 'success')
                  )
                }
                action={
                  <Button variant={sdPrimary ? 'primary' : 'outline'} isDisabled={!!busy || radio.belowMin || radio.checking || sdNothing} onPress={onPlan}>
                    {t.reviewPlan}
                  </Button>
                }
              >
                <p className="m-0 text-sm text-muted">
                  {radio.belowMin
                    ? t.waitsForFirmware
                    : radio.checking
                      ? t.readingCard
                      : n === 0
                        ? t.matches
                        : t.backupFirst(radio.updates.join(', '))}
                </p>
              </Step>

              <Step
                state={radio.lastBackup ? 'done' : 'action'}
                title={t.backup}
                action={
                  <Button
                    variant="outline"
                    className={`relative overflow-hidden ${busy === 'backup' ? 'opacity-100' : ''}`}
                    isPending={busy === 'backup'}
                    isDisabled={!!busy && busy !== 'backup'}
                    onPress={() => run(() => post('/api/backup', { volume: radio.volume }))}
                  >
                    {busy === 'backup' && (
                      <span aria-hidden className="absolute inset-y-0 left-0 bg-accent-soft transition-[width] duration-300" style={{ width: `${backupPct ?? 0}%` }} />
                    )}
                    {busy === 'backup' ? (
                      // the widest text (100 %) holds the width, so the button doesn't grow with the number
                      <span className="relative inline-grid tabular-nums">
                        <span className="invisible col-start-1 row-start-1" aria-hidden>
                          {t.backingUpPct(100)}
                        </span>
                        <span className="col-start-1 row-start-1 text-left">{t.backingUpPct(backupPct ?? 0)}</span>
                      </span>
                    ) : (
                      <span className="relative">{t.backUpNow}</span>
                    )}
                  </Button>
                }
              >
                <div className="flex flex-col gap-0.5">
                  <span className="text-sm text-muted">{t.lastBackup}</span>
                  <span className="tabular-nums">{radio.lastBackup ? backupLabel(radio.lastBackup, t.locale) : t.noneYet}</span>
                  <span className="text-xs text-muted">{t.stored(radio.backups, keep)}</span>
                </div>
              </Step>
            </div>
          </section>

          <Card className="min-w-0 gap-0 overflow-hidden p-0">
            <section aria-labelledby="sources">
              <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-4">
                <div className="flex flex-col">
                  <h2 id="sources" className="m-0 text-base font-semibold">
                    {t.sourcesOnRadio}
                  </h2>
                  <span className="text-sm text-muted">{t.sourcesCount(radio.sources.filter((s) => !s.removed).length, radio.sources.filter((s) => s.on).length)}</span>
                </div>
                <Button variant="ghost" size="sm" onPress={onSources}>
                  {t.addSource}
                </Button>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full border-collapse text-sm">
                  <thead>
                    <tr className="text-left text-xs text-muted">
                      <th scope="col" className="px-5 py-2 font-medium">
                        {t.colSource}
                      </th>
                      <th scope="col" className="px-3 py-2 font-medium">
                        {t.colOrigin}
                      </th>
                      {/* room for "main abc1234 → main def5678", so choosing an origin doesn't shift the columns */}
                      <th scope="col" className="min-w-64 px-3 py-2 font-medium">
                        {t.colVersion}
                      </th>
                      <th scope="col" className="px-5 py-2 text-right font-medium">
                        {t.colActive}
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {[...shown, ...(showOff ? off : [])].map((s) => (
                      <Fragment key={s.name}>
                        <SourceRow radio={radio} s={s} run={run} pending={radio.updates.includes(s.name)} />
                        {s.kind === 'sounds' && s.on && <SoundsRow radio={radio} run={run} pending={radio.updates.includes(s.name)} />}
                      </Fragment>
                    ))}
                    {off.length > 0 && (
                      <tr className="border-t border-separator">
                        <td colSpan={4} className="px-3 py-1.5">
                          <Button variant="ghost" size="sm" aria-expanded={showOff} onPress={() => setShowOff(!showOff)}>
                            <ArrowIcon size={14} className={`transition-transform motion-reduce:transition-none ${showOff ? '-rotate-90' : 'rotate-90'}`} />
                            {t.inactive(off.length)}
                          </Button>
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </section>
          </Card>
        </>
      )}
    </div>
  );
}
