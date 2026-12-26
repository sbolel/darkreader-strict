import {isFirefox, isEdge} from '../../utils/platform';
import {getDuration} from '../../utils/time';
import {generateUID} from '../../utils/uid';
import {isPDF} from '../../utils/url';

export function canInjectScript(url: string | null | undefined): boolean {
    if (url === 'about:blank') {
        return false;
    }
    if (isFirefox) {
        return Boolean(url
            && !url.startsWith('about:')
            && !url.startsWith('moz')
            && !url.startsWith('view-source:')
            && !url.startsWith('resource:')
            && !url.startsWith('chrome:')
            && !url.startsWith('jar:')
            && !url.startsWith('https://addons.mozilla.org/')
            && !isPDF(url)
        );
    }
    if (isEdge) {
        return Boolean(url
            && !url.startsWith('chrome')
            && !url.startsWith('data')
            && !url.startsWith('devtools')
            && !url.startsWith('edge')
            && !url.startsWith('https://chrome.google.com/webstore')
            && !url.startsWith('https://chromewebstore.google.com/')
            && !url.startsWith('https://microsoftedge.microsoft.com/addons')
            && !url.startsWith('view-source')
        );
    }
    return Boolean(url
        && !url.startsWith('chrome')
        && !url.startsWith('https://chrome.google.com/webstore')
        && !url.startsWith('https://chromewebstore.google.com/')
        && !url.startsWith('data')
        && !url.startsWith('devtools')
        && !url.startsWith('view-source')
    );
}

type StorageRecord = Record<string, any>;

interface LocalStorageRead {
    present: Set<string>;
    unreadable: Set<string>;
}

// Older WebExtension implementations do not expose all sync quota constants.
const MAX_SYNC_ITEMS = 512;
const MAX_SYNC_BYTES = 102400;
const SYNC_ITEM_BYTES = 8192;
const encoder = new TextEncoder();
const generationID = /^[a-f0-9]{32}$/;

function chunkCount(value: unknown): number {
    if (value == null || typeof value !== 'object' || !('__meta_split_count' in value || '__meta_split_id' in value)) {
        return 0;
    }
    if (Object.keys(value).some((key) => key !== '__meta_split_count' && key !== '__meta_split_id')) {
        throw new Error('Invalid settings fragment metadata');
    }
    const count = '__meta_split_count' in value ? value.__meta_split_count : undefined;
    const limit = Math.min(MAX_SYNC_ITEMS, chrome.storage.sync.MAX_ITEMS || MAX_SYNC_ITEMS);
    if (typeof count !== 'number' || !Number.isSafeInteger(count) || count < 1 || count >= limit) {
        throw new Error('Invalid settings fragment count');
    }
    return count;
}

function getItems(area: chrome.storage.StorageArea, keys: string[]): Promise<StorageRecord> {
    return new Promise((resolve, reject) => {
        area.get(keys, (records) => {
            if (chrome.runtime.lastError) {
                reject(new Error('Could not read settings storage'));
            } else {
                resolve(records);
            }
        });
    });
}

function fragmentNames(key: string, count: number): string[] {
    return Array.from({length: count}, (_, i) => `${key}_${i.toString(36)}`);
}

function fragmentPrefix(key: string, metadata: StorageRecord): string {
    const id = metadata.__meta_split_id;
    if (id === undefined) {
        return key;
    }
    if (typeof id !== 'string' || !generationID.test(id)) {
        throw new Error('Invalid settings fragment generation');
    }
    return `${key}_${id}`;
}

function recordFragments(key: string, record: StorageRecord): string[] {
    const count = chunkCount(record);
    return count ? fragmentNames(fragmentPrefix(key, record), count) : [];
}

function getStoredFragments(keys: string[], records: StorageRecord, recover: boolean): Map<string, string[] | null> {
    const fields = new Map<string, string[] | null>();
    let count = 0;
    for (const key of keys) {
        try {
            const fragments = recordFragments(key, records[key]);
            count += fragments.length;
            if (!recover && count >= MAX_SYNC_ITEMS) {
                throw new Error('Too many settings fragments');
            }
            fields.set(key, fragments);
        } catch (error) {
            if (!recover) {
                throw error;
            }
            fields.set(key, null);
        }
    }
    return fields;
}

function decodeStoredField(records: StorageRecord, key: string, fragments: string[] | null): any {
    if (fragments == null) {
        throw new Error('Invalid settings fragment metadata');
    }
    if (fragments.length === 0) {
        return records[key];
    }
    let encoded = '';
    for (const name of fragments) {
        const part = records[name];
        if (typeof part !== 'string' || part.length > SYNC_ITEM_BYTES || encoded.length + part.length > MAX_SYNC_BYTES) {
            throw new Error('Invalid settings fragment');
        }
        encoded += part;
    }
    if (encoder.encode(encoded).length > MAX_SYNC_BYTES) {
        throw new Error('Settings fragments exceed storage quota');
    }
    return JSON.parse(encoded);
}

async function readStoredValues<T extends StorageRecord>(area: chrome.storage.StorageArea, defaults: T, local?: LocalStorageRead): Promise<T> {
    const keys = Object.keys(defaults);
    let records = await getItems(area, keys);
    let fields = getStoredFragments(keys, records, local != null);
    let requested = new Set<string>();
    // Read roots and their fragments in the same snapshot. If the generation
    // changed during the first read, request its new fragments once more.
    for (let attempt = 0; attempt < 2; attempt++) {
        const fragments = [...fields.values()].flatMap((names) => names ?? []);
        if (fragments.every((name) => requested.has(name))) {
            break;
        }
        requested = new Set(fragments);
        records = await getItems(area, [...keys, ...fragments]);
        fields = getStoredFragments(keys, records, local != null);
    }
    const values = {...defaults};
    for (const key of keys as Array<keyof T & string>) {
        if (!Object.prototype.hasOwnProperty.call(records, key)) {
            continue;
        }
        try {
            values[key] = decodeStoredField(records, key, fields.get(key)!);
            local?.present.add(key);
        } catch (error) {
            if (!local) {
                throw error;
            }
            local.unreadable.add(key);
        }
    }
    return values;
}

export async function readSyncStorage<T extends StorageRecord>(defaults: T): Promise<T | null> {
    try {
        return await readStoredValues(chrome.storage.sync, defaults);
    } catch {
        console.error('Could not read synchronized settings');
        return null;
    }
}

export async function readLocalSettings<T extends StorageRecord>(defaults: T): Promise<LocalStorageRead & {values: T}> {
    // Local fallback could retain sync-encoded settings from different saves.
    const local = {present: new Set<string>(), unreadable: new Set<string>()};
    const values = await readStoredValues(chrome.storage.local, defaults, local);
    return {values, ...local};
}

export async function readLocalStorage<T extends StorageRecord>(defaults: T): Promise<T> {
    try {
        return (await readLocalSettings(defaults)).values;
    } catch {
        console.error('Could not read local settings');
        return {...defaults};
    }
}

function encodeSyncValue(encoded: StorageRecord, key: string, serialized: string, published: Map<string, number>): void {
    const perItem = chrome.storage.sync.QUOTA_BYTES_PER_ITEM || SYNC_ITEM_BYTES;
    const maxItems = Math.min(MAX_SYNC_ITEMS, chrome.storage.sync.MAX_ITEMS || MAX_SYNC_ITEMS);
    const maxBytes = Math.min(MAX_SYNC_BYTES, chrome.storage.sync.QUOTA_BYTES || MAX_SYNC_BYTES);
    if (serialized.length > maxBytes) {
        throw new Error('Setting exceeds sync storage quota');
    }
    const length = encoder.encode(serialized).length;
    if (length > maxBytes) {
        throw new Error('Setting exceeds sync storage quota');
    }
    if (length + encoder.encode(key).length <= perItem) {
        encoded[key] = JSON.parse(serialized);
        return;
    }

    const generation = generateUID();
    if (!generationID.test(generation)) {
        throw new Error('Could not allocate a settings fragment generation');
    }
    const prefix = `${key}_${generation}`;
    // Each stored string needs quotes, an underscore, and a base-36 index.
    const capacity = perItem - prefix.length - 3 - (maxItems - 1).toString(36).length;
    let index = 0;
    let part = '';
    let bytes = 0;
    for (const character of serialized) {
        // Compact JSON only gains escapes for quotes and backslashes when a
        // serialized fragment is itself stored as a string.
        const size = character.charCodeAt(0) < 128 ? 1 : encoder.encode(character).length;
        const cost = character === '"' || character === '\\' ? size + 1 : size;
        if (cost > capacity) {
            throw new Error('Setting cannot fit in sync storage');
        }
        if (bytes + cost > capacity) {
            encoded[`${prefix}_${(index++).toString(36)}`] = part;
            if (index >= maxItems - 1) {
                throw new Error('Setting requires too many sync storage fragments');
            }
            part = '';
            bytes = 0;
        }
        part += character;
        bytes += cost;
    }
    encoded[`${prefix}_${(index++).toString(36)}`] = part;
    encoded[key] = {__meta_split_count: index, __meta_split_id: generation};
    published.set(prefix, index);
}

function setItems(area: chrome.storage.StorageArea, values: StorageRecord): Promise<void> {
    return new Promise((resolve, reject) => {
        area.set(values, () => {
            if (chrome.runtime.lastError) {
                reject(new Error('Could not write settings storage'));
            } else {
                resolve();
            }
        });
    });
}

function removeItems(area: chrome.storage.StorageArea, keys: string[]): Promise<void> {
    if (keys.length === 0) {
        return Promise.resolve();
    }
    return new Promise((resolve, reject) => {
        area.remove(keys, () => {
            if (chrome.runtime.lastError) {
                reject(new Error('Could not remove stored settings fragments'));
            } else {
                resolve();
            }
        });
    });
}

// A profile may retire generations it published or explicitly replaced. Unknown
// pieces might still be waiting for their root, even across a worker restart.
// Keep only bounded (field_generation, count) pairs, never values or site text.
const SYNC_GENERATIONS = '__strict_sync_generations_v1';

async function readSyncGenerations(): Promise<Map<string, number>> {
    const stored = (await getItems(chrome.storage.local, [SYNC_GENERATIONS]))[SYNC_GENERATIONS];
    const generations = new Map<string, number>();
    if (Array.isArray(stored) && stored.length <= MAX_SYNC_ITEMS) {
        for (const entry of stored) {
            if (!Array.isArray(entry) || entry.length !== 2) {
                continue;
            }
            const [prefix, count] = entry;
            if (typeof prefix === 'string' && /^[a-zA-Z][a-zA-Z0-9]{0,63}_[a-f0-9]{32}$/.test(prefix) &&
                Number.isSafeInteger(count) && count > 0 && count < MAX_SYNC_ITEMS) {
                generations.set(prefix, count);
            }
        }
    }
    return generations;
}

function isOwnedFragment(name: string, roots: string[], generations?: ReadonlyMap<string, number>): boolean {
    const separator = name.lastIndexOf('_');
    const suffix = name.substring(separator + 1);
    const index = parseInt(suffix, 36);
    if (separator < 1 || !(index >= 0 && index < MAX_SYNC_ITEMS) || index.toString(36) !== suffix) {
        return false;
    }
    const prefix = name.substring(0, separator);
    if (roots.includes(prefix)) {
        return true;
    }
    const generation = prefix.lastIndexOf('_');
    return generation > 0 && index < (generations?.get(prefix) ?? 0) && roots.includes(prefix.substring(0, generation));
}

function storageKeys(area: chrome.storage.StorageArea): Promise<string[]> {
    return new Promise((resolve, reject) => area.getKeys((keys) => {
        if (chrome.runtime.lastError) {
            reject(new Error('Could not list stored settings fragments'));
        } else {
            resolve(keys);
        }
    }));
}

async function legacyFragments(area: chrome.storage.StorageArea, roots: string[]): Promise<string[]> {
    if (typeof area.getKeys === 'function') {
        return (await storageKeys(area)).filter((name) => isOwnedFragment(name, roots));
    }
    const possible = roots.flatMap((key) => fragmentNames(key, MAX_SYNC_ITEMS));
    return Object.keys(await getItems(area, possible));
}

async function cleanupSyncFragments(roots: string[], generations: ReadonlyMap<string, number>): Promise<void> {
    const area = chrome.storage.sync;
    // Chrome before 130 cannot list key names. During garbage collection only,
    // take names from the quota-bounded sync area and immediately discard values.
    const names = typeof area.getKeys === 'function' ? await storageKeys(area) : await new Promise<string[]>((resolve, reject) => {
        area.get(null, (all) => {
            if (chrome.runtime.lastError) {
                reject(new Error('Could not list synchronized settings fragments'));
            } else {
                resolve(Object.keys(all));
            }
        });
    });
    const candidates = names.filter((name) => isOwnedFragment(name, roots, generations));
    if (candidates.length === 0) {
        return;
    }
    // Check live roots after inventory too. A late, previously unseen generation
    // is already excluded, even if its root lands between this read and remove.
    const current = await getItems(area, roots);
    const live = new Set(roots.flatMap((key) => recordFragments(key, current[key])));
    await removeItems(area, candidates.filter((name) => !live.has(name)));
}

let syncWrites = Promise.resolve();
function queueSyncWrite(operation: () => Promise<void>): Promise<void> {
    const result = syncWrites.then(operation);
    syncWrites = result.catch(() => { /* The caller receives the rejection. */ });
    return result;
}

async function replaceSyncValues(serialized: Record<string, string>): Promise<void> {
    const area = chrome.storage.sync;
    const keys = Object.keys(serialized);
    const previous = await getItems(area, keys);
    const known = new Map<string, string[]>();
    for (const key of keys) {
        // An unreadable prior record can still be replaced by a valid setting.
        try {
            if (previous[key]?.__meta_split_id) {
                known.set(key, recordFragments(key, previous[key]));
            }
        } catch {
            // A fresh generation will replace the malformed root.
        }
    }
    const names = Array.from(known.values()).flat();
    const pieces = names.length && names.length < MAX_SYNC_ITEMS ? await getItems(area, names) : {};
    const generations = await readSyncGenerations();
    const encoded: StorageRecord = {};
    const published = new Map<string, number>();
    const replaced = new Map<string, number>();
    for (const key of keys) {
        const parts = known.get(key);
        const unchanged = parts?.length && parts.every((name) => typeof pieces[name] === 'string') &&
            parts.map((name) => pieces[name]).join('') === serialized[key];
        if (!unchanged) {
            if (parts?.length) {
                replaced.set(fragmentPrefix(key, previous[key]), parts.length);
            }
            encodeSyncValue(encoded, key, serialized[key], published);
        }
    }
    // Publish changed roots and their immutable fragments together. A failed
    // storage.set leaves the previous representation intact.
    if (Object.keys(encoded).length) {
        await setItems(area, encoded);
    }
    if (replaced.size || published.size) {
        // Only a successful publication grants cleanup authority. Remember it
        // before removal so interrupted cleanup can be retried by a cold worker.
        for (const [prefix, count] of [...replaced, ...published]) {
            generations.delete(prefix);
            generations.set(prefix, count);
        }
        while (generations.size > MAX_SYNC_ITEMS) {
            generations.delete(generations.keys().next().value!);
        }
        await setItems(chrome.storage.local, {[SYNC_GENERATIONS]: [...generations]});
        // A competing root can become visible before our own write settles on
        // other devices. Never collect the pieces we just published in this pass.
        for (const prefix of published.keys()) {
            generations.delete(prefix);
        }
    }
    await cleanupSyncFragments(keys, generations);
}

export async function writeSyncStorage<T extends StorageRecord>(values: T): Promise<void> {
    const serialized = Object.fromEntries(Object.entries(values).map(([key, value]) => [key, JSON.stringify(value)]));
    return queueSyncWrite(() => replaceSyncValues(serialized));
}

export function writeLocalStorage<T extends StorageRecord>(values: T): Promise<void> {
    return setItems(chrome.storage.local, values);
}

export async function writeLocalSettings<T extends StorageRecord>(values: T): Promise<void> {
    const area = chrome.storage.local;
    await setItems(area, values);
    const obsolete = await legacyFragments(area, Object.keys(values));
    await removeItems(area, obsolete);
}

export function removeSyncStorage(keys: string[]): Promise<void> {
    // This migration only removes the pre-v2 site list keys and their legacy fragments.
    return queueSyncWrite(async () => {
        const fragments = await legacyFragments(chrome.storage.sync, keys);
        await removeItems(chrome.storage.sync, [...keys, ...fragments]);
    });
}

export function removeLocalStorage(keys: string[]): Promise<void> {
    return removeItems(chrome.storage.local, keys);
}

export async function removeLegacyLocalSettings(keys: string[]): Promise<void> {
    const area = chrome.storage.local;
    const fragments = await legacyFragments(area, keys);
    const roots = await getItems(area, keys);
    await removeItems(area, [...Object.keys(roots), ...fragments]);
}

export async function getCommands(): Promise<chrome.commands.Command[]> {
    return new Promise<chrome.commands.Command[]>((resolve) => {
        if (!chrome.commands) {
            resolve([]);
            return;
        }
        chrome.commands.getAll((commands) => {
            if (commands) {
                resolve(commands);
            } else {
                resolve([]);
            }
        });
    });
}

export function keepListeningToEvents(): () => void {
    let intervalId = 0;
    const keepHopeAlive = () => {
        intervalId = setInterval(chrome.runtime.getPlatformInfo, getDuration({seconds: 10}));
    };
    chrome.runtime.onStartup.addListener(keepHopeAlive);
    keepHopeAlive();
    const stopListening = () => {
        clearInterval(intervalId);
        chrome.runtime.onStartup.removeListener(keepHopeAlive);
    };
    return stopListening;
}
