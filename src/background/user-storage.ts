import {ThemeEngine} from '../generators/theme-engines';
import {DEFAULT_SETTINGS, DEFAULT_THEME} from '../defaults';
import type {UserSettings} from '../definitions';
import {isURLMatched} from '../utils/url';
import {validateSettings} from '../utils/validation';

import {readSyncStorage, readLocalStorage, writeSyncStorage, writeLocalStorage, writeLocalSettings, removeSyncStorage, removeLocalStorage} from './utils/extension-api';
import {logWarn} from './utils/log';


const SAVE_TIMEOUT = 1000;

export default class UserStorage {
    private static loading: Promise<void> | null = null;
    private static scheduledSave: Promise<void> | null = null;
    private static saves = Promise.resolve();
    static settings: Readonly<UserSettings>;

    static async loadSettings(): Promise<void> {
        if (!UserStorage.settings) {
            UserStorage.loading ??= UserStorage.loadSettingsFromStorage().then((settings) => {
                UserStorage.settings = settings;
            }).finally(() => {
                UserStorage.loading = null;
            });
            await UserStorage.loading;
        }
    }

    private static fillDefaults(settings: UserSettings) {
        settings.theme = {...DEFAULT_THEME, ...settings.theme};
        settings.time = {...DEFAULT_SETTINGS.time, ...settings.time};
        settings.automation = {...DEFAULT_SETTINGS.automation, ...settings.automation};
        settings.location = {...DEFAULT_SETTINGS.location, ...settings.location};
        settings.presets.forEach((preset) => {
            preset.theme = {...DEFAULT_THEME, ...preset.theme};
        });
        settings.customThemes.forEach((site) => {
            site.theme = {...DEFAULT_THEME, ...site.theme};
        });
        if (settings.customThemes.length === 0) {
            settings.customThemes = DEFAULT_SETTINGS.customThemes;
        }
    }

    // migrateAutomationSettings migrates old automation settings to the new interface.
    // It will move settings.automation & settings.automationBehavior into,
    // settings.automation = { enabled, mode, behavior }.
    // Remove this over two years(mid-2024).
    // This won't always work, because browsers can decide to instead use the default settings
    // when they notice a different type being requested for automation, in that case it's a data-loss
    // and not something we can encounter for, except for doing always two extra requests to explicitly
    // check for this case which is inefficient usage of requesting storage.
    private static migrateAutomationSettings(settings: UserSettings): void {
        if (typeof settings.automation === 'string') {
            const automationMode = settings.automation;
            const automationBehavior: UserSettings['automation']['behavior'] = (settings as any).automationBehaviour ?? DEFAULT_SETTINGS.automation.behavior;
            if (settings.automation === '') {
                settings.automation = {
                    enabled: false,
                    mode: automationMode,
                    behavior: automationBehavior,
                };
            } else {
                settings.automation = {
                    enabled: true,
                    mode: automationMode,
                    behavior: automationBehavior,
                };
            }
            delete (settings as any).automationBehaviour;
        }
    }

    private static migrateSiteListsV2(deprecated: any): Partial<UserSettings> {
        const settings: Partial<UserSettings> = {};
        settings.enabledByDefault = !deprecated.applyToListedOnly;
        if (settings.enabledByDefault) {
            settings.disabledFor = deprecated.siteList ?? [];
            settings.enabledFor = deprecated.siteListEnabled ?? [];
        } else {
            settings.disabledFor = [];
            settings.enabledFor = deprecated.siteList ?? [];
        }
        return settings;
    }

    private static migrateBuiltInSVGFilterToCSSFilter(settings: UserSettings): void {
        settings?.customThemes?.forEach((c) => {
            if (
                c?.theme?.engine === ThemeEngine.svgFilter &&
                (c.builtIn || c.url?.includes('docs.google.com'))
            ) {
                c.theme.engine = ThemeEngine.cssFilter;
            }
        });
    }

    private static normalizeSettings(stored: UserSettings): UserSettings {
        UserStorage.migrateAutomationSettings(stored);
        const {settings, errors} = validateSettings(stored);
        errors.forEach((error) => logWarn(error));
        const normalized = {...DEFAULT_SETTINGS, ...settings, fetchNews: false, syncSitesFixes: false};
        UserStorage.migrateBuiltInSVGFilterToCSSFilter(normalized);
        UserStorage.fillDefaults(normalized);
        return normalized;
    }

    private static async migrateSiteLists(settings: UserSettings, sync: boolean): Promise<UserSettings> {
        if (settings.schemeVersion >= 2) {
            return settings;
        }
        const deprecatedDefaults = {
            siteList: null as string[] | null,
            siteListEnabled: null as string[] | null,
            applyToListedOnly: null as boolean | null,
        };
        const deprecated = sync ? await readSyncStorage(deprecatedDefaults) : await readLocalStorage(deprecatedDefaults);
        if (!deprecated) {
            throw new Error('Could not read legacy settings');
        }
        const hasLegacyLists = Object.values(deprecated).some((value) => value !== null);
        const migrated = {schemeVersion: 2, ...(hasLegacyLists ? UserStorage.migrateSiteListsV2(deprecated) : {})};
        if (sync) {
            await writeSyncStorage(migrated);
            if (hasLegacyLists) {
                await removeSyncStorage(Object.keys(deprecatedDefaults));
            }
        } else {
            await writeLocalStorage(migrated);
            if (hasLegacyLists) {
                await removeLocalStorage(Object.keys(deprecatedDefaults));
            }
        }
        return {...settings, ...migrated};
    }

    private static async loadSettingsFromStorage(): Promise<UserSettings> {
        const defaults = {...DEFAULT_SETTINGS, automationBehaviour: DEFAULT_SETTINGS.automation.behavior};
        const local = UserStorage.normalizeSettings(await UserStorage.migrateSiteLists(await readLocalStorage(defaults), false));
        if (!local.syncSettings) {
            return local;
        }
        const synced = await readSyncStorage(defaults);
        if (synced) {
            try {
                return UserStorage.normalizeSettings(await UserStorage.migrateSiteLists(synced, true));
            } catch {
                logWarn('Could not migrate synchronized settings');
            }
        }
        local.syncSettings = false;
        await writeLocalStorage({syncSettings: false});
        return local;
    }

    private static enqueueSave(operation: () => Promise<void>): Promise<void> {
        const result = UserStorage.saves.then(operation);
        UserStorage.saves = result.catch(() => { /* A failed save must not prevent a later retry. */ });
        return result;
    }

    static async saveSettings(): Promise<void> {
        if (!UserStorage.settings) {
            logWarn('Could not save settings because the settings are missing.');
            return;
        }
        // Coalesce changes during the delay. A change during an in-flight write
        // schedules another save behind it, using the latest settings at that time.
        UserStorage.scheduledSave ??= new Promise<void>((resolve) => setTimeout(resolve, SAVE_TIMEOUT)).then(() => {
            UserStorage.scheduledSave = null;
            return UserStorage.enqueueSave(() => UserStorage.persistSettings(false));
        });
        return UserStorage.scheduledSave;
    }

    static saveSyncSetting(sync: boolean): Promise<void> {
        return UserStorage.enqueueSave(async () => {
            if (UserStorage.settings.syncSettings === sync) {
                await UserStorage.persistSettings(true);
            }
        });
    }

    private static async persistSettings(syncPreferenceChanged: boolean): Promise<void> {
        const live = UserStorage.settings;
        const {settings} = validateSettings(live);
        if (settings.syncSettings) {
            try {
                await writeSyncStorage(settings);
            } catch {
                logWarn('Could not synchronize settings. Saving locally.');
                if (UserStorage.settings === live) {
                    UserStorage.set({syncSettings: false});
                }
                await writeLocalSettings({...settings, syncSettings: false});
                return;
            }
            await writeLocalSettings(settings);
        } else {
            await writeLocalSettings(settings);
            if (syncPreferenceChanged) {
                try {
                    await writeSyncStorage({syncSettings: false});
                } catch {
                    logWarn('Could not synchronize the disabled sync preference.');
                }
            }
        }
    }

    static set($settings: Partial<UserSettings>): void {
        if (!UserStorage.settings) {
            // This path is never taken because Extension always calls UserStorage.loadSettings()
            // before calling UserStorage.set().
            logWarn('Could not modify settings because the settings are missing.');
            return;
        }

        const filterSiteList = (siteList: string[]) => siteList.filter((pattern) => {
            try {
                isURLMatched('https://google.com/', pattern);
                isURLMatched('[::1]:1337', pattern);
                return pattern !== '/';
            } catch {
                logWarn('Excluded an invalid site-list pattern');
                return false;
            }
        });

        const {settings, errors} = validateSettings($settings);
        errors.forEach((error) => logWarn(error));
        const previous = UserStorage.settings;
        const {enabledFor, disabledFor} = settings;
        const updatedSettings = {
            ...previous, ...settings,
            theme: {...previous.theme, ...settings.theme},
            automation: {...previous.automation, ...settings.automation},
            time: {...previous.time, ...settings.time},
            location: {...previous.location, ...settings.location},
            fetchNews: false, syncSitesFixes: false,
        };
        settings.presets?.forEach((preset) => {
            preset.theme = {...DEFAULT_THEME, ...preset.theme};
        });
        settings.customThemes?.forEach((site) => {
            site.theme = {...DEFAULT_THEME, ...site.theme};
        });
        if (enabledFor) {
            updatedSettings.enabledFor = filterSiteList(enabledFor);
        }
        if (disabledFor) {
            updatedSettings.disabledFor = filterSiteList(disabledFor);
        }

        UserStorage.settings = updatedSettings;
    }
}
