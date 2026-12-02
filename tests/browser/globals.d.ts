import type {RequestListener} from 'http';

import type {WaitForOptions} from 'puppeteer-core';

import type {ColorScheme, ExtensionData, UserSettings} from '../../src/definitions';

type PathsObject = {[path: string]: string | RequestListener | PathsObject};
type OneStyleExpectation = [selector: string | string[], cssAttributeName: string, expectedValue: string];
type StyleExpectations = OneStyleExpectation[] | OneStyleExpectation;

declare global {
    const loadTestPage: (paths: PathsObject & {cors?: PathsObject}, gotoOptions?: WaitForOptions) => Promise<void>;
    const loadExcludedPage: () => Promise<void>;
    const fixtureURL: string;
    const corsURL: string;
    const popupUtils: {
        click: (selector: string) => Promise<void>;
        exists: (selector: string) => Promise<void>;
        hasElement: (selector: string) => Promise<boolean>;
        saveFile: (name: string, content: string) => Promise<void>;
    };
    const devtoolsUtils: {
        click: (selector: string) => Promise<void>;
        exists: (selector: string) => Promise<void>;
        paste: (fixes: string) => Promise<void>;
        reset: () => Promise<void>;
    };
    const backgroundUtils: {
        changeSettings: (settings: Partial<UserSettings>) => Promise<void>;
        collectData: () => Promise<ExtensionData>;
        changeChromeStorage: (region: 'local' | 'sync' | 'session', data: {[key: string]: any}) => Promise<void>;
        getColorScheme: () => Promise<ColorScheme>;
        getChromeStorage: (region: 'local' | 'sync' | 'session', keys: string[]) => Promise<{[key: string]: any}>;
        getManifest: () => Promise<chrome.runtime.Manifest>;
        onDownload: (callback: (p: {ok: boolean}) => void) => void;
        emulateColorScheme: (colorScheme: ColorScheme) => Promise<void>;
    };
    const pageUtils: {
        evaluateScript: (script: (...artgs: any[]) => any, ...args: any[]) => Promise<any>;
    };
    const emulateColorScheme: (value: ColorScheme) => Promise<void>;
    const snapshotColorScheme: () => Promise<{
        override: ColorScheme | null;
        pageOverride?: ColorScheme | null;
        restore: () => Promise<void>;
    }>;
    const awaitForEvent: (uuid: string) => Promise<void>;
    const expectPageStyles: (expect: jest.Expect, expectations: StyleExpectations) => Promise<void>;
    const getColorScheme: () => Promise<ColorScheme>;
    const product: 'chrome-mv3' | 'firefox' | 'edge';
}
