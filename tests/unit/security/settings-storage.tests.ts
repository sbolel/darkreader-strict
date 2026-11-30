import UserStorage from '../../../src/background/user-storage';
import {readSyncStorage, writeSyncStorage} from '../../../src/background/utils/extension-api';
import {DEFAULT_SETTINGS, DEFAULT_THEME} from '../../../src/defaults';
import type {UserSettings} from '../../../src/definitions';
import {readSettingsBackup, writeSettingsBackup} from '../../../src/ui/options/advanced/settings-backup';

const runtime: {lastError?: {message: string}} = {};

class StorageArea {
    records: Record<string, any> = {};
    reads: Array<string[] | null> = [];
    lastSet: Record<string, any> = {};
    QUOTA_BYTES_PER_ITEM = 128;
    QUOTA_BYTES = 102400;
    MAX_ITEMS = 512;
    failSet = false;
    failRemove = false;
    pauseSet?: (commit: () => void) => void;
    beforeRemove?: () => void;

    constructor(private enforceQuota: boolean) {}

    get(keys: string[] | null, done: (data: Record<string, any>) => void) {
        this.reads.push(keys);
        const selected = keys ?? Object.keys(this.records);
        done(structuredClone(Object.fromEntries(selected.filter((key) => key in this.records).map((key) => [key, this.records[key]]))));
    }

    getKeys(done: (keys: string[]) => void) {
        done(Object.keys(this.records));
    }

    private fail(done: () => void) {
        runtime.lastError = {message: 'Simulated storage failure'};
        done();
        delete runtime.lastError;
    }

    set(values: Record<string, any>, done: () => void) {
        const commit = () => {
            const merged = {...this.records, ...values};
            const size = ([key, value]: [string, any]) => Buffer.byteLength(key) + Buffer.byteLength(JSON.stringify(value));
            const overQuota = this.enforceQuota && (
                Object.entries(values).some((entry) => size(entry) > this.QUOTA_BYTES_PER_ITEM) ||
                Object.keys(merged).length > this.MAX_ITEMS ||
                Object.entries(merged).reduce((sum, entry) => sum + size(entry), 0) > this.QUOTA_BYTES
            );
            if (this.failSet || overQuota) {
                this.failSet = false;
                this.fail(done);
                return;
            }
            Object.assign(this.records, structuredClone(values));
            this.lastSet = structuredClone(values);
            done();
        };
        if (this.pauseSet) {
            const pause = this.pauseSet;
            this.pauseSet = undefined;
            pause(commit);
        } else {
            commit();
        }
    }

    remove(keys: string[], done: () => void) {
        this.beforeRemove?.();
        if (this.failRemove) {
            this.failRemove = false;
            this.fail(done);
            return;
        }
        keys.forEach((key) => delete this.records[key]);
        done();
    }
}

let local: StorageArea;
let sync: StorageArea;
const originalChrome = globalThis.chrome;
const originalSettings = UserStorage.settings;

beforeEach(() => {
    jest.useFakeTimers();
    local = new StorageArea(false);
    sync = new StorageArea(true);
    globalThis.chrome = {runtime, storage: {local, sync}} as unknown as typeof chrome;
    local.records.schemeVersion = 2;
    Reflect.deleteProperty(UserStorage, 'settings');
});

afterEach(() => {
    globalThis.chrome = originalChrome;
    UserStorage.settings = originalSettings;
    jest.useRealTimers();
    jest.restoreAllMocks();
});

async function save() {
    const result = UserStorage.saveSettings();
    await jest.advanceTimersByTimeAsync(1000);
    return result;
}

const sites = Array.from({length: 32}, (_, index) => `fixture-${index}.example.test`);

test('backup and direct worker updates use only public fields, preserving private local records', async () => {
    local.records.dev_dynamic_theme_fixes = 'existing worker fixture';
    await UserStorage.loadSettings();
    const publicSettings = {
        ...UserStorage.settings, enabled: false, enabledFor: sites,
        presets: [{id: 'test', name: 'Sample', urls: ['example.test'], theme: DEFAULT_THEME}],
    };
    const backup = {
        ...publicSettings, dev_dynamic_theme_fixes: 'import fixture', unknownField: 'outer note',
        theme: {...DEFAULT_THEME, note: 'nested note'},
        automation: {...DEFAULT_SETTINGS.automation, note: 'nested note'},
        time: {...DEFAULT_SETTINGS.time, note: 'nested note'},
        location: {...DEFAULT_SETTINGS.location, note: 'nested note'},
        presets: publicSettings.presets.map((preset) => ({...preset, note: 'extra', theme: {...preset.theme, note: 'extra'}})),
        customThemes: publicSettings.customThemes.map((custom) => ({...custom, note: 'extra', theme: {...custom.theme, note: 'extra'}})),
    };
    const expectedImport: Partial<UserSettings> = {...publicSettings};
    delete expectedImport.syncSettings;
    expect(readSettingsBackup(JSON.stringify(backup))).toEqual({settings: expectedImport, errors: []});
    expect(JSON.parse(writeSettingsBackup(backup))).toEqual(publicSettings);
    UserStorage.set(backup);
    await save();
    expect(UserStorage.settings).toEqual(publicSettings);
    expect(local.records).toEqual({...publicSettings, dev_dynamic_theme_fixes: 'existing worker fixture'});

    UserStorage.set({theme: {brightness: 112}, time: {activation: '13:00'}} as UserSettings);
    expect(UserStorage.settings.theme).toEqual({...DEFAULT_THEME, brightness: 112});
    expect(UserStorage.settings.time).toEqual({...DEFAULT_SETTINGS.time, activation: '13:00'});
});

test('invalid file, field, and list diagnostics omit imported values and JSON source', () => {
    const marker = 'private fixture contents';
    for (const input of [`{${marker}`, JSON.stringify({enabled: marker}), JSON.stringify({enabledFor: [{note: marker}]})]) {
        const {errors} = readSettingsBackup(input);
        expect(errors.length).toBeGreaterThan(0);
        expect(errors.join(' ')).not.toContain(marker);
    }
});

test.each([true, false])('shrinking a synced list removes used and legacy orphan fragments (getKeys %s)', async (getKeys) => {
    if (!getKeys) {
        Object.assign(sync, {getKeys: undefined});
    }
    Object.assign(sync.records, {worker_fixture: 'private', enabledFor_e0: 'old orphan', enabledFor_00: 'unrelated key'});
    await UserStorage.loadSettings();
    UserStorage.set({syncSettings: true, enabledFor: sites});
    await save();
    expect(sync.records.enabledFor.__meta_split_count).toBeGreaterThan(1);
    expect(UserStorage.settings.enabledFor).toEqual(sites);
    expect(JSON.parse(writeSettingsBackup(UserStorage.settings)).enabledFor).toEqual(sites);
    expect(sync.records.enabledFor_e0).toBeUndefined();
    expect(await readSyncStorage({enabledFor: []})).toEqual({enabledFor: sites});

    UserStorage.set({enabledFor: ['retained.example.test']});
    await save();
    expect(Object.keys(sync.records).filter((key) => key.startsWith('enabledFor_'))).toEqual(['enabledFor_00']);
    expect(sync.records.worker_fixture).toBe('private');
    expect(sync.reads.includes(null)).toBe(!getKeys);
    expect(local.reads.includes(null)).toBe(false);
    sync.reads.length = 0;
    Reflect.deleteProperty(UserStorage, 'settings');
    await UserStorage.loadSettings();
    expect(sync.reads.every((query) => Array.isArray(query) && !query.includes('worker_fixture'))).toBe(true);
    const exported = JSON.parse(writeSettingsBackup(UserStorage.settings));
    expect(exported.enabledFor).toEqual(['retained.example.test']);
    expect(exported).not.toHaveProperty('worker_fixture');
});

test('rejected replacement preserves the previous snapshot, and cleanup can be retried after a committed replacement', async () => {
    const large = {enabledFor: sites, theme: {stylesheet: '/* "é😀" */'.repeat(48)}};
    await writeSyncStorage(large);
    const initial = structuredClone(sync.records);
    const oldFragment = `enabledFor_${initial.enabledFor.__meta_split_id}_0`;
    sync.failSet = true;
    await expect(writeSyncStorage({enabledFor: []})).rejects.toThrow();
    expect(sync.records).toEqual(initial);
    expect(await readSyncStorage({enabledFor: [], theme: {}})).toEqual(large);

    sync.failRemove = true;
    await expect(writeSyncStorage({enabledFor: []})).rejects.toThrow();
    expect(await readSyncStorage({enabledFor: []})).toEqual({enabledFor: []});
    expect(sync.records[oldFragment]).toBeDefined();
    await writeSyncStorage({enabledFor: []});
    expect(sync.records[oldFragment]).toBeUndefined();
    expect(await readSyncStorage({theme: {}})).toEqual({theme: large.theme});
});

test('cleanup of a shorter replacement leaves another profile’s newly published generation readable', async () => {
    await writeSyncStorage({enabledFor: sites});
    const common = structuredClone(sync.records);
    const expanded = [...sites, ...sites.map((site) => `second-${site}`)];
    await writeSyncStorage({enabledFor: expanded});
    const otherProfile = structuredClone(sync.records);
    expect(otherProfile.enabledFor.__meta_split_id).not.toBe(common.enabledFor.__meta_split_id);

    sync.records = common;
    // The other profile's set arrives after our root is replaced and before cleanup.
    sync.beforeRemove = () => Object.assign(sync.records, otherProfile);
    await writeSyncStorage({enabledFor: []});
    expect(await readSyncStorage({enabledFor: []})).toEqual({enabledFor: expanded});
});

test.each([true, false])('concurrent publications from one snapshot reclaim losing site text on a subsequent save (getKeys %s)', async (getKeys) => {
    if (!getKeys) {
        Object.assign(sync, {getKeys: undefined});
    }
    await writeSyncStorage({enabledFor: sites});
    const common = structuredClone(sync.records);
    const losing = sites.map((site) => `losing-${site}`);
    const winning = sites.map((site) => `winning-${site}`);
    await writeSyncStorage({enabledFor: losing});
    const firstWrite = sync.lastSet;
    sync.records = structuredClone(common);
    await writeSyncStorage({enabledFor: winning});
    const secondWrite = sync.lastSet;
    // Replay the two independent storage.set batches. Neither writer observed
    // the other generation when preparing its publication.
    sync.records = {...common, ...firstWrite, ...secondWrite, worker_fixture: 'preserve'};
    expect(JSON.stringify(sync.records)).toContain('losing-fixture-0');
    expect(await readSyncStorage({enabledFor: []})).toEqual({enabledFor: winning});
    await writeSyncStorage({enabledFor: winning});
    expect(JSON.stringify(sync.records)).not.toContain('losing-fixture-0');
    expect(await readSyncStorage({enabledFor: []})).toEqual({enabledFor: winning});
    expect(sync.records.worker_fixture).toBe('preserve');
    await writeSyncStorage({enabledFor: []});
    expect(sync.records).toEqual({enabledFor: [], worker_fixture: 'preserve'});
});

test('unchanged large fields retain their published generation on unrelated saves', async () => {
    await writeSyncStorage({enabledFor: sites});
    const initial = structuredClone(sync.records);
    await writeSyncStorage({enabledFor: sites, enabled: false});
    expect(sync.records).toEqual({...initial, enabled: false});
});

test('a replacement exceeding aggregate sync quota leaves the last complete generation and falls back locally', async () => {
    await UserStorage.loadSettings();
    UserStorage.set({syncSettings: true, enabledFor: sites});
    await save();
    const usage = Object.entries(sync.records).reduce((sum, [key, value]) => sum + Buffer.byteLength(key) + Buffer.byteLength(JSON.stringify(value)), 0);
    sync.QUOTA_BYTES = usage + 64;
    const updated = sites.map((site) => `new-${site}`);
    UserStorage.set({enabledFor: updated});
    await save();
    expect(local.records.enabledFor).toEqual(updated);
    expect(local.records.syncSettings).toBe(false);
    expect(await readSyncStorage({enabledFor: []})).toEqual({enabledFor: sites});
});

test('legacy synced fragments load and are retired when replaced with generation-scoped fragments', async () => {
    const serialized = JSON.stringify(sites);
    Object.assign(sync.records, {
        enabledFor: {__meta_split_count: 2},
        enabledFor_0: serialized.slice(0, 100),
        enabledFor_1: serialized.slice(100),
    });
    expect(await readSyncStorage({enabledFor: []})).toEqual({enabledFor: sites});
    await writeSyncStorage({enabledFor: sites});
    expect(sync.records.enabledFor.__meta_split_id).toBeDefined();
    expect(sync.records.enabledFor_0).toBeUndefined();
    expect(sync.records.enabledFor_1).toBeUndefined();
    expect(await readSyncStorage({enabledFor: []})).toEqual({enabledFor: sites});
});

test('sync failure writes an unencoded local backup with sync disabled and permits a subsequent retry', async () => {
    await UserStorage.loadSettings();
    UserStorage.set({syncSettings: true, enabledFor: sites});
    sync.failSet = true;
    await save();
    expect(local.records.syncSettings).toBe(false);
    expect(local.records.enabledFor).toEqual(sites);
    expect(UserStorage.settings.syncSettings).toBe(false);
    expect(UserStorage.settings.enabledFor).toEqual(sites);
    Reflect.deleteProperty(UserStorage, 'settings');
    await UserStorage.loadSettings();
    expect(JSON.parse(writeSettingsBackup(UserStorage.settings)).enabledFor).toEqual(sites);
    UserStorage.set({syncSettings: true});
    await UserStorage.saveSyncSetting(true);
    expect(local.records.syncSettings).toBe(true);
    expect(await readSyncStorage({enabledFor: []})).toEqual({enabledFor: sites});
});

test('a save requested while storage is busy commits the newest settings after the first write', async () => {
    await UserStorage.loadSettings();
    let finishFirst: () => void;
    sync.pauseSet = (commit) => finishFirst = commit;
    UserStorage.set({syncSettings: true, enabledFor: sites});
    const first = UserStorage.saveSettings();
    await jest.advanceTimersByTimeAsync(1000);
    expect(finishFirst!).toBeDefined();
    UserStorage.set({enabledFor: ['latest.example.test']});
    const second = UserStorage.saveSettings();
    await jest.advanceTimersByTimeAsync(1000);
    finishFirst!();
    await Promise.all([first, second]);
    expect(await readSyncStorage({enabledFor: []})).toEqual({enabledFor: ['latest.example.test']});
    expect(sync.records.enabledFor_0).toBeUndefined();
});

test('legacy sync-encoded local fallback restores the list and older automation settings', async () => {
    const serialized = JSON.stringify(sites);
    Object.assign(local.records, {
        enabledFor: {__meta_split_count: 2},
        enabledFor_0: serialized.slice(0, 100),
        enabledFor_1: serialized.slice(100),
        automation: 'time',
        automationBehaviour: 'Scheme',
    });
    await UserStorage.loadSettings();
    expect(UserStorage.settings.enabledFor).toEqual(sites);
    expect(UserStorage.settings.automation).toEqual({enabled: true, mode: 'time', behavior: 'Scheme'});
    expect(JSON.parse(writeSettingsBackup(UserStorage.settings))).not.toHaveProperty('automationBehaviour');
    UserStorage.set({enabledFor: ['kept.example.test']});
    await save();
    expect(local.records.enabledFor).toEqual(['kept.example.test']);
    expect(local.records.enabledFor_0).toBeUndefined();
    expect(local.records.enabledFor_1).toBeUndefined();
});

test.each([0, -1, 1.5, 512, Number.MAX_SAFE_INTEGER, '2'])('invalid legacy count %s is rejected before requesting fragments', async (count) => {
    jest.spyOn(console, 'error').mockImplementation(() => {});
    sync.records.enabledFor = {__meta_split_count: count};
    expect(await readSyncStorage({enabledFor: []})).toBeNull();
    expect(sync.reads).toEqual([['enabledFor']]);
});

test.each([undefined, {invalid: true}, 'private invalid record'])('missing, non-string and malformed fragments return a value-free diagnostic', async (fragment) => {
    const error = jest.spyOn(console, 'error').mockImplementation(() => {});
    sync.records.enabledFor = {__meta_split_count: 1};
    if (fragment !== undefined) {
        sync.records.enabledFor_0 = fragment;
    }
    expect(await readSyncStorage({enabledFor: []})).toBeNull();
    expect(error).toHaveBeenCalledWith('Could not read synchronized settings');
});


test.each([false, true])('import keeps the destination sync setting (%s)', async (syncSettings) => {
    local.records.syncSettings = syncSettings;
    if (syncSettings) {
        Object.assign(sync.records, {syncSettings, schemeVersion: 2});
    }
    await UserStorage.loadSettings();
    expect(UserStorage.settings.syncSettings).toBe(syncSettings);
    const {settings, errors} = readSettingsBackup(JSON.stringify({syncSettings: !syncSettings, enabledFor: sites}));
    expect(errors).toEqual([]);
    UserStorage.set(settings);
    await save();
    expect(UserStorage.settings.syncSettings).toBe(syncSettings);
    expect(UserStorage.settings.enabledFor).toEqual(sites);
    if (!syncSettings) {
        expect(sync.records.enabledFor).toBeUndefined();
    }
});
