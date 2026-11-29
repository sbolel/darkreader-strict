import {readFileSync} from 'node:fs';

import ConfigManager from '../../../src/background/config-manager';
import Newsmaker from '../../../src/background/newsmaker';
import UserStorage from '../../../src/background/user-storage';
import {DEFAULT_SETTINGS} from '../../../src/defaults';
import {rootPath} from '../../support/test-utils';

afterEach(() => jest.restoreAllMocks());

test.each([undefined, {local: false}, {local: false, syncSitesFixes: true}])('loads only bundled configuration with %j', async (options) => {
    const fetch = jest.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('unexpected fetch'));
    const original = UserStorage.settings;
    try {
        UserStorage.settings = {...DEFAULT_SETTINGS, syncSitesFixes: true, fetchNews: true};
        await ConfigManager.load(options);
        const files = {
            darkSites: 'dark-sites.config',
            detectorHints: 'detector-hints.config',
            dynamicThemeFixes: 'dynamic-theme-fixes.config',
            inversionFixes: 'inversion-fixes.config',
            staticThemes: 'static-themes.config',
            colorSchemes: 'color-schemes.drconf',
        };
        for (const [key, name] of Object.entries(files)) {
            expect(ConfigManager.raw[key as keyof typeof files]).toEqual(readFileSync(rootPath('src/config', name), 'utf8'));
        }
        expect(ConfigManager.DYNAMIC_THEME_FIXES_INDEX).toBeTruthy();
        expect(fetch).not.toHaveBeenCalled();
    } finally {
        UserStorage.settings = original;
    }
});

test('reads and acknowledges news without storage, alarms, or network', async () => {
    const fetch = jest.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('unexpected fetch'));
    await Newsmaker.markAsRead(['old']);
    await Newsmaker.markAsDisplayed(['old']);
    await expect(Newsmaker.getLatest()).resolves.toEqual([]);
    expect(fetch).not.toHaveBeenCalled();
});
