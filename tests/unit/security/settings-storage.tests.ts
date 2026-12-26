import UserStorage from '../../../src/background/user-storage';
import {readLocalSettings, readSyncStorage, writeSyncStorage} from '../../../src/background/utils/extension-api';
import * as logger from '../../../src/background/utils/log';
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
    failGet = false;
    failSet = false;
    failRemove = false;
    pauseSet?: (commit: () => void) => void;
    afterInventory?: () => void;
    beforeRemove?: () => void;

    constructor(private enforceQuota: boolean) {}

    get(keys: string[] | null, done: (data: Record<string, any>) => void) {
        this.reads.push(keys);
        if (this.failGet) {
            this.fail(() => done({}));
            return;
        }
        const selected = keys ?? Object.keys(this.records);
        done(structuredClone(Object.fromEntries(selected.filter((key) => key in this.records).map((key) => [key, this.records[key]]))));
        if (keys === null) {
            this.afterInventory?.();
        }
    }

    getKeys(done: (keys: string[]) => void) {
        done(Object.keys(this.records));
        this.afterInventory?.();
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


test.each([
    ['missing fragment', {__meta_split_count: 2}],
    ['invalid count', {__meta_split_count: -1}],
    ['invalid generation', {__meta_split_count: 1, __meta_split_id: 'invalid'}],
    ['invalid JSON', {__meta_split_count: 1}],
])('local recovery keeps healthy settings and preserves the unreadable field (%s)', async (_case, metadata) => {
    const exclusion = 'excluded.example.test';
    Object.assign(local.records, {
        enabled: false,
        disabledFor: [exclusion],
        enabledFor: metadata,
        enabledFor_0: '[',
    });
    await UserStorage.loadSettings();
    UserStorage.set({theme: {...UserStorage.settings.theme, contrast: 135}});
    await save();
    expect(local.lastSet).not.toHaveProperty('enabledFor');
    expect(local.records).toMatchObject({enabledFor: metadata, enabledFor_0: '['});
    Reflect.deleteProperty(UserStorage, 'settings');
    await UserStorage.loadSettings();
    expect(UserStorage.settings).toMatchObject({enabled: false, disabledFor: [exclusion], theme: {contrast: 135}});

    UserStorage.set({enabledFor: ['replacement.example.test']});
    await save();
    expect(local.records.enabledFor).toEqual(['replacement.example.test']);
    expect(local.records).not.toHaveProperty('enabledFor_0');
});

test('a damaged large local field cannot consume the fragment budget of a healthy list', async () => {
    const excluded = ['excluded.example.test'];
    Object.assign(local.records, {
        enabled: false,
        enabledFor: {__meta_split_count: sync.MAX_ITEMS - 1},
        disabledFor: {__meta_split_count: 1},
        disabledFor_0: JSON.stringify(excluded),
    });
    await UserStorage.loadSettings();
    expect(UserStorage.settings).toMatchObject({enabled: false, disabledFor: excluded});
    UserStorage.set({theme: {...UserStorage.settings.theme, contrast: 132}});
    await save();
    expect(local.lastSet).not.toHaveProperty('enabledFor');
    expect(local.records.disabledFor).toEqual(excluded);
});

test('a local storage read failure prevents saving and can be retried', async () => {
    const original = {schemeVersion: 2, enabled: false, disabledFor: ['excluded.example.test']};
    local.records = structuredClone(original);
    local.failGet = true;
    await expect(UserStorage.loadSettings()).rejects.toThrow('Could not read settings storage');
    const recovery = UserStorage.loadSettingsWithRetry();
    await save();
    expect(local.lastSet).toEqual({});
    expect(local.records).toEqual(original);

    local.failGet = false;
    await jest.advanceTimersByTimeAsync(1000);
    await recovery;
    expect(UserStorage.settings).toMatchObject(original);
});

test('theme colors survive an imported backup, save, reload and export across theme scopes', async () => {
    const backup = {
        theme: {darkSchemeBackgroundColor: '#abc', scrollbarColor: '', selectionColor: 'auto'},
        presets: [{id: 'palette', name: 'Palette', urls: ['preset.example.test'], theme: {
            contrast: 137,
            darkSchemeBackgroundColor: '#abc',
            lightSchemeTextColor: '#abcd',
            darkSchemeTextColor: 'rgb(1px 2px 3px)',
        }}],
        customThemes: [{url: ['custom.example.test'], theme: {
            darkSchemeBackgroundColor: '#abc',
            lightSchemeTextColor: 'rgba(12, 34, 56, 0.5)',
            scrollbarColor: 'hsl(420deg 100% 50%)',
        }}],
    };
    const {settings, errors, warnings} = readSettingsBackup(JSON.stringify(backup));
    expect(errors).toEqual([]);
    expect(warnings).toEqual(['Reset invalid color in "darkSchemeTextColor"']);
    await UserStorage.loadSettings();
    UserStorage.set(settings);
    await save();
    Reflect.deleteProperty(UserStorage, 'settings');
    await UserStorage.loadSettings();
    const exported = JSON.parse(writeSettingsBackup(UserStorage.settings));
    expect(exported).toMatchObject({
        theme: {darkSchemeBackgroundColor: '#aabbcc', scrollbarColor: '', selectionColor: 'auto'},
        presets: [{id: 'palette', name: 'Palette', urls: ['preset.example.test'], theme: {
            contrast: 137,
            darkSchemeBackgroundColor: '#aabbcc',
            lightSchemeTextColor: '#aabbccdd',
            darkSchemeTextColor: DEFAULT_THEME.darkSchemeTextColor,
        }}],
        customThemes: [{url: ['custom.example.test'], theme: {
            darkSchemeBackgroundColor: '#aabbcc',
            lightSchemeTextColor: '#0c223880',
            scrollbarColor: '#ffff00',
        }}],
    });
});

test('an unassigned named preset survives a fresh settings load and export', async () => {
    await UserStorage.loadSettings();
    const preset = {id: 'preserved', name: 'Theme fixture', urls: [], theme: {...DEFAULT_THEME, contrast: 137}};
    UserStorage.set({presets: [preset]});
    await save();

    Reflect.deleteProperty(UserStorage, 'settings');
    await UserStorage.loadSettings();
    expect(UserStorage.settings.presets).toEqual([preset]);
    expect(JSON.parse(writeSettingsBackup(UserStorage.settings)).presets).toEqual([preset]);
});


function legacySiteLists() {
    return {
        schemeVersion: 1,
        siteList: {__meta_split_count: 2},
        siteList_0: '["legacy-excluded-one.',
        siteList_1: 'example.test","legacy-excluded-two.example.test"]',
        siteListEnabled: {__meta_split_count: 2},
        siteListEnabled_0: '["legacy-included.',
        siteListEnabled_1: 'example.test"]',
        applyToListedOnly: false,
        siteList_00: 'unrelated lookalike',
        worker_fixture: 'unrelated local record',
    };
}

test('a missing pre-v2 fragment lets healthy settings load and defers retiring the legacy lists', async () => {
    const original = legacySiteLists();
    Object.assign(local.records, original, {enabled: false});
    delete local.records.siteListEnabled_1;
    const excluded = ['legacy-excluded-one.example.test', 'legacy-excluded-two.example.test'];

    await UserStorage.loadSettings();
    expect(UserStorage.settings).toMatchObject({enabled: false, disabledFor: excluded});
    expect(local.records.siteListEnabled).toEqual(original.siteListEnabled);
    UserStorage.set({theme: {...UserStorage.settings.theme, contrast: 131}});
    await save();
    expect(local.lastSet).not.toHaveProperty('enabledFor');
    expect(local.records).toMatchObject({
        schemeVersion: 1, siteList: original.siteList, siteListEnabled: original.siteListEnabled, siteListEnabled_0: original.siteListEnabled_0,
    });

    Reflect.deleteProperty(UserStorage, 'settings');
    local.records.siteListEnabled_1 = original.siteListEnabled_1;
    await UserStorage.loadSettings();
    expect(UserStorage.settings).toMatchObject({
        schemeVersion: 2, enabled: false, enabledFor: ['legacy-included.example.test'], disabledFor: excluded, theme: {contrast: 131},
    });
    expect(local.records).not.toHaveProperty('siteListEnabled_0');
});

test.each([true, false])('local migration retires split pre-v2 site lists after saving the replacements (getKeys %s)', async (getKeys) => {
    if (!getKeys) {
        Object.assign(local, {getKeys: undefined});
    }
    Object.assign(local.records, legacySiteLists());
    await UserStorage.loadSettings();
    expect(UserStorage.settings).toMatchObject({
        schemeVersion: 2,
        disabledFor: ['legacy-excluded-one.example.test', 'legacy-excluded-two.example.test'],
        enabledFor: ['legacy-included.example.test'],
    });
    UserStorage.set({enabledFor: [], disabledFor: []});
    await save();
    expect(JSON.stringify(local.records)).not.toContain('legacy-');
    for (const key of ['siteList', 'siteList_0', 'siteList_1', 'siteListEnabled', 'siteListEnabled_0', 'siteListEnabled_1', 'applyToListedOnly']) {
        expect(local.records).not.toHaveProperty(key);
    }
    expect(local.records).toMatchObject({siteList_00: 'unrelated lookalike', worker_fixture: 'unrelated local record'});
    expect(local.reads.includes(null)).toBe(false);
});

test('a failed local migration write preserves the sources and interrupted cleanup retries after load', async () => {
    const original = legacySiteLists();
    local.records = structuredClone(original);
    local.failSet = true;
    await expect(UserStorage.loadSettings()).rejects.toThrow('Could not write settings storage');
    expect(local.records).toEqual(original);

    local.failRemove = true;
    await UserStorage.loadSettings();
    const migrated = ['legacy-included.example.test'];
    expect(UserStorage.settings.enabledFor).toEqual(migrated);
    expect(local.records).toMatchObject({schemeVersion: 2, enabledFor: migrated, siteListEnabled_0: original.siteListEnabled_0});

    Reflect.deleteProperty(UserStorage, 'settings');
    await UserStorage.loadSettings();
    expect(UserStorage.settings.enabledFor).toEqual(migrated);
    expect(local.records).not.toHaveProperty('siteListEnabled_0');
    expect(local.records).not.toHaveProperty('siteList_1');
    expect(local.records.siteList_00).toBe('unrelated lookalike');
});

test.each([true, false])('already-migrated local profiles retire orphan-only legacy fragments (getKeys %s)', async (getKeys) => {
    if (!getKeys) {
        Object.assign(local, {getKeys: undefined});
    }
    local.records = {
        schemeVersion: 2,
        siteList_0: 'legacy orphan',
        siteListEnabled_1: 'another legacy orphan',
        siteList_00: 'unrelated lookalike',
        disabledFor: ['current.example.test'],
    };
    await UserStorage.loadSettings();
    expect(local.records).toEqual({schemeVersion: 2, siteList_00: 'unrelated lookalike', disabledFor: ['current.example.test']});
});

test('shrinking an immutable snapshot cannot remove a similarly named field or a concurrent publication', async () => {
    const values = Object.freeze({enabledFor: Object.freeze(sites.map((site) => `"東京" 😀 ${site}`))});
    sync.records.enabledFor_notes = 'unrelated';
    const publish = jest.spyOn(sync, 'set');
    await writeSyncStorage(values);
    expect(publish).toHaveBeenCalledTimes(1);
    const other = sync.lastSet;
    expect(other.enabledFor.__meta_split_count).toBeGreaterThan(1);
    expect(Object.keys(other)).toHaveLength(other.enabledFor.__meta_split_count + 1);

    sync.records = {enabledFor_notes: 'unrelated'};
    await writeSyncStorage({enabledFor: sites});
    expect(sync.records.enabledFor.__meta_split_id).not.toBe(other.enabledFor.__meta_split_id);
    sync.beforeRemove = () => Object.assign(sync.records, other);
    await writeSyncStorage({enabledFor: []});
    expect(await readSyncStorage({enabledFor: []})).toEqual(values);
    expect(sync.records.enabledFor_notes).toBe('unrelated');
    expect(sync.reads.every((keys) => keys && !keys.includes('enabledFor_notes'))).toBe(true);
});

test.each([true, false])('cleanup ignores malformed prior counts and retries failed removals (getKeys %s)', async (getKeys) => {
    if (!getKeys) {
        Object.assign(sync, {getKeys: undefined});
    }
    const remove = jest.spyOn(sync, 'remove');
    for (const count of [-1, 1.5, '2', sync.MAX_ITEMS + 1]) {
        sync.records = {
            enabledFor: {__meta_split_count: count, __meta_split_id: 'a'.repeat(32)},
            enabledFor_0: 'stale', enabledFor_00: 'unrelated',
        };
        sync.failRemove = true;
        await expect(writeSyncStorage({enabledFor: sites})).rejects.toThrow('Could not remove stored settings fragments');
        expect(remove).toHaveBeenLastCalledWith(['enabledFor_0'], expect.any(Function));
        expect(await readSyncStorage({enabledFor: []})).toEqual({enabledFor: sites});
        const published = sync.records.enabledFor;
        await writeSyncStorage({enabledFor: sites});
        expect(sync.records.enabledFor).toEqual(published);
        expect(sync.records.enabledFor_0).toBeUndefined();
        expect(sync.records.enabledFor_00).toBe('unrelated');
    }
});

test('an incomplete modern list defers legacy migration and survives a failed unrelated save', async () => {
    const original = {
        ...legacySiteLists(), disabledFor: ['healthy.example.test'],
        enabledFor: {__meta_split_count: 2}, enabledFor_0: '["late.',
    };
    local.records = structuredClone(original);
    const remove = jest.spyOn(local, 'remove');
    await UserStorage.loadSettings();
    expect(UserStorage.settings.disabledFor).toEqual(original.disabledFor);
    expect(local.reads).not.toContain(null);
    expect(local.records).toEqual(original);

    UserStorage.set({enabled: false});
    local.failSet = true;
    const failure = expect(UserStorage.saveSettings()).rejects.toThrow('Could not write settings storage');
    await jest.advanceTimersByTimeAsync(1000);
    await failure;
    expect(remove).not.toHaveBeenCalled();
    expect(local.records).toEqual(original);

    local.records.enabledFor_1 = 'example.test"]';
    Reflect.deleteProperty(UserStorage, 'settings');
    await UserStorage.loadSettings();
    expect(UserStorage.settings).toMatchObject({schemeVersion: 2, enabledFor: ['late.example.test'], disabledFor: original.disabledFor});
    expect(local.records.siteList).toBeUndefined();
});

test.each([false, true])('snapshot retry never mixes generations (changed again %s)', async (changedAgain) => {
    const defaults = {enabledFor: [], enabled: true};
    const error = jest.spyOn(console, 'error').mockImplementation(() => {});
    for (const area of [local, sync]) {
        const read = area.get.bind(area);
        const remove = jest.spyOn(area, 'remove');
        jest.spyOn(area, 'get').mockImplementation((keys, done) => {
            const index = Math.min(area.reads.length, changedAgain ? 2 : 1);
            const id = String(index).repeat(32);
            area.records = {
                enabled: false, enabledFor: {__meta_split_id: id, __meta_split_count: 1},
                [`enabledFor_${id}_0`]: JSON.stringify([`generation-${index}.example.test`]),
            };
            read(keys, done);
        });
        const expected = {enabled: false, enabledFor: ['generation-1.example.test']};
        if (area === local) {
            const {values, unreadable} = await readLocalSettings(defaults);
            expect(values).toEqual(changedAgain ? {enabled: false, enabledFor: []} : expected);
            expect(unreadable.has('enabledFor')).toBe(changedAgain);
        } else {
            expect(await readSyncStorage(defaults)).toEqual(changedAgain ? null : expected);
        }
        expect(area.reads).toEqual([
            ['enabledFor', 'enabled'],
            ['enabledFor', 'enabled', `enabledFor_${'0'.repeat(32)}_0`],
            ['enabledFor', 'enabled', `enabledFor_${'1'.repeat(32)}_0`],
        ]);
        expect(remove).not.toHaveBeenCalled();
        expect(area.lastSet).toEqual({});
    }
    expect(error.mock.calls).toEqual(changedAgain ? [['Could not read synchronized settings']] : []);
});

function storedBytes(records: Record<string, unknown>): number[] {
    return Object.entries(records).map(([key, value]) => Buffer.byteLength(key) + Buffer.byteLength(JSON.stringify(value)));
}

test.each([
    {kind: 'near-quota ASCII', value: 'a'.repeat(101500)},
    {kind: 'escaped Unicode', value: '"東京\\🤖ä"'.repeat(1024)},
])('sync packing respects actual stored UTF-8 bytes for $kind', async ({value}) => {
    sync.QUOTA_BYTES_PER_ITEM = 8192;
    const data = {enabledFor: [value]};
    await writeSyncStorage(data);
    const sizes = storedBytes(sync.records);
    expect(sizes.length).toBeGreaterThan(1);
    expect(Math.max(...sizes)).toBeLessThanOrEqual(sync.QUOTA_BYTES_PER_ITEM);
    expect(sizes.reduce((sum, size) => sum + size, 0)).toBeLessThanOrEqual(sync.QUOTA_BYTES);
    expect(await readSyncStorage({enabledFor: []})).toEqual(data);

    const original = structuredClone(sync.records);
    sync.QUOTA_BYTES_PER_ITEM = 32;
    await expect(writeSyncStorage({enabledFor: sites})).rejects.toThrow('Setting cannot fit');
    expect(sync.records).toEqual(original);
});

test.each([true, false])('a cold worker rereads roots after inventory before removing fragments (getKeys %s)', async (getKeys) => {
    await writeSyncStorage({enabledFor: sites});
    const original = structuredClone(sync.records);
    const updated = {enabledFor: sites.map((site) => `updated-${site}`)};
    await writeSyncStorage(updated);
    const concurrent = structuredClone(sync.records);
    // A second profile's parts arrive before its root. Both generations are in the inventory.
    sync.records = {...concurrent, ...original, enabledFor_notes: 'unrelated'};
    const deliverRoot = () => sync.records.enabledFor = concurrent.enabledFor;
    if (getKeys) {
        jest.spyOn(sync, 'getKeys').mockImplementationOnce((done) => {
            done(Object.keys(sync.records));
            deliverRoot();
        });
    } else {
        Object.assign(sync, {getKeys: undefined});
        const read = sync.get.bind(sync);
        jest.spyOn(sync, 'get').mockImplementation((keys, done) => {
            read(keys, done);
            if (keys === null) {
                deliverRoot();
            }
        });
    }
    await jest.isolateModulesAsync(async () => {
        const worker = await import('../../../src/background/utils/extension-api');
        await worker.writeSyncStorage({enabledFor: []});
        expect(await worker.readSyncStorage({enabledFor: []})).toEqual(updated);
    });
    expect(sync.records).toEqual({...concurrent, enabledFor_notes: 'unrelated'});

    // A late orphan from the previous generation is reclaimed on the next save.
    const stale = `enabledFor_${original.enabledFor.__meta_split_id}_0`;
    sync.records[stale] = original[stale];
    await writeSyncStorage(updated);
    expect(sync.records).toEqual({...concurrent, enabledFor_notes: 'unrelated'});
});

const deliveries = [
    'root before reread',
    'root immediately before removal',
    'whole batch immediately before removal',
    'root after cleanup',
    'unrelated edit before shrink',
    'root after worker restart and another save',
    'parts without a root',
    'remaining parts after root and cleanup',
];

test.each(deliveries.flatMap((timing) => [true, false].map((getKeys) => ({timing, getKeys}))))(
    'sync delivery preserves $timing (getKeys $getKeys)', async ({timing, getKeys}) => {
        // Generate a real publication in a separate profile. Only sync data travels.
        const remote = new StorageArea(true);
        const updated = {enabledFor: sites.map((site) => `second-${site}`)};
        Object.assign(chrome.storage, {local: new StorageArea(false), sync: remote});
        try {
            await writeSyncStorage(updated);
        } finally {
            Object.assign(chrome.storage, {local, sync});
        }
        const {enabledFor: root, ...parts} = remote.records;
        const names = Object.keys(parts);
        expect(names).toHaveLength(root.__meta_split_count);
        expect(names.length).toBeGreaterThan(1);

        if (!getKeys) {
            Object.assign(sync, {getKeys: undefined});
        }
        await writeSyncStorage({enabledFor: sites});
        const {enabledFor: prior, ...oldParts} = sync.records;
        expect(prior.__meta_split_id).not.toEqual(root.__meta_split_id);
        const batch = timing === 'whole batch immediately before removal';
        const partial = timing === 'remaining parts after root and cleanup';
        if (!batch) {
            Object.assign(sync.records, parts);
            if (partial) {
                delete sync.records[names[0]];
            }
        }

        const deliver = jest.fn(() => {
            expect(sync.records.enabledFor).toEqual([]);
            Object.assign(sync.records, batch ? remote.records : {enabledFor: root});
        });
        if (timing === 'root before reread') {
            sync.afterInventory = deliver;
        } else if (batch || partial || timing === 'root immediately before removal') {
            sync.beforeRemove = deliver;
        }
        const remove = jest.spyOn(sync, 'remove');
        if (timing === 'unrelated edit before shrink') {
            await writeSyncStorage({enabled: false});
            expect(remove).not.toHaveBeenCalled();
        }
        await writeSyncStorage({enabledFor: []});
        expect(remove).toHaveBeenCalledTimes(1);
        expect(remove.mock.calls[0][0].slice().sort()).toEqual(Object.keys(oldParts).sort());
        if (timing === 'root after worker restart and another save') {
            await jest.isolateModulesAsync(async () => {
                const worker = await import('../../../src/background/utils/extension-api');
                await worker.writeSyncStorage({enabledFor: [], enabled: false});
            });
            deliver();
        } else if (timing === 'root after cleanup' || timing === 'unrelated edit before shrink') {
            deliver();
        } else if (partial) {
            sync.records[names[0]] = parts[names[0]];
        }
        expect(sync.records).toMatchObject(parts);
        const pending = timing === 'parts without a root';
        expect(deliver).toHaveBeenCalledTimes(pending ? 0 : 1);
        expect(await readSyncStorage({enabledFor: []})).toEqual(pending ? {enabledFor: []} : updated);
    },
);

const syncGenerations = '__strict_sync_generations_v1';

test('only the publishing profile can reclaim its losing generation after a restart', async () => {
    await writeSyncStorage({enabledFor: sites});
    const {enabledFor: root, ...parts} = sync.records;
    expect(local.records[syncGenerations]).toEqual([[`enabledFor_${root.__meta_split_id}`, root.__meta_split_count]]);
    expect(sync.records).not.toHaveProperty(syncGenerations);
    expect(writeSettingsBackup({...DEFAULT_SETTINGS, ...local.records})).not.toContain(syncGenerations);
    expect(readSettingsBackup(JSON.stringify(local.records)).settings).not.toHaveProperty(syncGenerations);

    // Another profile wins with a short value. A third profile cannot tell
    // whether these parts have lost or are still waiting for their own root.
    sync.records.enabledFor = [];
    Object.assign(chrome.storage, {local: new StorageArea(false)});
    try {
        await writeSyncStorage({enabledFor: []});
        expect(sync.records).toMatchObject(parts);
    } finally {
        Object.assign(chrome.storage, {local});
    }
    await jest.isolateModulesAsync(async () => {
        const worker = await import('../../../src/background/utils/extension-api');
        await worker.writeSyncStorage({enabledFor: []});
    });
    expect(sync.records).toEqual({enabledFor: []});
});

test.each([true, false])('an unchanged received generation stays unclaimed across partial and full saves (getKeys %s)', async (getKeys) => {
    if (!getKeys) {
        Object.assign(sync, {getKeys: undefined});
    }
    await writeSyncStorage({enabledFor: sites});
    const received = structuredClone(sync.records);
    // A different profile receives the public data without the local journal.
    const recipient = new StorageArea(false);
    Object.assign(chrome.storage, {local: recipient});
    await writeSyncStorage({enabled: false});
    await writeSyncStorage({enabled: true, enabledFor: sites});
    expect(sync.records).toEqual({...received, enabled: true});
    expect(await readSyncStorage({enabledFor: []})).toEqual({enabledFor: sites});
    expect(recipient.records).not.toHaveProperty(syncGenerations);

    // Replacing a previously remote root grants authority to retire exactly
    // that generation, including after an interrupted removal.
    sync.failRemove = true;
    await expect(writeSyncStorage({enabledFor: []})).rejects.toThrow('Could not remove');
    await jest.isolateModulesAsync(async () => {
        const worker = await import('../../../src/background/utils/extension-api');
        await worker.writeSyncStorage({enabledFor: []});
    });
    expect(sync.records).toEqual({enabled: true, enabledFor: []});
});

test('a competing root cannot make the current write delete its own new fragments', async () => {
    await writeSyncStorage({enabledFor: sites});
    const replacement = {enabledFor: sites.map((s) => `replacement-${s}`)};
    sync.afterInventory = () => sync.records.enabledFor = [];
    await writeSyncStorage(replacement);
    const published = sync.lastSet;
    expect(sync.records.enabledFor).toEqual([]);
    sync.records.enabledFor = published.enabledFor;
    expect(await readSyncStorage({enabledFor: []})).toEqual(replacement);
});

test('journal entries are scoped by field and exact count and invalid entries never authorize deletion', async () => {
    const id = 'c'.repeat(32);
    const prefix = `enabledFor_${id}`;
    const unknown = `disabledFor_${id}`;
    const keep = {
        [`${prefix}_1`]: 'past recorded count',
        [`${prefix}_00`]: 'noncanonical',
        [`${unknown}_0`]: 'other field',
        enabledFor_bad_0: 'bad prefix',
    };
    sync.records = {...keep, [`${prefix}_0`]: 'obsolete'};
    local.records[syncGenerations] = [
        [prefix, 1], [unknown, 512], [unknown, -1], [unknown, 1.1], [unknown, '1'],
        [unknown, 1, 'extra'], ['enabledFor_bad', 1], [null, 2], null,
    ];
    await writeSyncStorage({enabledFor: [], disabledFor: []});
    expect(sync.records).toEqual({...keep, enabledFor: [], disabledFor: []});
    local.records[syncGenerations] = Array.from({length: 513}, () => [unknown, 1]);
    await writeSyncStorage({disabledFor: []});
    expect(sync.records).toMatchObject(keep);
});

test('journal eviction preserves unknown pieces even during the limiting write', async () => {
    const entries = Array.from({length: 512}, (_, i) => [`enabledFor_${i.toString(16).padStart(32, '0')}`, 1]);
    local.records[syncGenerations] = entries;
    const evicted = `${entries[0][0]}_0`;
    const known = `${entries[1][0]}_0`;
    sync.records = {[evicted]: 'do not assume ownership', [known]: 'obsolete'};
    await writeSyncStorage({enabledFor: sites});
    expect(local.records[syncGenerations]).toHaveLength(512);
    expect(sync.records[evicted]).toBe('do not assume ownership');
    expect(sync.records[known]).toBeUndefined();
    expect(await readSyncStorage({enabledFor: []})).toEqual({enabledFor: sites});
});

test('failed journal access preserves data on both sides of publication', async () => {
    await writeSyncStorage({enabledFor: sites});
    const old = structuredClone(sync.records);
    const priorJournal = structuredClone(local.records[syncGenerations]);
    const remove = jest.spyOn(sync, 'remove');
    const next = {enabledFor: sites.map((s) => `new-${s}`)};
    local.failGet = true;
    await expect(writeSyncStorage(next)).rejects.toThrow('Could not read settings storage');
    local.failGet = false;
    expect(sync.records).toEqual(old);
    sync.failSet = true;
    await expect(writeSyncStorage(next)).rejects.toThrow('Could not write settings storage');
    expect(local.records[syncGenerations]).toEqual(priorJournal);
    local.failSet = true;
    await expect(writeSyncStorage(next)).rejects.toThrow('Could not write settings storage');
    expect(remove).not.toHaveBeenCalled();
    expect(await readSyncStorage({enabledFor: []})).toEqual(next);
    expect(local.records[syncGenerations]).toEqual(priorJournal);
    for (const name of Object.keys(old).filter((key) => key !== 'enabledFor')) {
        expect(sync.records[name]).toEqual(old[name]);
    }
});

test('a journal failure after publication falls back locally with sync disabled', async () => {
    await UserStorage.loadSettings();
    UserStorage.set({syncSettings: true, enabledFor: sites});
    local.failSet = true;
    await save();
    expect(UserStorage.settings.syncSettings).toBe(false);
    expect(local.records).toMatchObject({enabledFor: sites, syncSettings: false});
    expect(local.records).not.toHaveProperty(syncGenerations);
    expect(await readSyncStorage({enabledFor: []})).toEqual({enabledFor: sites});
});

test('byte boundaries include the key, JSON escapes and multi-digit base-36 indices without splitting emoji', async () => {
    const exact = 'x'.repeat(sync.QUOTA_BYTES_PER_ITEM - Buffer.byteLength('enabledFor') - Buffer.byteLength('[""]'));
    await writeSyncStorage({enabledFor: [exact]});
    expect(storedBytes(sync.records)).toEqual([sync.QUOTA_BYTES_PER_ITEM]);
    await writeSyncStorage({enabledFor: [`${exact}x`]});
    expect(sync.records.enabledFor.__meta_split_count).toBeGreaterThan(1);

    const data = {enabledFor: ['🤖"\\💡'.repeat(420)]};
    await writeSyncStorage(data);
    const {__meta_split_id: id, __meta_split_count: count} = sync.records.enabledFor;
    expect(count).toBeGreaterThan(36);
    const pieces = Array.from({length: count}, (_, i) => sync.records[`enabledFor_${id}_${i.toString(36)}`]);
    for (const piece of pieces) {
        expect(Buffer.from(piece).toString()).toBe(piece);
    }
    expect(JSON.parse(pieces.join(''))).toEqual(data.enabledFor);
    expect(Math.max(...storedBytes(sync.records))).toBeLessThanOrEqual(sync.QUOTA_BYTES_PER_ITEM);

    const previous = structuredClone(sync.records);
    sync.QUOTA_BYTES = storedBytes(previous).reduce((sum, size) => sum + size, 0);
    await expect(writeSyncStorage({enabledFor: ['💡"\\🤖'.repeat(420)]})).rejects.toThrow('Could not write settings storage');
    expect(sync.records).toEqual(previous);
});

test('a corrupt multipart sync value logs only a constant diagnostic without a key, payload or parser error', async () => {
    const key = 'private-key.example.test';
    sync.records = {
        [key]: {__meta_split_count: 2},
        [`${key}_0`]: `private-start.example.test${'x'.repeat(1100)}`,
        [`${key}_1`]: 'private-end.example.test',
    };
    const error = jest.spyOn(console, 'error').mockImplementation(() => {});
    const otherLogs = [
        jest.spyOn(console, 'warn'), jest.spyOn(console, 'log'), jest.spyOn(console, 'info'), jest.spyOn(console, 'debug'),
        jest.spyOn(logger, 'logWarn'), jest.spyOn(logger, 'logInfo'), jest.spyOn(logger, 'logInfoCollapsed'),
    ];
    expect(await readSyncStorage({[key]: []})).toBeNull();
    // Exact calls also exclude extra arguments such as an Error with nested cause.
    expect(error.mock.calls).toEqual([['Could not read synchronized settings']]);
    for (const log of otherLogs) {
        expect(log).not.toHaveBeenCalled();
    }
});

test('a failed sync plus an overlapping edit stays local across restart until explicit opt-in', async () => {
    local.records.worker_fixture = 'private';
    await UserStorage.loadSettings();
    const published = jest.spyOn(sync, 'set');
    let finish: () => void;
    sync.pauseSet = (commit) => finish = commit;
    sync.failSet = true;
    UserStorage.set({syncSettings: true, enabledFor: sites});
    const first = UserStorage.saveSettings();
    await jest.advanceTimersByTimeAsync(1000);
    const edited = ['overlap.example.test'];
    UserStorage.set({enabledFor: edited});
    const second = UserStorage.saveSettings();
    await jest.advanceTimersByTimeAsync(1000);
    finish!();
    await Promise.all([first, second]);
    expect(published).toHaveBeenCalledTimes(1);
    expect(UserStorage.settings.syncSettings).toBe(false);
    expect(local.records).toMatchObject({enabledFor: edited, syncSettings: false, worker_fixture: 'private'});

    sync.reads.length = 0;
    await jest.isolateModulesAsync(async () => {
        const {default: restarted} = await import('../../../src/background/user-storage');
        await restarted.loadSettings();
        expect(restarted.settings).toMatchObject({syncSettings: false, enabledFor: edited});
        restarted.set({enabled: false});
        const pending = restarted.saveSettings();
        await jest.advanceTimersByTimeAsync(1000);
        await pending;
        expect(sync.reads).toEqual([]);
        expect(published).toHaveBeenCalledTimes(1);

        restarted.set({syncSettings: true});
        await restarted.saveSyncSetting(true);
        expect(await readSyncStorage({enabled: true, enabledFor: []})).toEqual({enabled: false, enabledFor: edited});
        expect(sync.records).not.toHaveProperty('worker_fixture');
    });
});

test('an earlier failed save does not override a newer explicit off and on sequence', async () => {
    await UserStorage.loadSettings();
    let finish: () => void;
    sync.pauseSet = (commit) => finish = commit;
    sync.failSet = true;
    UserStorage.set({syncSettings: true});
    const first = UserStorage.saveSettings();
    await jest.advanceTimersByTimeAsync(1000);
    UserStorage.set({syncSettings: false});
    const disable = UserStorage.saveSyncSetting(false);
    UserStorage.set({syncSettings: true, enabledFor: sites});
    const enable = UserStorage.saveSyncSetting(true);
    finish!();
    await Promise.all([first, disable, enable]);
    expect(UserStorage.settings.syncSettings).toBe(true);
    expect(local.records.syncSettings).toBe(true);
    expect(await readSyncStorage({enabledFor: []})).toEqual({enabledFor: sites});
});
