import { mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { request } from 'node:http';
import { delimiter, join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { versionDir } from '../src/core/packages.ts';
import { paths } from '../src/core/paths.ts';
import { PREFS_META, TOKEN_HEADER, TOKEN_META, type AppUpdateView, type BackupView, type ConflictFileView, type KnownRadioView, type LicensesView, type PlanView, type ReleaseChoicesView, type RestorePlanView, type RestoreResultView, type StateView, type UpdateResultView } from '../src/server/api.ts';
import { noteServer, runningServer } from '../src/server/running.ts';
import { oneAtATime, startServer } from '../src/server/server.ts';
import { ApiError, errorText } from '../src/ui/errors.ts';
import { TEXTS } from '../src/ui/texts.ts';
import { makeZip, SDCARD_JSON, tempDir, writeTree } from './helpers.ts';

let url = '';
let token = '';
let close = () => {};
let card = '';
let p = paths('');

// Requests as the page makes them, with the server's key.
const call = (path: string, init: RequestInit & { headers?: Record<string, string> } = {}) =>
  fetch(url + path, { ...init, headers: { ...init.headers, [TOKEN_HEADER]: token } });
const get = async <T>(path: string) => (await call(path)).json() as Promise<T>;
const post = async <T>(path: string, body: unknown) =>
  (await call(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })).json() as Promise<T>;

// The state once the app has read the connected cards.
async function ready(): Promise<StateView> {
  for (let i = 0; i < 300; i++) {
    const state = await get<StateView>('/api/state');
    if (state.radios.every((r) => !r.checking)) return state;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error('still reading the card');
}

beforeAll(async () => {
  p = paths(await tempDir());
  const dir = versionDir(p, 'edgetx-sdcard', 'v2.12.3');
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, 'release.json'), JSON.stringify({ tag: 'v2.12.3', published: '2026-09-01T00:00:00Z', url: '' }));
  await writeFile(join(dir, 'c800x480.zip'), makeZip({ 'WIDGETS/BattAnalog/main.lua': 'b' }));
  await writeFile(join(dir, 'sdcard.json'), SDCARD_JSON);
  card = await tempDir();
  await writeTree(card, { 'RADIO/radio.yml': 'semver: 2.12.3\nboard: tx16smk3\nttsLanguage: "en"\n', 'MODELS/m.yml': 'm' });
  process.env.RADIO_MANAGER_VOLUMES = card;
  const s = await startServer({ paths: p, port: 0, licensesFile: join(p.root, 'THIRD_PARTY_LICENSES.txt'), pollMs: 60_000 });
  url = s.url;
  token = s.token;
  close = s.close;
});

afterAll(() => {
  close();
  delete process.env.RADIO_MANAGER_VOLUMES;
});

describe('server', () => {
  it('shows the connected radio with its selection', async () => {
    const state = await ready();
    expect(state.radios).toHaveLength(1);
    const r = state.radios[0]!;
    expect(r).toMatchObject({ board: 'tx16smk3', name: 'RadioMaster TX16S MK3', firmware: '2.12.3', belowMin: false, updates: ['edgetx-sdcard'] });
    expect(r.sources.find((x) => x.name === 'edgetx-sdcard')).toMatchObject({ on: true, fixed: true, available: 'v2.12.3' });
    expect(state.appUpdate).toBeUndefined();
    expect(state.bootloader).toBeUndefined();
  });

  it('lists the versions of a project and keeps the one chosen until the newest is chosen again', async () => {
    for (const [tag, published] of [['v9.0.0', '2030-01-01T00:00:00Z'], ['v9.1.0', '2030-02-01T00:00:00Z']]) {
      const dir = versionDir(p, 'gps-homer', tag);
      await mkdir(dir, { recursive: true });
      await writeFile(join(dir, 'release.json'), JSON.stringify({ tag, published, url: '' }));
      await writeFile(join(dir, `gps-homer-${tag}.zip`), makeZip({ 'src/SCRIPTS/TOOLS/homer.lua': tag }));
    }
    try {
      await ready();
      const q = `volume=${encodeURIComponent(card)}&source=gps-homer`;
      const list = await get<ReleaseChoicesView>(`/api/radio/versions?${q}`);
      expect(list.more).toBe(true);
      expect(list.versions.length).toBeLessThanOrEqual(5);
      expect(list.versions.slice(0, 2)).toEqual([
        { tag: 'v9.1.0', published: '2030-02-01T00:00:00Z' },
        { tag: 'v9.0.0', published: '2030-01-01T00:00:00Z' },
      ]);
      const homer = async () => (await get<StateView>('/api/state')).radios[0]!.sources.find((x) => x.name === 'gps-homer')!;
      expect((await call('/api/radio/selection', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ volume: card, source: 'gps-homer', on: true, origin: 'release', version: 'v9.0.0' }) })).status).toBe(200);
      expect(await homer()).toMatchObject({ on: true, kept: 'v9.0.0', available: 'v9.0.0', newest: 'v9.1.0' });
      // only projects keep a version, and only from the origin release
      expect((await post<{ code: string }>('/api/radio/selection', { volume: card, source: 'edgetx-sounds', version: 'v2.12.3' })).code).toBe('invalidRequest');
      expect((await post<{ code: string }>('/api/radio/selection', { volume: card, source: 'gps-homer', origin: 'main', version: 'v9.0.0' })).code).toBe('invalidRequest');
      expect((await post<{ code: string }>('/api/radio/selection', { volume: card, source: 'gps-homer', version: '../x' })).code).toBe('invalidRequest');
      await post('/api/radio/selection', { volume: card, source: 'gps-homer', version: null });
      const back = await homer();
      expect(back.kept).toBeUndefined();
      expect(back.available).toBe('v9.1.0');
    } finally {
      await post('/api/radio/selection', { volume: card, source: 'gps-homer', on: false });
      await rm(join(p.packages, 'gps-homer'), { recursive: true, force: true });
    }
  });

  it('says when the drive of a UF2 bootloader is connected', async () => {
    const q = paths(await tempDir());
    const drive = await tempDir();
    await writeTree(drive, { 'INFO_UF2.TXT': 'UF2 Bootloader v2.12.5\nBoard-ID: tx16smk3\n' });
    const before = process.env.RADIO_MANAGER_VOLUMES;
    process.env.RADIO_MANAGER_VOLUMES = drive;
    const srv = await startServer({ paths: q, port: 0, licensesFile: join(q.root, 'none.txt'), pollMs: 60_000 });
    try {
      const state = (await (await fetch(`${srv.url}/api/state`, { headers: { [TOKEN_HEADER]: srv.token } })).json()) as StateView;
      expect(state).toMatchObject({ radios: [], bootloader: true });
    } finally {
      srv.close();
      process.env.RADIO_MANAGER_VOLUMES = before;
    }
  });

  it('sends the open source licenses from the build, or says they are missing', async () => {
    expect(await get('/api/licenses')).toMatchObject({ code: 'licensesMissing' });
    await writeFile(join(p.root, 'THIRD_PARTY_LICENSES.txt'), 'THIRD-PARTY SOFTWARE NOTICES\n');
    expect(await get<LicensesView>('/api/licenses')).toEqual({ text: 'THIRD-PARTY SOFTWARE NOTICES\n' });
  });

  it('plans and runs an update with a backup first', async () => {
    await ready();
    const plan = await post<PlanView>('/api/update/plan', { volume: card });
    expect(plan.counts.add).toBe(1);
    expect(plan.groups.map((g) => g.name)).toEqual(['edgetx-sdcard']);
    const r = await post<UpdateResultView>('/api/update/run', { volume: card, resolutions: {} });
    expect(r).toMatchObject({ written: 1, deleted: 0, kept: 0 });
    expect(r.backup).toMatch(/^\d{4}-\d{2}-\d{2}_\d{4}$/);
    const state = await ready();
    expect(state.radios[0]!.updates).toEqual([]);
    expect(state.radios[0]!.lastBackup).toBe(r.backup);
  });

  it('restores the backup from before the update, backing up first and keeping the restored one', async () => {
    const { lastBackup } = (await ready()).radios[0]!;
    const wrong = await call('/api/restore/plan', { method: 'POST', body: JSON.stringify({ volume: card, board: 'tx15', name: lastBackup }) });
    expect(wrong.status).toBe(400);
    expect(((await wrong.json()) as { code: string }).code).toBe('wrongRadioForBackup');

    // "Restore" does the plan that was shown, so there has to be one
    const noPlan = await call('/api/restore/run', { method: 'POST', body: JSON.stringify({ volume: card, board: 'tx16smk3', name: lastBackup, backupFirst: false }) });
    expect(noPlan.status).toBe(409);
    expect(((await noPlan.json()) as { code: string }).code).toBe('planGone');

    const plan = await post<RestorePlanView>('/api/restore/plan', { volume: card, board: 'tx16smk3', name: lastBackup });
    // the card got its list when the app first read it, before the update
    expect(plan.counts).toEqual({ add: 0, replace: 1, delete: 1 });
    expect(plan.files.map((f) => f.path)).toEqual(['.radio-manager/installed.json', 'WIDGETS/BattAnalog/main.lua']);
    expect(plan.backupFirmware).toBe('2.12.3');

    const r = await post<RestoreResultView>('/api/restore/run', { volume: card, board: 'tx16smk3', name: lastBackup, backupFirst: true });
    expect(r).toMatchObject({ written: 1, deleted: 1 });
    expect(r.backup).toMatch(/^\d{4}-\d{2}-\d{2}_\d{4}(_\d+)?$/);
    const [backups] = await get<BackupView[]>('/api/backups');
    expect(backups!.items.map((i) => i.name)).toEqual(expect.arrayContaining([lastBackup, r.backup]));
    expect((await ready()).radios[0]!.updates).toEqual(['edgetx-sdcard']);
  });

  it('shows the differences of a conflict, and no other file of the card', async () => {
    await ready();
    const file = join(card, 'WIDGETS/BattAnalog/main.lua');
    await mkdir(join(card, 'WIDGETS/BattAnalog'), { recursive: true });
    await writeFile(file, 'mine\n');
    try {
      const plan = await post<PlanView>('/api/update/plan', { volume: card });
      expect(plan.conflicts.map((f) => f.path)).toEqual(['WIDGETS/BattAnalog/main.lua']);
      const diff = await post<ConflictFileView>('/api/update/conflict', { volume: card, path: 'WIDGETS/BattAnalog/main.lua' });
      expect(diff).toEqual({ version: 'v2.12.3', lines: [{ kind: 'del', text: 'mine' }, { kind: 'add', text: 'b' }] });
      const other = await call('/api/update/conflict', { method: 'POST', body: JSON.stringify({ volume: card, path: 'RADIO/radio.yml' }) });
      expect(other.status).toBe(404);
    } finally {
      await rm(file);
    }
  });

  it('labels backups with EdgeTX version and reason, and keeps notes until the backup goes', async () => {
    const [b] = await get<BackupView[]>('/api/backups');
    const restoreBackup = b!.items[0]!;
    const updateBackup = b!.items[1]!;
    expect(updateBackup).toMatchObject({ firmware: '2.12.3', reason: 'update', changes: [{ name: 'edgetx-sdcard', to: 'v2.12.3' }] });
    expect(restoreBackup).toMatchObject({ reason: 'restore', restoredFrom: updateBackup.name });

    await post('/api/backups/note', { board: 'tx16smk3', name: updateBackup.name, note: '  before the new SD content ' });
    expect((await get<BackupView[]>('/api/backups'))[0]!.items[1]!.note).toBe('before the new SD content');
    const long = await call('/api/backups/note', { method: 'POST', body: JSON.stringify({ board: 'tx16smk3', name: updateBackup.name, note: 'x'.repeat(201) }) });
    expect(long.status).toBe(400);
    await post('/api/backups/note', { board: 'tx16smk3', name: updateBackup.name, note: '' });
    expect((await get<BackupView[]>('/api/backups'))[0]!.items[1]!.note).toBeUndefined();

    await post('/api/backups/note', { board: 'tx16smk3', name: restoreBackup.name, note: 'gone soon' });
    await post('/api/backups/delete', { board: 'tx16smk3', name: restoreBackup.name });
    const settings = JSON.parse(await readFile(join(p.root, 'settings.json'), 'utf8')) as { backupInfo: Record<string, Record<string, unknown>> };
    expect(Object.keys(settings.backupInfo.tx16smk3!)).toEqual([updateBackup.name]);
  });

  it('sends errors as codes the interface translates', async () => {
    const res = await call('/api/radio/board', { method: 'POST', body: JSON.stringify({ volume: card, board: 'nope' }) });
    const data = (await res.json()) as { error: string; code: string; params: unknown };
    expect(res.status).toBe(400);
    expect(data).toEqual({ error: 'Unknown radio type: nope', code: 'unknownRadioType', params: { board: 'nope' } });
    const e = new ApiError({ message: data.error, code: 'unknownRadioType', params: data.params });
    expect(errorText(TEXTS.de, e)).toBe('Unbekannter Sendertyp: nope');
    expect(errorText(TEXTS.de, new Error('boom'))).toBe('boom');
  });

  it('checks an own firmware file and flashes one without identification only when confirmed', async () => {
    const upload = (name: string, data: Buffer) => call(`/api/firmware/file?board=tx16s&name=${name}`, { method: 'POST', body: data });
    const odd = (await (await upload('odd.bin', Buffer.alloc(2048, 0xff))).json()) as Record<string, unknown>;
    expect(odd).toEqual({ name: 'odd.bin', size: 2048, method: 'dfu' });
    const unconfirmed = await call('/api/firmware/flash', { method: 'POST', body: JSON.stringify({ board: 'tx16s', file: true }) });
    expect(unconfirmed.status).toBe(400);
    expect(((await unconfirmed.json()) as { code: string }).code).toBe('unknownFirmwareFile');
    const wrong = await upload('mk3.bin', Buffer.from('\0edgetx-tx16smk3-v2.12.5 (0ebe2e98)\0'));
    expect(((await wrong.json()) as { code: string }).code).toBe('wrongFirmwareBoard');
    expect(await get('/api/firmware?board=tx16s')).toMatchObject({ prereleases: [], includePrereleases: false });
  });

  it('refuses unknown routes and paths outside its folders', async () => {
    expect((await call('/api/nothing')).status).toBe(404);
    expect((await call('/api/backups/delete', { method: 'POST', body: JSON.stringify({ board: '..', name: 'x' }) })).status).toBe(400);
    const flash = await call('/api/firmware/flash', { method: 'POST', body: JSON.stringify({ board: 'tx16s', tag: '../../Backups/tx16s/x' }) });
    expect(await flash.json()).toMatchObject({ code: 'invalidRequest', params: { what: 'tag' } });
  });

  it('turns away requests too large, not JSON or with a board every object has as a name', async () => {
    const post = (path: string, body: string) => call(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body });
    // node:http, as fetch keeps sending a body the server no longer reads
    const large = await new Promise<number>((resolve, reject) => {
      const port = new URL(url).port;
      const req = request({ host: '127.0.0.1', port, path: '/api/backups/keep', method: 'POST', headers: { host: `localhost:${port}`, [TOKEN_HEADER]: token } }, (res) => {
        res.resume();
        resolve(res.statusCode ?? 0);
      });
      req.on('error', reject);
      req.end(Buffer.alloc(2 * 1024 * 1024, 120));
    });
    expect(large).toBe(413);
    expect((await post('/api/backups/keep', '{not json')).status).toBe(400);
    for (const board of ['__proto__', 'constructor']) {
      expect((await post('/api/radio/sounds', JSON.stringify({ volume: board, sounds: ['en'] }))).status).toBe(404);
      expect((await post('/api/backups/keep', JSON.stringify({ board, name: '2026-10-01_1200', keep: true }))).status).toBe(400);
      expect((await post('/api/backups/delete', JSON.stringify({ board, name: '2026-10-01_1200' }))).status).toBe(400);
    }
    expect(({} as Record<string, unknown>).sounds).toBeUndefined();
  });

  it('answers only with its key, which comes behind # in the address and not in the page', async () => {
    expect((await fetch(`${url}/api/packages`)).status).toBe(403);
    expect((await fetch(`${url}/api/events`)).status).toBe(403);
    expect((await fetch(`${url}/api/backups/delete`, { method: 'POST', headers: { [TOKEN_HEADER]: 'wrong' }, body: '{}' })).status).toBe(403);
    const events = await fetch(`${url}/api/events?token=${token}`);
    expect(events.status).toBe(200);
    await events.body?.cancel();

    const staticDir = await tempDir();
    await writeFile(join(staticDir, 'index.html'), '<html><head><title>x</title></head></html>');
    const other = await startServer({ paths: p, port: 0, staticDir, pollMs: 60_000 });
    try {
      const page = await fetch(`${other.url}/radio`);
      expect(page.headers.get('cache-control')).toBe('no-store');
      const html = await page.text();
      expect(html).not.toContain(other.token);
      expect(html).not.toContain(TOKEN_META);
      expect(other.open).toBe(`${other.url}/#token=${other.token}`);
      // under Vite in development the key is put into the page
      expect(other.page('<head></head>')).toContain(`<meta name="${TOKEN_META}" content="${other.token}" />`);
      expect(other.token).not.toBe(token);
      // no other site may show the page in a frame, and it loads only its own files
      for (const res of [page, await fetch(`${other.url}/api/packages`, { headers: { [TOKEN_HEADER]: other.token } })]) {
        expect(res.headers.get('x-frame-options')).toBe('DENY');
        expect(res.headers.get('x-content-type-options')).toBe('nosniff');
        expect(res.headers.get('referrer-policy')).toBe('no-referrer');
        expect(res.headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
        expect(res.headers.get('content-security-policy')).toContain("script-src 'self';");
      }
    } finally {
      other.close();
    }
  });

  it('answers only under its own name, so another site pointed at this computer cannot read the key', async () => {
    const staticDir = await tempDir();
    await writeFile(join(staticDir, 'index.html'), '<html><head><title>x</title></head></html>');
    const other = await startServer({ paths: p, port: 0, staticDir, pollMs: 60_000 });
    try {
      const port = new URL(other.url).port;
      // fetch keeps the Host header to itself, node:http sends the one given
      const get = (path: string, host: string) =>
        new Promise<{ status: number; body: string }>((resolve, reject) => {
          const req = request({ host: '127.0.0.1', port, path, headers: { host, [TOKEN_HEADER]: other.token } }, (res) => {
            let body = '';
            res.on('data', (c: Buffer) => (body += c));
            res.on('end', () => resolve({ status: res.statusCode ?? 0, body }));
          });
          req.on('error', reject);
          req.end();
        });
      for (const host of [`localhost:${port}`, `127.0.0.1:${port}`, 'localhost:5173']) {
        expect((await get('/', host)).status).toBe(200);
        expect((await get('/api/packages', host)).status).toBe(200);
      }
      for (const host of [`evil.example:${port}`, `127.0.0.1.evil.example:${port}`, 'evil.example']) {
        const page = await get('/', host);
        expect(page.status).toBe(403);
        expect(page.body).not.toContain(other.token);
        expect((await get('/api/packages', host)).status).toBe(403);
      }
    } finally {
      other.close();
    }
  });

  it('keeps language, theme and the collapsed sidebar and puts them into the page, whatever port it runs on', async () => {
    const staticDir = await tempDir();
    await writeFile(join(staticDir, 'index.html'), '<html><head><title>x</title></head></html>');
    const dataDir = paths(await tempDir());
    const first = await startServer({ paths: dataDir, port: 0, staticDir, pollMs: 60_000 });
    const choose = (prefs: unknown) =>
      fetch(`${first.url}/api/prefs`, { method: 'POST', headers: { [TOKEN_HEADER]: first.token }, body: JSON.stringify(prefs) });
    try {
      expect(await (await fetch(first.url)).text()).toContain(`<meta name="${PREFS_META}" content="{}" />`);
      expect((await choose({ lang: 'de' })).status).toBe(200);
      expect((await choose({ theme: 'dark' })).status).toBe(200);
      expect((await choose({ lang: '../x' })).status).toBe(400);
      expect((await choose({ theme: 'system' })).status).toBe(200);
      expect((await choose({ theme: 'pink' })).status).toBe(400);
      expect((await choose({ sidebarCollapsed: true })).status).toBe(200);
      expect((await choose({ sidebarCollapsed: 'yes' })).status).toBe(400);
    } finally {
      first.close();
    }
    const second = await startServer({ paths: dataDir, port: 0, staticDir, pollMs: 60_000 });
    try {
      expect(await (await fetch(second.url)).text()).toContain(`<meta name="${PREFS_META}" content="{&quot;lang&quot;:&quot;de&quot;,&quot;theme&quot;:&quot;system&quot;,&quot;sidebarCollapsed&quot;:true}" />`);
    } finally {
      second.close();
    }
  });

  it('checks for updates on its own once the last check is an hour old', async () => {
    const real = globalThis.fetch;
    const github = vi.fn(() => Promise.reject(new Error('offline')));
    vi.stubGlobal('fetch', (url: string | URL | Request, init?: RequestInit) => (String(url).startsWith('https://') ? github() : real(url, init)));
    const lastCheck = async (dataDir: ReturnType<typeof paths>) => (JSON.parse(await readFile(dataDir.settings, 'utf8')) as { lastCheck?: string }).lastCheck;
    try {
      const recent = paths(await tempDir());
      const now = new Date().toISOString();
      await mkdir(recent.root, { recursive: true });
      await writeFile(recent.settings, JSON.stringify({ lastCheck: now }));
      const a = await startServer({ paths: recent, port: 0, pollMs: 60_000, autoCheckMs: 3_600_000 });
      await new Promise((r) => setTimeout(r, 200));
      a.close();
      expect(github).not.toHaveBeenCalled();
      expect(await lastCheck(recent)).toBe(now);

      const old = paths(await tempDir());
      await mkdir(old.root, { recursive: true });
      await writeFile(old.settings, JSON.stringify({ lastCheck: '2026-01-01T00:00:00.000Z' }));
      const b = await startServer({ paths: old, port: 0, pollMs: 60_000, autoCheckMs: 3_600_000 });
      await vi.waitFor(async () => expect(await lastCheck(old)).not.toBe('2026-01-01T00:00:00.000Z'), { timeout: 5000 });
      b.close();
      expect(github).toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('finds the running browser server through its note, and only while it answers', async () => {
    const staticDir = await tempDir();
    await writeFile(join(staticDir, 'index.html'), '<html><head></head></html>');
    const file = join(await tempDir(), 'server.json');
    expect(await runningServer(file)).toBeUndefined();
    const s = await startServer({ paths: paths(await tempDir()), port: 0, staticDir, pollMs: 60_000 });
    const forget = await noteServer(file, s.open);
    expect(await runningServer(file)).toBe(s.open);
    // the address carries the key: only this user may read the note
    if (process.platform !== 'win32') expect((await stat(file)).mode & 0o777).toBe(0o600);
    s.close();
    expect(await runningServer(file)).toBeUndefined();
    await forget();
    expect(await readFile(file, 'utf8').catch(() => 'gone')).toBe('gone');
    // a note of a process that is gone counts as no server
    await writeFile(file, JSON.stringify({ url: s.url, pid: 2 ** 22 + 1 }));
    expect(await runningServer(file)).toBeUndefined();
  });

  it('finds the local checkouts in the chosen folder, and none once it is cleared', async () => {
    const folder = await tempDir();
    await mkdir(join(folder, 'edgetx-gps-homer', '.git'), { recursive: true });
    const missing = await call('/api/sources/local-repos', { method: 'POST', body: JSON.stringify({ dir: join(folder, 'nope') }) });
    expect(missing.status).toBe(400);
    expect(((await missing.json()) as { code: string }).code).toBe('folderNotFound');
    expect((await call('/api/sources/local-repos', { method: 'POST', body: JSON.stringify({ dir: 'relative' }) })).status).toBe(400);

    await post('/api/sources/local-repos', { dir: folder });
    let state = await get<StateView>('/api/state');
    expect(state.localRepos).toBe(folder);
    expect(state.sources.filter((x) => x.localDir).map((x) => x.name)).toEqual(['gps-homer']);
    expect(state.pickFolder).toBeUndefined();
    expect((await call('/api/sources/local-repos/pick', { method: 'POST', body: '{}' })).status).toBe(400);

    await post('/api/sources/local-repos', { dir: '' });
    state = await get<StateView>('/api/state');
    expect(state.localRepos).toBeUndefined();
    expect(state.sources.filter((x) => x.localDir)).toEqual([]);
  });
});

describe('app update', () => {
  // a server with app updates as the desktop app gives it; install fails once on request
  const start = async (installable: boolean, fail = false) => {
    let changed = () => {};
    const view: AppUpdateView = { version: '9.0.0', url: 'https://example.com/v9.0.0', installable };
    const s = await startServer({
      paths: paths(await tempDir()),
      port: 0,
      pollMs: 60_000,
      appUpdates: {
        view: () => view,
        onChange: (fn) => (changed = fn),
        install: async () => {
          if (fail) throw new Error('net::ERR_INTERNET_DISCONNECTED');
          view.percent = 50;
          changed();
          view.percent = undefined;
          view.restarting = true;
          changed();
        },
      },
    });
    const ask = (path: string, method = 'GET') => fetch(s.url + path, { method, headers: { [TOKEN_HEADER]: s.token } });
    return { s, ask };
  };

  it('shows a newer release and installs it where the app can', async () => {
    const { s, ask } = await start(true);
    expect(((await (await ask('/api/state')).json()) as StateView).appUpdate).toMatchObject({ version: '9.0.0', installable: true });
    expect((await ask('/api/app-update', 'POST')).status).toBe(200);
    expect(((await (await ask('/api/state')).json()) as StateView).appUpdate?.restarting).toBe(true);
    s.close();
  });

  it('only links to the download where the app cannot install it', async () => {
    const { s, ask } = await start(false);
    const r = await ask('/api/app-update', 'POST');
    expect(r.status).toBe(400);
    expect(((await r.json()) as { code: string }).code).toBe('invalidRequest');
    s.close();
  });

  it('reports a failed download as a code the interface translates', async () => {
    const { s, ask } = await start(true, true);
    const r = await ask('/api/app-update', 'POST');
    expect(r.status).toBe(400);
    expect(((await r.json()) as { code: string }).code).toBe('appUpdateFailed');
    expect(((await (await ask('/api/state')).json()) as StateView).busy).toBeUndefined();
    s.close();
  });
});

describe('oneAtATime', () => {
  it('makes up for a forced call that came while one ran, and drops a plain one', async () => {
    const calls: boolean[] = [];
    let release = () => {};
    const call = oneAtATime(async (force) => {
      calls.push(force);
      if (calls.length === 1) await new Promise<void>((r) => (release = r));
    });
    const first = call();
    await call(true);
    await call();
    expect(calls).toEqual([false]);
    release();
    await first;
    expect(calls).toEqual([false, true]);
  });
});

describe('two radios of the same type', () => {
  it('marks backups of the connected SD card, names it, and asks before restoring one of another card', async () => {
    const q = paths(await tempDir());
    const radio = await tempDir();
    await writeTree(radio, { 'RADIO/radio.yml': 'semver: 2.12.3\nboard: tx16smk3\nttsLanguage: "en"\n', 'MODELS/m.yml': 'm' });
    // a backup from before cards had an id
    await writeTree(join(q.backups, 'tx16smk3', '2026-10-01_1200'), { 'RADIO/radio.yml': 'semver: 2.12.3\nboard: tx16smk3\n', 'MODELS/m.yml': 'm' });
    const before = process.env.RADIO_MANAGER_VOLUMES;
    process.env.RADIO_MANAGER_VOLUMES = [before, radio].filter(Boolean).join(delimiter); // the other test card stays connected
    const srv = await startServer({ paths: q, port: 0, licensesFile: join(q.root, 'none.txt'), pollMs: 60_000 });
    const req = (path: string, body?: unknown) =>
      fetch(srv.url + path, { method: body ? 'POST' : 'GET', headers: { [TOKEN_HEADER]: srv.token, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    try {
      const mine = async () => ((await (await req('/api/state')).json()) as StateView).radios.find((r) => r.volume === radio);
      const all = async () => ((await (await req('/api/state')).json()) as StateView).radios;
      for (let i = 0; i < 300 && !(await all()).every((r) => r.checking === false); i++) await new Promise((r) => setTimeout(r, 10));
      // two cards of this type connected: without names both go by their type, no part of the id
      expect((await all()).map((r) => r.label)).toEqual(['tx16smk3', 'tx16smk3']);
      // each card keeps its own choice
      const sounds = async (volume: string) => (await all()).find((r) => r.volume === volume)!.sources.find((x) => x.name === 'edgetx-sounds')!.on;
      expect(await sounds(card)).toBe(true);
      expect((await req('/api/radio/selection', { volume: radio, source: 'edgetx-sounds', on: false })).status).toBe(200);
      expect(await sounds(radio)).toBe(false);
      expect(await sounds(card)).toBe(true);
      const made = (await (await req('/api/backup', { volume: radio })).json()) as string;
      // the last backup and the count on the radio page are those of this SD card
      const view = async (volume: string) => (await all()).find((r) => r.volume === volume)!;
      expect(await view(radio)).toMatchObject({ lastBackup: made, backups: 2 }); // its own and the one without an id
      expect((await view(card)).lastBackup).not.toBe(made);
      // one entry per SD card, each with only its own backups; the one without an id under its type
      const groups = (await (await req('/api/backups')).json()) as BackupView[];
      const ofRadio = groups.find((g) => g.volume === radio)!;
      expect(ofRadio).toMatchObject({ board: 'tx16smk3', type: 'tx16smk3', cardId: expect.any(String) });
      expect(ofRadio.items.map((i) => i.name)).toEqual([made]);
      expect(groups.find((g) => g.volume === card)!.items.map((i) => i.name)).not.toContain(made);
      expect(groups.find((g) => g.unknown && g.board === 'tx16smk3')).toMatchObject({ key: 'tx16smk3', items: [{ name: '2026-10-01_1200' }] });
      expect(groups.findIndex((g) => g.unknown)).toBeGreaterThan(groups.findIndex((g) => g.volume)); // connected cards first

      expect((await req('/api/radio/name', { volume: radio, name: 'Mk3 Wing' })).status).toBe(200);
      expect(await mine()).toMatchObject({ label: 'Mk3 Wing', cardName: 'Mk3 Wing' });
      expect((await req('/api/radio/name', { volume: radio, name: 'Mk3 Wing', pilot: 'Alex' })).status).toBe(200);
      expect(await mine()).toMatchObject({ cardName: 'Mk3 Wing', cardPilot: 'Alex' });
      expect((await req('/api/radio/name', { volume: radio, name: 'x', pilot: 'p'.repeat(41) })).status).toBe(400);

      // the radios page: both connected, named as the card is; a connected radio can't be forgotten
      const known = (await (await req('/api/radios')).json()) as KnownRadioView[];
      const wing = known.find((r) => r.volume === radio)!;
      expect(wing).toMatchObject({ name: 'Mk3 Wing', pilot: 'Alex', type: 'tx16smk3', backups: 1 });
      expect(known.filter((r) => r.volume)).toHaveLength(2);
      const forget = await req('/api/radios/forget', { key: wing.key });
      expect(forget.status).toBe(409);
      expect(await forget.json()).toMatchObject({ code: 'radioConnected' });

      // the backup as if from the other radio of this type
      await writeFile(join(q.backups, 'tx16smk3', made, '.radio-manager', 'radio.json'), '{"id":"another-card-1"}');
      const plan = async (name: string) => ((await (await req('/api/restore/plan', { volume: radio, board: 'tx16smk3', name })).json()) as RestorePlanView).origin;
      expect(await plan(made)).toBe('other');
      expect(await plan('2026-10-01_1200')).toBe('unknown');
      const refused = await req('/api/restore/run', { volume: radio, board: 'tx16smk3', name: made, backupFirst: false });
      expect(((await refused.json()) as { code: string }).code).toBe('backupFromOtherCard');
      expect(await plan(made)).toBe('other'); // the plan shown last is the one that runs
      expect((await req('/api/restore/run', { volume: radio, board: 'tx16smk3', name: made, backupFirst: false, otherCard: true })).status).toBe(200);
      expect(JSON.parse(await readFile(join(radio, '.radio-manager', 'radio.json'), 'utf8'))).toMatchObject({ name: 'Mk3 Wing' });
    } finally {
      srv.close();
      process.env.RADIO_MANAGER_VOLUMES = before;
    }
  });
});
