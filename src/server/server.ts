import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readdir, readFile, stat } from 'node:fs/promises';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { homedir } from 'node:os';
import { extname, isAbsolute, join, normalize, resolve, sep } from 'node:path';
import { applyPlan, type Resolution } from '../core/apply.ts';
import { backupCard, deleteBackup, isBackupName, listBackups, pruneBackups } from '../core/backup.ts';
import { findCards, MAX_CARD_NAME, readCard, setCardName, type RadioCard } from '../core/card.ts';
import { checkCard } from '../core/initialize.ts';
import { diffModels } from '../core/modeldiff.ts';
import {
  applyCopy,
  applyDelete,
  backupModels,
  backupOrigin,
  doesntFit,
  exportName,
  modelImage,
  planCopy,
  planDelete,
  readCardState,
  readImport,
  sameNamed,
  type CopyRequest,
  type ImportedFile,
  type ModelCache,
  type ModelFile,
  type ModelOrigin,
} from '../core/models.ts';
import { downloadAll, downloadMain, downloadSource, downloadTag, releaseChoices, type DownloadEvent } from '../core/download.ts';
import { AppError, errorInfo, type ErrorArgs, type ErrorCode } from '../core/errors.ts';
import {
  checkFirmwareFile,
  dfuUtilAvailable,
  firmwareCatalog,
  flashFile,
  flashFirmware,
  findUf2Drive,
  knownMethod,
  type CatalogEntry,
  type FirmwareFileCheck,
  type FlashOptions,
} from '../core/firmware.ts';
import { forgetRadio, labelOfKey } from '../core/known-radios.ts';
import { deleteDownloads, deleteVersion, localVersions, mainInfo, versionDir, soundPackPattern } from '../core/packages.ts';
import { isSafeKey, isSafeName, type Paths } from '../core/paths.ts';
import { isBelowMin, MIN_EDGETX, radioName, radioTypes } from '../core/radios.ts';
import { applyRestore, planRestore, type RestorePlan } from '../core/restore.ts';
import { cardChangedSince, cardSnapshot, type CardSnapshot } from '../core/snapshot.ts';
import { ensureSelection, selectionFromCard } from '../core/selection.ts';
import {
  findLocalRepos,
  forgetBackups,
  lastFirmware,
  loadSettings,
  MAX_NOTE,
  markSeen,
  radioKey,
  rememberRadio,
  saveSettings,
  setBackupNote,
  voiceLanguage,
  type BackupInfo,
  type Settings,
} from '../core/settings.ts';
import { addSource, checkSource, removeSource } from '../core/sources.ts';
import { isText, lineDiff } from '../core/textdiff.ts';
import { prepareUpdate, type UpdateSetup } from '../core/update.ts';
import { listVolumes } from '../platform/volumes.ts';
import {
  TOKEN_HASH,
  TOKEN_HEADER,
  withPageData,
  type AppUpdateView,
  type FirmwareCatalogView,
  type ReleaseChoicesView,
  type FirmwareFileView,
  type FirmwareView,
  type FlashResultView,
  type ImportView,
  type ModelRef,
  type ModelsResultView,
  type LicensesView,
  type PrefsView,
  type ProgressEvent,
  type ConflictFileView,
  type RestoreResultView,
  type SourceCheckView,
  type UpdateResultView,
} from './api.ts';
import {
  backupViews,
  copyItemView,
  modelsPlanView,
  modelsView,
  packageViews,
  planView,
  radiosView,
  restoreOrigin,
  restorePlanView,
  stateView,
  voiceViews,
  type CardCheckView,
} from './views.ts';

interface ServerOptions {
  paths: Paths;
  port: number;
  staticDir?: string; // built interface; without it only /api is served (Vite serves the page)
  licensesFile?: string; // THIRD_PARTY_LICENSES.txt from the build, shown under About
  pickFolder?: () => Promise<string | undefined>; // desktop app only: the system's folder dialog
  pollMs?: number;
  appUpdates?: AppUpdates; // desktop app only
  autoCheckMs?: number; // checks for updates on its own once the last check is this old; off without
}

// The interface checks for updates every hour while it runs, so a forgotten check does not leave the packages old.
export const AUTO_CHECK_MS = 60 * 60_000;
const AUTO_CHECK_TICK_MS = 5 * 60_000; // how often it looks whether the hour is up; also catches up after sleep

// The desktop app's own updates: the newer release found, and installing it where the app can do that itself.
export interface AppUpdates {
  view: () => AppUpdateView | undefined;
  onChange: (fn: () => void) => void;
  install: () => Promise<void>;
}

class HttpError<C extends ErrorCode> extends AppError<C> {
  status: number;
  constructor(status: number, code: C, ...args: ErrorArgs<C>) {
    super(code, ...args);
    this.status = status;
  }
}

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
  '.json': 'application/json',
};

// The page loads only its own files, and no other site may show it in a frame of its own, where it
// could be clicked unseen.
const SECURITY_HEADERS = {
  'Content-Security-Policy': [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data:",
    "font-src 'self' data:",
    "connect-src 'self'",
    "frame-ancestors 'none'",
    "base-uri 'none'",
    "form-action 'none'",
    "object-src 'none'",
  ].join('; '),
  'X-Frame-Options': 'DENY',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
};

// The names this computer's browser reaches the server by, on any port (Vite forwards from its own).
const LOCAL_NAMES = ['localhost', '127.0.0.1'];

// The name in a Host header, without the port; empty when there is none or it cannot be read.
function hostName(host: string | undefined): string {
  try {
    return host ? new URL(`http://${host}`).hostname : '';
  } catch {
    return '';
  }
}

// A JSON request; the page sends a few KB at most.
const MAX_BODY = 1024 * 1024;

async function body<T>(req: IncomingMessage): Promise<T> {
  const data = await rawBody(req, MAX_BODY);
  try {
    return (data.length ? JSON.parse(data.toString('utf8')) : {}) as T;
  } catch {
    throw new HttpError(400, 'invalidRequest', { what: 'JSON' });
  }
}

const CATALOG_MS = 10 * 60_000;
const SHORT_VERSIONS = 5; // releases of a project in the version menu before "Show all versions"

// A firmware file at most; firmware is a few MB.
const MAX_UPLOAD = 32 * 1024 * 1024;
// An imported model file; a whole radio as .etx is well below.
const MAX_IMPORT = 8 * 1024 * 1024;

async function rawBody(req: IncomingMessage, max = MAX_UPLOAD): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > max) throw new HttpError(413, 'invalidRequest', { what: 'file too large' });
    chunks.push(c as Buffer);
  }
  return Buffer.concat(chunks);
}

// A file instead of JSON: a model picture, an exported model.
class FileAnswer {
  data: Buffer;
  type: string;
  download?: string; // file name to save it under
  constructor(data: Buffer, type: string, download?: string) {
    this.data = data;
    this.type = type;
    this.download = download;
  }
}

function json(res: ServerResponse, data: unknown, status = 200): void {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(data ?? null));
}

// One call at a time; a forced call while one runs is made up for right after it instead of dropped.
export function oneAtATime(fn: (force: boolean) => Promise<void>): (force?: boolean) => Promise<void> {
  let running = false;
  let again = false;
  const call = async (force = false): Promise<void> => {
    if (running) {
      again ||= force;
      return;
    }
    running = true;
    try {
      await fn(force);
    } finally {
      running = false;
    }
    if (again) {
      again = false;
      await call(true);
    }
  };
  return call;
}

function openFolder(dir: string): void {
  const cmd = process.platform === 'win32' ? 'explorer' : process.platform === 'darwin' ? 'open' : 'xdg-open';
  execFile(cmd, [dir], () => {});
}

interface RunningServer {
  url: string;
  token: string;
  open: string; // the address to open the interface at, with the key behind # (never sent to the server)
  page: (html: string) => string; // the page with this start's key and the stored choices, for Vite in development only
  close: () => void;
}

export async function startServer(o: ServerOptions): Promise<RunningServer> {
  const p = o.paths;
  const token = randomBytes(24).toString('base64url');
  const s: Settings = await loadSettings(p);
  // checkouts added or removed since the last start count too; without a chosen folder there are none
  if (findLocalRepos(s, s.localRepos)) await saveSettings(p, s);

  let cards: RadioCard[] = [];
  let bootloader = false;
  const boards = new Map<string, string>(); // volume -> type chosen for a card without radio.yml
  const clients = new Set<ServerResponse>();
  let busy: string | undefined;
  let busyVolume: string | undefined;
  let abort: AbortController | undefined; // stops the running operation, where it can be stopped
  // the firmware file chosen last on the flash page, until it is flashed or another one is chosen
  let customFirmware: { board: string; name: string; data: Buffer; check: FirmwareFileCheck } | undefined;
  // the firmware releases on GitHub, asked for at most every 10 minutes: GitHub allows 60 requests an hour
  let catalog: { at: number; prereleases: boolean; entries: CatalogEntry[] } | undefined;
  // models of the backups, read once; model files imported on the models page, until closed or restarted
  const modelCache: ModelCache = new Map();
  const imports = new Map<string, ImportedFile>();
  // reading each connected card in the background (checkCard), by volume; key: the card state it read
  const checks = new Map<string, CardCheckView & { key: string; abort: AbortController }>();
  // The plans as last shown, by card, with the card as it was then: confirming does exactly that plan.
  const plans = new Map<string, { what: string; at: CardSnapshot; restore?: RestorePlan; update?: UpdateSetup; models?: Awaited<ReturnType<typeof modelsPlan>> }>();
  // the plan shown for this request, while the card hasn't changed since
  const shownPlan = async (volume: string, what: string) => {
    const shown = plans.get(volume);
    if (!shown || shown.what !== what) throw new HttpError(409, 'planGone');
    if (await cardChangedSince(volume, shown.at)) throw new AppError('cardChangedSincePlan');
    return shown;
  };

  const send = (event: string, data: unknown) => {
    const msg = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const c of clients) c.write(msg);
  };
  const progress = (e: ProgressEvent) => send('progress', e);
  const downloadProgress = (e: DownloadEvent) =>
    progress({
      op: 'download',
      text: e.type === 'file' ? `${e.source}: ${e.file}` : `Checking ${e.source}`,
      source: e.source,
      file: e.type === 'file' ? e.file : undefined,
    });
  const state = async () => {
    const appUpdate = o.appUpdates?.view();
    return {
      ...(await stateView(p, s, cards, boards, busy, checks)),
      ...(busyVolume ? { busyVolume } : {}),
      ...(appUpdate ? { appUpdate } : {}),
      ...(s.localRepos ? { localRepos: s.localRepos } : {}),
      ...(o.pickFolder ? { pickFolder: true } : {}),
      ...(bootloader ? { bootloader: true } : {}),
    };
  };
  const pushState = async () => send('state', await state());
  const boardOf = (c: RadioCard) => c.board ?? boards.get(c.volume);
  const connectedCards = () => cards.map((c) => ({ volume: c.volume, board: boardOf(c), cardId: c.cardId, cardName: c.cardName, cardPilot: c.cardPilot }));
  // The settings of the radio connected at this drive.
  const radioAt = (volume: unknown) => {
    const c = cards.find((x) => x.volume === volume);
    const board = c && boardOf(c);
    return board ? s.radios[radioKey(board, c.cardId)] : undefined;
  };

  // Called for every newly seen card: note it and make sure it has a selection.
  const adopt = async (c: RadioCard) => {
    const board = boardOf(c);
    let changed = rememberRadio(s, c);
    if (board) changed = (await ensureSelection(p, s, board, c.cardId)) || changed;
    if (changed) await saveSettings(p, s);
  };

  // Reads a card once it is connected, and again after the list on it changed (an SD update, a restore).
  // Backup and flashing go on meanwhile; SD update and restore wait for it.
  const startCheck = (c: RadioCard) => {
    const board = boardOf(c);
    const key = JSON.stringify([board, c.installed?.updated ?? null]);
    if (!board || checks.get(c.volume)?.key === key) return;
    checks.get(c.volume)?.abort.abort();
    const abort = new AbortController(); // the card was pulled
    const entry: CardCheckView & { key: string; abort: AbortController } = { key, abort, running: true, pending: new Set(s.sources.map((x) => x.name)) };
    checks.set(c.volume, entry);
    // known at once, not only after the next read
    const noteId = (cardId: string) => {
      for (const x of cards) if (x.volume === c.volume) x.cardId = cardId;
    };
    void checkCard(p, s, c, board, {
      signal: abort.signal,
      fetchFn: (url, init) => fetch(url, { ...init, signal: abort.signal }),
      onPackage: (name, list, states) => {
        entry.pending.delete(name);
        entry.list = list;
        entry.states = states;
        void pushState();
      },
      onSearch: async (names, list, cardId) => {
        if (abort.signal.aborted) return;
        if (await selectionFromCard(p, s, board, { ...c, cardId }, list)) await saveSettings(p, s);
        noteId(cardId);
        entry.list = list;
        entry.searching = names;
        await pushState();
      },
    })
      .then(async (r) => {
        if (await selectionFromCard(p, s, board, { ...c, cardId: r.cardId }, r.list, entry.searching)) await saveSettings(p, s);
        noteId(r.cardId);
        entry.states = r.states;
        entry.key = JSON.stringify([board, r.list.updated]); // its own writing is no reason to read again
      })
      .catch((e: unknown) => abort.signal.aborted || console.error(`Reading ${c.volume}:`, errorInfo(e).message)) // tried again when connected again
      .finally(() => {
        entry.running = false;
        void poll(true);
      });
  };
  const checkingAt = (volume: string) => {
    if (checks.get(volume)?.running ?? true) throw new HttpError(409, 'cardChecking');
  };

  let lastKey = '';
  const poll = oneAtATime(async (force) => {
    const volumes = await listVolumes();
    const now = await findCards(volumes);
    const uf2 = (await findUf2Drive(volumes)) !== undefined;
    const key = JSON.stringify([uf2, now.map((c) => [c.volume, c.board, c.firmware, c.language, c.sdcardVersion, c.installed?.updated, c.cardId, c.cardName])]);
    if (key === lastKey && !force) return;
    lastKey = key;
    bootloader = uf2;
    // when each radio was last connected: noted as it comes and as it goes
    const ident = (c: RadioCard) => `${c.volume}|${c.cardId ?? ''}`;
    const at = new Date();
    const came = now.filter((c) => !cards.some((x) => ident(x) === ident(c)));
    const went = cards.filter((c) => !now.some((x) => ident(x) === ident(c)));
    for (const c of [...came, ...went]) markSeen(s, { ...c, board: boardOf(c) }, at);
    if (came.length + went.length > 0) await saveSettings(p, s);
    cards = now;
    for (const v of checks.keys()) {
      if (cards.some((c) => c.volume === v)) continue;
      checks.get(v)!.abort.abort();
      checks.delete(v);
    }
    for (const c of cards) {
      await adopt(c);
      startCheck(c);
    }
    await pushState();
  });

  // One long operation at a time; the state shows which one runs.
  const op = async <T>(name: string, fn: (signal: AbortSignal) => Promise<T>, volume?: string): Promise<T> => {
    if (busy) throw new HttpError(409, 'busy', { op: busy });
    busy = name;
    busyVolume = volume;
    abort = new AbortController();
    await pushState();
    try {
      return await fn(abort.signal);
    } finally {
      busy = undefined;
      busyVolume = undefined;
      abort = undefined;
      await poll(true);
    }
  };

  const checkForUpdates = () =>
    op('download', async () => {
      const results = await downloadAll(p, s, fetch, downloadProgress);
      s.lastCheck = new Date().toISOString();
      await saveSettings(p, s);
      return results;
    });
  // Quietly, without a message: the sidebar shows the check while it runs, the radio page the updates it found.
  // Skipped while something else runs; the next look tries again.
  const autoCheck = async () => {
    if (!o.autoCheckMs || busy) return;
    if (s.lastCheck && Date.now() - Date.parse(s.lastCheck) < o.autoCheckMs) return;
    await checkForUpdates().catch(() => {});
  };

  const cardAt = async (volume: string): Promise<[RadioCard, string]> => {
    const c = cards.find((x) => x.volume === volume) ? await readCard(volume) : undefined;
    if (!c) throw new HttpError(404, 'radioNotConnected');
    const board = boardOf(c);
    if (!board) throw new HttpError(400, 'chooseRadioType');
    return [c, board];
  };

  // A backup goes back only onto a radio of its own type.
  const restoreCardAt = async (volume: string, board: string): Promise<RadioCard> => {
    const [c, connected] = await cardAt(volume);
    if (connected !== board) {
      const types = await radioTypes(p, s);
      throw new HttpError(400, 'wrongRadioForBackup', { connected: radioName(types, connected), board: radioName(types, board) });
    }
    return c;
  };

  // a later backup can get the name of a deleted one, so its models are read again
  const dropBackups = (board: string, names: string[]) => {
    forgetBackups(s, board, names);
    for (const n of names) modelCache.delete(join(p.backups, board, n));
  };

  // info: why the backup is made; alsoKeep: the backup being restored, which the clean-up must not delete
  const runBackup = async (c: RadioCard, board: string, info: BackupInfo, alsoKeep?: string, signal?: AbortSignal) => {
    let shown = -1;
    const r = await backupCard(
      c.volume,
      board,
      p,
      new Date(),
      (pr) => {
        const pct = pr.bytesTotal > 0 ? Math.floor((pr.bytesDone / pr.bytesTotal) * 100) : 100;
        if (pct !== shown) progress({ op: busy ?? 'backup', step: 'backup', text: pr.file, done: (shown = pct), total: 100 });
      },
      signal,
    );
    (s.backupInfo[board] ??= {})[r.name] = info;
    dropBackups(board, await pruneBackups(p, board, s.backupsToKeep, [...(s.keptBackups[board] ?? []), ...(alsoKeep ? [alsoKeep] : [])], r.cardId));
    for (const x of cards) if (x.volume === c.volume) x.cardId = r.cardId;
    await saveSettings(p, s);
    return r;
  };

  // A model and where its image, checklist and scripts come from.
  const resolveModel = async (ref: ModelRef): Promise<{ model: ModelFile; origin: ModelOrigin; board?: string }> => {
    if ('import' in ref) {
      const f = imports.get(ref.import);
      if (!f) throw new HttpError(404, 'importGone');
      const model = f.models.find((m) => m.file === ref.file);
      if (!model) throw new HttpError(404, 'modelNotFound', { name: ref.file || f.name });
      return { model, origin: f.origin, board: f.board };
    }
    if (!isSafeName(ref.board) || !isBackupName(ref.backup)) throw new HttpError(400, 'invalidRequest', { what: 'backup' });
    const origin = await backupOrigin(p, ref.board, ref.backup);
    const model = (await backupModels(p, ref.board, ref.backup, modelCache)).find((m) => m.file === ref.file);
    if (!model) throw new HttpError(404, 'modelNotFound', { name: ref.file });
    return { model, origin, board: ref.board };
  };

  type ModelsBody = { volume: string; copy?: { ref: ModelRef; mode?: 'replace' | 'add' }[]; delete?: string[] };

  const modelsPlan = async ({ volume, copy = [], delete: del = [] }: ModelsBody) => {
    const [c, board] = await cardAt(volume);
    const card = await readCardState(c.volume);
    const requests: CopyRequest[] = [];
    for (const r of copy) requests.push({ ...(await resolveModel(r.ref)), ...(r.mode ? { mode: r.mode } : {}) });
    const items = await planCopy(card, requests);
    const deletes = await planDelete(card, del);
    return { c, board, items, deletes, refs: copy.map((r) => r.ref) };
  };

  // what a models plan was made for: the models, their versions and how each is copied
  const modelsWhat = ({ copy = [], delete: del = [] }: ModelsBody) => JSON.stringify(['models', copy.map((r) => [r.ref, r.mode ?? null]), del]);

  const firmwareView = async (board: string): Promise<FirmwareView> => {
    const all = await localVersions(p, 'edgetx-firmware', !!s.firmwarePrereleases);
    const method = await knownMethod(p, all, board);
    const view: FirmwareView = {
      board,
      method,
      installed: cards.find((c) => boardOf(c) === board)?.firmware ?? lastFirmware(s, board),
      versions: all.map((v) => v.tag),
      prereleases: all.filter((v) => v.prerelease).map((v) => v.tag),
      names: Object.fromEntries(all.filter((v) => v.name).map((v) => [v.tag, v.name!])),
      includePrereleases: !!s.firmwarePrereleases,
    };
    if (method === 'dfu') view.dfuUtil = await dfuUtilAvailable();
    return view;
  };

  const flashWith = async (fn: (o: FlashOptions) => Promise<FlashResultView>): Promise<FlashResultView> =>
    op('flash', (signal) =>
      fn({
        volumes: listVolumes,
        signal,
        onProgress: (pr) =>
          progress({ op: 'flash', step: pr.step === 'waiting' ? 'waiting' : 'flash', text: pr.text, file: pr.file, done: pr.pct, total: 100 }),
      }),
    );

  const routes: Record<string, (req: IncomingMessage, q: URLSearchParams) => Promise<unknown>> = {
    'GET /api/state': state,
    'GET /api/boards': async () => (await radioTypes(p, s)).map((r) => ({ board: r.board, name: r.name })),
    'POST /api/radio/board': async (req) => {
      const { volume, board } = await body<{ volume: string; board: string }>(req);
      if (!(await radioTypes(p, s)).some((r) => r.board === board)) throw new HttpError(400, 'unknownRadioType', { board });
      boards.set(volume, board);
      const c = cards.find((x) => x.volume === volume);
      if (c) {
        await adopt(c);
        startCheck(c);
      }
      await pushState();
    },
    'POST /api/radio/selection': async (req) => {
      const { volume, source, on, origin, version } = await body<{
        volume: string;
        source: string;
        on?: boolean;
        origin?: 'release' | 'main' | 'local';
        version?: string | null; // a release to keep on the radio; null: the newest one again
      }>(req);
      const r = radioAt(volume);
      const choice = r?.sources?.[source];
      const src = s.sources.find((x) => x.name === source);
      if (!r || !choice || !src) throw new HttpError(404, 'unknownRadioOrSource');
      const noMain = origin === 'main' && src.file && !src.file.repoPath;
      if (src.file && (origin === 'local' || noMain)) throw new HttpError(400, 'invalidRequest', { what: 'origin' });
      if (version !== undefined && (src.kind !== 'project' || (origin ?? choice.origin) !== 'release' || (version !== null && !isSafeName(version)))) {
        throw new HttpError(400, 'invalidRequest', { what: 'version' });
      }
      const save = async () => {
        if (on !== undefined && src.kind !== 'sdcard') choice.on = on;
        if (origin && origin !== choice.origin) {
          choice.origin = origin;
          delete choice.version; // a kept release belongs to the origin release
        }
        if (version) choice.version = version;
        else if (version === null) delete choice.version;
        await saveSettings(p, s);
      };
      // A kept release that isn't downloaded yet is loaded first.
      if (version && !(await localVersions(p, source)).some((v) => v.tag === version)) {
        return op('download', async () => {
          const result = await downloadTag(p, s, src, version);
          if (result.status === 'no-release') throw new AppError('versionNotFound', { repo: src.repo, tag: version });
          if (result.status === 'skipped') throw new AppError('noSdFolder', { repo: src.repo, tag: version });
          await save();
        });
      }
      // Switching to main fetches the newest commit first when it isn't downloaded yet.
      if (origin === 'main' && src.kind === 'project' && !(await mainInfo(p, source))) {
        return op('download', async () => {
          const result = await downloadMain(p, src, fetch, downloadProgress);
          if (!result) throw new HttpError(404, 'noCommit', { repo: src.repo });
          await save();
        });
      }
      await save();
      await pushState();
    },
    // Releases of a project to choose for a radio: the newest 5 the app knows, and the ones installed or kept;
    // with all, every one the app knows and the newest 30 on GitHub.
    'GET /api/radio/versions': async (_req, q) => {
      const r = radioAt(q.get('volume'));
      const src = s.sources.find((x) => x.name === q.get('source') && x.kind === 'project');
      if (!r || !src) throw new HttpError(404, 'unknownRadioOrSource');
      const all = q.get('all') === '1';
      const list = await releaseChoices(p, src, all, fetch);
      const keep = [r.installed?.[src.name], r.sources?.[src.name]?.version];
      const view: ReleaseChoicesView = {
        versions: all ? list : list.filter((v, i) => i < SHORT_VERSIONS || keep.includes(v.tag)),
        more: !all,
      };
      return view;
    },
    'POST /api/radio/name': async (req) => {
      const { volume, name, pilot } = await body<{ volume: string; name: string; pilot?: string }>(req);
      if (typeof name !== 'string' || name.trim().length > MAX_CARD_NAME) throw new HttpError(400, 'invalidRequest', { what: 'name' });
      if (pilot !== undefined && (typeof pilot !== 'string' || pilot.trim().length > MAX_CARD_NAME)) throw new HttpError(400, 'invalidRequest', { what: 'pilot' });
      const [c] = await cardAt(volume);
      await setCardName(c.volume, name, pilot);
      await poll(true);
    },
    'POST /api/radio/sounds': async (req) => {
      const { volume, sounds } = await body<{ volume: string; sounds: string[] }>(req);
      const r = radioAt(volume);
      if (!r) throw new HttpError(404, 'radioNotConnected');
      if (!Array.isArray(sounds) || sounds.some((id) => !/^[a-z]{2,3}([_-][a-z0-9-]+)?$/i.test(id))) throw new HttpError(400, 'invalidRequest', { what: 'sounds' });
      const langs = sounds.map(voiceLanguage);
      if (new Set(langs).size !== langs.length) throw new HttpError(400, 'oneVoicePerLanguage');
      r.sounds = [...sounds].sort();
      await saveSettings(p, s);
      // a newly chosen voice is downloaded right away, so the next update has it
      const src = s.sources.find((x) => x.kind === 'sounds');
      const newest = src && (await localVersions(p, src.name))[0];
      const have = newest ? await readdir(versionDir(p, src.name, newest.tag)).catch(() => []) : [];
      if (src && sounds.some((v) => !have.some((n) => soundPackPattern(v).test(n)))) {
        return op('download', () => downloadSource(p, s, src, fetch, downloadProgress));
      }
      await pushState();
    },
    'GET /api/voices': async () => voiceViews(p, s),
    'POST /api/download': checkForUpdates,
    'POST /api/backup': async (req) => {
      const { volume } = await body<{ volume: string }>(req);
      const [c, board] = await cardAt(volume);
      return op('backup', async () => (await runBackup(c, board, { reason: 'manual' })).name, volume);
    },
    'POST /api/update/plan': async (req) => {
      const { volume } = await body<{ volume: string }>(req);
      const [c, board] = await cardAt(volume);
      checkingAt(volume);
      const at = await cardSnapshot(c.volume);
      const setup = await prepareUpdate(p, s, c, board);
      if (setup.selectionChanged) await saveSettings(p, s);
      plans.set(volume, { what: 'update', at, update: setup });
      return planView(volume, board, c, setup);
    },
    // only for a path that is a conflict of the plan shown, so nothing else on the card can be read this way
    'POST /api/update/conflict': async (req): Promise<ConflictFileView> => {
      const { volume, path } = await body<{ volume: string; path: string }>(req);
      const setup = plans.get(volume)?.what === 'update' ? plans.get(volume)!.update! : undefined;
      if (!setup) throw new HttpError(409, 'planGone');
      const item = setup.plan.find((x) => x.path === path && x.action === 'conflict');
      if (!item) throw new HttpError(404, 'notFound');
      const onCard = await readFile(join(volume, ...path.split('/')));
      const next = item.wanted?.data ?? Buffer.alloc(0);
      const version = item.wanted ? setup.contents.find((c) => c.name === item.pkg)?.version : undefined;
      if (!isText(onCard) || !isText(next)) return { version, binary: true };
      const lines = lineDiff(onCard.toString('utf8'), next.toString('utf8'));
      return lines ? { version, lines } : { version, tooLarge: true };
    },
    'POST /api/update/run': async (req) => {
      const { volume, resolutions } = await body<{ volume: string; resolutions: Record<string, Resolution> }>(req);
      const [c, board] = await cardAt(volume);
      checkingAt(volume);
      if (c.firmware && isBelowMin(c.firmware)) throw new HttpError(400, 'firmwareTooOld', { version: c.firmware, min: MIN_EDGETX });
      const setup = (await shownPlan(volume, 'update')).update!;
      return op('update', async (signal): Promise<UpdateResultView> => {
        // cancelled: during the backup the card is untouched; while writing, the backup holds the state before
        // cancelled or the card pulled: the message names the backup that holds the state before
        const cancelled = (backup?: string) => (e: unknown) => {
          if (e instanceof AppError && e.code === 'cancelled') throw new AppError('updateCancelled', { backup });
          if (e instanceof AppError && e.code === 'updateInterrupted') throw new AppError('updateInterrupted', { backup });
          throw e;
        };
        const b = await runBackup(c, board, { reason: 'update', changes: setup.changes }, undefined, signal).catch(cancelled());
        const r = await applyPlan(
          c.volume,
          setup,
          new Map(Object.entries(resolutions ?? {})),
          (pr) => progress({ op: 'update', step: 'write', text: pr.path, done: pr.done, total: pr.total }),
          signal,
        ).catch(cancelled(b.name));
        return { ...r, backup: b.name };
      }, volume);
    },
    'POST /api/restore/plan': async (req) => {
      const { volume, board, name } = await body<{ volume: string; board: string; name: string }>(req);
      const c = await restoreCardAt(volume, board);
      const at = await cardSnapshot(c.volume);
      const plan = await planRestore(c.volume, p, board, name);
      plans.set(volume, { what: JSON.stringify(['restore', board, name]), at, restore: plan });
      return await restorePlanView(p, c, board, name, plan);
    },
    'POST /api/restore/run': async (req) => {
      const { volume, board, name, backupFirst, otherCard } = await body<{ volume: string; board: string; name: string; backupFirst: boolean; otherCard?: boolean }>(req);
      const c = await restoreCardAt(volume, board);
      checkingAt(volume);
      if (!isBackupName(name)) throw new HttpError(400, 'invalidRequest', { what: 'backup' });
      if (!otherCard && (await restoreOrigin(p, c, board, name)) === 'other') throw new HttpError(400, 'backupFromOtherCard');
      const plan = (await shownPlan(volume, JSON.stringify(['restore', board, name]))).restore!;
      return op('restore', async (): Promise<RestoreResultView> => {
        const b = backupFirst ? await runBackup(c, board, { reason: 'restore', restoredFrom: name }, name) : undefined;
        const r = await applyRestore(c.volume, plan, (pr) =>
          progress({ op: 'restore', step: 'write', text: pr.path, done: pr.done, total: pr.total }),
        );
        return { ...r, backup: b?.name };
      }, volume);
    },
    'GET /api/models': async (_req, q) => {
      const source = q.get('source') || undefined; // checked against the sources found in the backups
      const volume = q.get('volume');
      const c = volume ? cards.find((x) => x.volume === volume) : undefined;
      return modelsView(p, s, source, c && { volume: c.volume, board: boardOf(c), cardId: c.cardId }, modelCache, connectedCards());
    },
    'GET /api/models/image': async (_req, q) => {
      const img = await modelImage(p, q.get('board') ?? '', q.get('backup') ?? '', q.get('file') ?? '');
      return new FileAnswer(img.data, img.type);
    },
    'GET /api/models/export': async (_req, q) => {
      const { model } = await resolveModel({ board: q.get('board') ?? '', backup: q.get('backup') ?? '', file: q.get('file') ?? '' });
      return new FileAnswer(model.data, 'application/x-yaml', exportName(model));
    },
    'POST /api/models/import': async (req, q) => {
      const name = q.get('name') ?? '';
      if (!isSafeName(name)) throw new HttpError(400, 'invalidRequest', { what: 'file' });
      const f = await readImport(name, await rawBody(req, MAX_IMPORT));
      const id = randomBytes(9).toString('base64url');
      imports.set(id, f);
      // only the last few stay in memory
      for (const old of [...imports.keys()].slice(0, -5)) imports.delete(old);
      const view: ImportView = {
        id,
        name,
        ...(f.board ? { board: f.board, radio: radioName(await radioTypes(p, s), f.board) } : {}),
        models: f.models.map((m) => ({ name: m.name, file: m.file, ...(m.semver ? { semver: m.semver } : {}), labels: m.labels })),
      };
      return view;
    },
    'POST /api/models/import/close': async (req) => {
      const { id } = await body<{ id: string }>(req);
      imports.delete(id);
    },
    'POST /api/models/plan': async (req) => {
      const b = await body<ModelsBody>(req);
      const at = await cardSnapshot((await cardAt(b.volume))[0].volume);
      const planned = await modelsPlan(b);
      plans.set(b.volume, { what: modelsWhat(b), at, models: planned });
      const { c, board, items, deletes, refs } = planned;
      return modelsPlanView(c.volume, board, items.map((i, n) => copyItemView(i, refs[n]!)), deletes, items.some(doesntFit));
    },
    'POST /api/models/run': async (req) => {
      const b = await body<ModelsBody & { backupFirst: boolean; force?: boolean }>(req);
      const { c, board, items, deletes } = (await shownPlan(b.volume, modelsWhat(b))).models!;
      const misfits = items.filter(doesntFit);
      if (misfits.length > 0 && !b.force) throw new HttpError(400, 'modelsDontFit', { names: misfits.map((i) => i.name).join(', ') });
      return op('models', async (): Promise<ModelsResultView> => {
        const names = [...items.map((i) => i.name), ...deletes.map((d) => d.name)];
        const info: BackupInfo = items.length > 0 ? { reason: 'models', models: names } : { reason: 'deleteModels', models: names };
        const backup = b.backupFirst ? await runBackup(c, board, info) : undefined;
        const onProgress = (pr: { path: string; done: number; total: number }) =>
          progress({ op: 'models', step: 'write', text: pr.path, done: pr.done, total: pr.total });
        const copied = await applyCopy(c.volume, items, onProgress);
        const moved = await applyDelete(c.volume, deletes, onProgress);
        return { written: items.length > 0 ? copied.written : 0, moved: deletes.length > 0 ? moved.moved : 0, backup: backup?.name };
      }, b.volume);
    },
    'POST /api/models/diff': async (req) => {
      const { a, b, volume } = await body<{ a: ModelRef; b?: ModelRef; volume?: string }>(req);
      const left = (await resolveModel(a)).model;
      let right: ModelFile | undefined;
      if (b) right = (await resolveModel(b)).model;
      else {
        const c = cards.find((x) => x.volume === volume);
        if (!c) throw new HttpError(404, 'radioNotConnected');
        const card = await readCardState(c.volume);
        right = sameNamed(card.models, left.name, left.file);
        if (!right) throw new HttpError(404, 'modelNotFound', { name: left.name });
      }
      return diffModels(left.doc, right.doc);
    },
    'GET /api/firmware': (_req, q) => firmwareView(q.get('board') ?? ''),
    'GET /api/firmware/catalog': async (_req, q) => {
      const board = q.get('board') ?? '';
      const src = s.sources.find((x) => x.kind === 'firmware');
      const have = new Set((await localVersions(p, 'edgetx-firmware', true)).map((v) => v.tag));
      const prereleases = !!s.firmwarePrereleases;
      if (src && (!catalog || catalog.prereleases !== prereleases || Date.now() - catalog.at > CATALOG_MS)) {
        catalog = { at: Date.now(), prereleases, entries: await firmwareCatalog(p, src, fetch, prereleases) };
      }
      const entries = catalog?.entries ?? [];
      const view: FirmwareCatalogView = {
        versions: entries
          .filter((e) => e.boards.includes(board) && !have.has(e.tag))
          .map((e) => ({ tag: e.tag, ...(e.name ? { name: e.name } : {}), ...(e.prerelease ? { prerelease: true } : {}) })),
      };
      return view;
    },
    // Release candidates in the list or not; like any other version they are downloaded when flashed.
    'POST /api/firmware/prereleases': async (req) => {
      const { board, on } = await body<{ board: string; on: boolean }>(req);
      s.firmwarePrereleases = on;
      await saveSettings(p, s);
      return firmwareView(board);
    },
    'POST /api/firmware/file': async (req, q) => {
      const board = q.get('board') ?? '';
      const name = q.get('name') ?? '';
      if (!board || !isSafeName(name)) throw new HttpError(400, 'invalidRequest', { what: 'file' });
      customFirmware = undefined;
      const data = await rawBody(req);
      const check = checkFirmwareFile(name, data, board, (await firmwareView(board)).method);
      customFirmware = { board, name, data, check };
      const view: FirmwareFileView = { name, size: data.length, ...check };
      return view;
    },
    'POST /api/firmware/flash': async (req) => {
      const { board, tag, file, force } = await body<{ board: string; tag?: string; file?: boolean; force?: boolean }>(req);
      if (!file) {
        if (tag !== undefined && !isSafeName(tag)) throw new HttpError(400, 'invalidRequest', { what: 'tag' });
        return flashWith(async (fo) => {
          // a version from the catalog is downloaded first, and then stays like any other download
          const src = s.sources.find((x) => x.kind === 'firmware');
          if (tag && src && !(await localVersions(p, src.name, true)).some((v) => v.tag === tag)) {
            progress({ op: 'flash', step: 'download', text: `Downloading ${tag}`, file: tag });
            const r = await downloadTag(p, s, src, tag);
            if (r.status === 'no-release') throw new AppError('noRelease', { repo: `${src.repo} ${tag}` });
          }
          return { ...(await flashFirmware(p, board, tag ?? '', fo)), version: tag };
        });
      }
      const fw = customFirmware;
      if (!fw || fw.board !== board) throw new HttpError(400, 'invalidRequest', { what: 'file' });
      if (!fw.check.board && !force) throw new HttpError(400, 'unknownFirmwareFile', { file: fw.name });
      return flashWith(async (fo) => {
        const r = await flashFile(board, fw, fo);
        customFirmware = undefined;
        return { ...r, version: fw.check.version };
      });
    },
    'POST /api/cancel': async () => {
      abort?.abort();
    },
    'GET /api/packages': () => packageViews(p, s),
    'POST /api/packages/delete': async (req) => {
      const { name, tag } = await body<{ name: string; tag: string }>(req);
      const types = await radioTypes(p, s);
      await deleteVersion(p, s, name, tag, (k) => labelOfKey(s, types, k));
    },
    'GET /api/backups': () => backupViews(p, s, connectedCards()),
    'GET /api/radios': () => radiosView(p, s, connectedCards()),
    'POST /api/radios/forget': async (req) => {
      const { key, backups } = await body<{ key: string; backups?: boolean }>(req);
      if (typeof key !== 'string') throw new HttpError(400, 'invalidRequest', { what: 'radio' });
      if (cards.some((c) => { const b = boardOf(c); return b && radioKey(b, c.cardId) === key; })) throw new HttpError(409, 'radioConnected');
      const [board] = key.split('/');
      const gone = await forgetRadio(p, s, key, backups === true);
      if (board) dropBackups(board, gone);
      await saveSettings(p, s);
      await pushState();
    },
    'POST /api/backups/keep': async (req) => {
      const { board, name, keep } = await body<{ board: string; name: string; keep: boolean }>(req);
      if (typeof board !== 'string' || !isSafeKey(board) || !isBackupName(name)) throw new HttpError(400, 'invalidRequest', { what: 'backup' });
      const list = (s.keptBackups[board] ?? []).filter((n) => n !== name);
      s.keptBackups[board] = keep ? [...list, name] : list;
      await saveSettings(p, s);
    },
    'POST /api/backups/delete': async (req) => {
      const { board, name } = await body<{ board: string; name: string }>(req);
      if (typeof board !== 'string' || !isSafeKey(board)) throw new HttpError(400, 'invalidRequest', { what: 'backup' });
      await deleteBackup(p, board, name);
      s.keptBackups[board] = (s.keptBackups[board] ?? []).filter((n) => n !== name);
      dropBackups(board, [name]);
      await saveSettings(p, s);
      await pushState();
    },
    'POST /api/backups/note': async (req) => {
      const { board, name, note } = await body<{ board: string; name: string; note: string }>(req);
      if (!isSafeKey(board) || !isBackupName(name) || typeof note !== 'string' || note.trim().length > MAX_NOTE) {
        throw new HttpError(400, 'invalidRequest', { what: 'note' });
      }
      if (!(await listBackups(p, board)).includes(name)) throw new HttpError(404, 'backupNotFound', { name });
      setBackupNote(s, board, name, note);
      await saveSettings(p, s);
    },
    'GET /api/licenses': async (): Promise<LicensesView> => {
      const text = o.licensesFile ? await readFile(o.licensesFile, 'utf8').catch(() => undefined) : undefined;
      if (text === undefined) throw new HttpError(404, 'licensesMissing');
      return { text };
    },
    'POST /api/open-folder': async () => openFolder(p.root),
    'POST /api/backups/open': async (req) => {
      const { board, name } = await body<{ board?: string; name?: string }>(req);
      if ((board && !isSafeName(board)) || (name && !isSafeName(name))) throw new HttpError(400, 'invalidRequest', { what: 'backup' });
      openFolder(join(p.backups, ...(board ? [board] : []), ...(name ? [name] : [])));
    },
    'POST /api/sources/check': async (req) => {
      const { repo } = await body<{ repo: string }>(req);
      return op('source', async (): Promise<SourceCheckView> => {
        const r = await checkSource(p, s, repo.trim());
        return { repo: r.source.repo, name: r.source.name, tag: r.tag, sdDir: r.source.sdDir, files: r.files };
      });
    },
    'POST /api/sources/add': async (req) => {
      const v = await body<SourceCheckView & { volume?: string }>(req);
      if (s.sources.some((x) => x.name === v.name)) throw new HttpError(400, 'alreadySource', { name: v.name });
      const c = cards.find((x) => x.volume === v.volume);
      const board = c && boardOf(c);
      addSource(s, { name: v.name, repo: v.repo, kind: 'project', ...(v.sdDir ? { sdDir: v.sdDir } : {}) }, board ? [radioKey(board, c.cardId)] : []);
      findLocalRepos(s, s.localRepos);
      for (const c of cards) await adopt(c);
      await saveSettings(p, s);
      await pushState();
    },
    'POST /api/app-update': async () => {
      const u = o.appUpdates;
      if (!u?.view()?.installable) throw new HttpError(400, 'invalidRequest', { what: 'app update' });
      return op('appUpdate', () =>
        u.install().catch((e: unknown) => {
          console.error(e);
          throw new AppError('appUpdateFailed');
        }),
      );
    },
    'POST /api/prefs': async (req) => {
      const { lang, theme, sidebarCollapsed } = await body<PrefsView>(req);
      if (
        (lang !== undefined && !/^[a-z]{2}$/.test(lang)) ||
        (theme !== undefined && theme !== 'system' && theme !== 'light' && theme !== 'dark') ||
        (sidebarCollapsed !== undefined && typeof sidebarCollapsed !== 'boolean')
      ) {
        throw new HttpError(400, 'invalidRequest', { what: 'prefs' });
      }
      s.ui = { ...s.ui, ...(lang ? { lang } : {}), ...(theme ? { theme } : {}), ...(sidebarCollapsed !== undefined ? { sidebarCollapsed } : {}) };
      await saveSettings(p, s);
    },
    // empty: no folder, so no project has a local checkout
    'POST /api/sources/local-repos': async (req) => {
      const { dir } = await body<{ dir: string }>(req);
      await setLocalRepos(dir);
    },
    'POST /api/sources/local-repos/pick': async () => {
      if (!o.pickFolder) throw new HttpError(400, 'invalidRequest', { what: 'folder dialog' });
      const dir = await o.pickFolder();
      if (dir) await setLocalRepos(dir);
    },
    'POST /api/sources/remove': async (req) => {
      const { name } = await body<{ name: string }>(req);
      if (busy) throw new HttpError(409, 'busy', { op: busy }); // a download could be writing its versions
      if (!removeSource(s, name)) throw new HttpError(400, 'onlyProjectsRemovable');
      await saveSettings(p, s);
      await deleteDownloads(p, name);
      await pushState();
    },
  };

  async function setLocalRepos(input: string): Promise<void> {
    const typed = String(input ?? '').trim();
    const dir = process.platform !== 'win32' && (typed === '~' || typed.startsWith('~/')) ? homedir() + typed.slice(1) : typed;
    if (dir && (!isAbsolute(dir) || !(await stat(dir).catch(() => undefined))?.isDirectory())) throw new HttpError(400, 'folderNotFound', { dir: typed });
    if (dir) s.localRepos = resolve(dir);
    else delete s.localRepos;
    findLocalRepos(s, s.localRepos);
    await saveSettings(p, s);
    await pushState();
  }

  const page = (html: string) => withPageData(html, s.ui ?? {}, token);

  const serveStatic = async (res: ServerResponse, urlPath: string) => {
    const root = o.staticDir!;
    let file = normalize(join(root, decodeURIComponent(urlPath)));
    if (!file.startsWith(root + sep) && file !== root) throw new HttpError(404, 'notFound');
    if (!(await stat(file).catch(() => undefined))?.isFile()) file = join(root, 'index.html');
    if (extname(file) !== '.html') {
      res.writeHead(200, { 'Content-Type': TYPES[extname(file)] ?? 'application/octet-stream' });
      res.end(await readFile(file));
      return;
    }
    // without the key, which comes behind # in the address: any program on this computer, also one of
    // another user, can fetch the page; never cached, it carries the stored choices
    res.writeHead(200, { 'Content-Type': TYPES['.html'], 'Cache-Control': 'no-store' });
    res.end(withPageData(await readFile(file, 'utf8'), s.ui ?? {}));
  };

  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    for (const [name, value] of Object.entries(SECURITY_HEADERS)) res.setHeader(name, value);
    try {
      // only under its own name: another site whose name was pointed at this computer (DNS rebinding)
      // would count as the same site to the browser and could read the key from the page
      if (!LOCAL_NAMES.includes(hostName(req.headers.host))) throw new HttpError(403, 'invalidRequest', { what: 'host' });
      if (url.pathname.startsWith('/api/') && (req.headers[TOKEN_HEADER] ?? url.searchParams.get('token')) !== token) {
        throw new HttpError(403, 'invalidRequest', { what: 'token' });
      }
      if (url.pathname === '/api/events') {
        res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
        clients.add(res);
        req.on('close', () => clients.delete(res));
        res.write(`event: state\ndata: ${JSON.stringify(await state())}\n\n`);
        return;
      }
      const route = routes[`${req.method} ${url.pathname}`];
      if (route) {
        const answer = await route(req, url.searchParams);
        if (!(answer instanceof FileAnswer)) return json(res, answer);
        const headers: Record<string, string> = { 'Content-Type': answer.type, 'Cache-Control': 'no-store' };
        if (answer.download) headers['Content-Disposition'] = `attachment; filename*=UTF-8''${encodeURIComponent(answer.download)}`;
        res.writeHead(200, headers);
        res.end(answer.data);
        return;
      }
      if (url.pathname.startsWith('/api/') || !o.staticDir) throw new HttpError(404, 'notFound');
      await serveStatic(res, url.pathname);
    } catch (e) {
      // coded errors are the user's to fix (400 unless said otherwise), anything else is a bug
      const status = e instanceof HttpError ? e.status : e instanceof AppError ? 400 : 500;
      const { message, ...coded } = errorInfo(e);
      json(res, { error: message, ...coded }, status);
    }
  });

  o.appUpdates?.onChange(() => void pushState());
  await poll(true);
  const timer = setInterval(() => void poll().catch(() => {}), o.pollMs ?? 2000);
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(o.port, '127.0.0.1', resolve);
  });
  void autoCheck();
  const autoTimer = o.autoCheckMs ? setInterval(() => void autoCheck(), Math.min(o.autoCheckMs, AUTO_CHECK_TICK_MS)) : undefined;
  const address = server.address();
  const url = `http://localhost:${typeof address === 'object' && address ? address.port : o.port}`;
  return {
    url,
    token,
    open: `${url}/#${TOKEN_HASH}=${token}`,
    page,
    close: () => {
      clearInterval(timer);
      clearInterval(autoTimer);
      for (const c of clients) c.end();
      server.close();
    },
  };
}
