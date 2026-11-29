import {AutomationMode} from '../../../src/utils/automation';
import {multiline, timeout} from '../../support/test-utils';
import type {StyleExpectations} from '../globals';

async function expectStyles(styles: StyleExpectations) {
    await expectPageStyles(expect, styles);
}

async function loadBasicPage(header: string) {
    await loadTestPage({
        '/': multiline(
            '<!DOCTYPE html>',
            '<html>',
            '<head>',
            '    <style>',
            '        h1 { color: red; }',
            '    </style>',
            '</head>',
            '<body>',
            `    <h1>${header}</h1>`,
            '    <p>Text</p>',
            '    <a href="#">Link</a>',
            '</body>',
            '</html>',
        ),
    });
}

async function snapshotToggleState() {
    const {settings: {enabled, automation}} = await backgroundUtils.collectData();
    const settings = {enabled, automation};
    const scheme = await snapshotColorScheme();
    return {
        settings,
        scheme,
        restore: async () => {
            try {
                await scheme.restore();
            } finally {
                await backgroundUtils.changeSettings(settings);
            }
        },
    };
}

describe('Toggling the extension', () => {
    const automationMenuSelector = '.header__more-settings-button';
    const automationSystemSelector = '.header__more-settings__system-dark-mode__checkbox .checkbox__input';
    let restoreToggleState: (() => Promise<void>) | undefined;

    beforeEach(async () => {
        restoreToggleState = undefined;
        restoreToggleState = (await snapshotToggleState()).restore;
    });

    afterEach(async () => {
        await restoreToggleState?.();
    });

    it('should turn On/Off', async () => {
        await loadBasicPage('Toggle on/off');

        await expectStyles([
            ['document', 'background-color', 'rgb(24, 26, 27)'],
            ['document', 'color', 'rgb(232, 230, 227)'],
            ['body', 'background-color', 'rgb(24, 26, 27)'],
            ['body', 'color', 'rgb(232, 230, 227)'],
            ['h1', 'color', 'rgb(255, 26, 26)'],
            ['a', 'color', 'rgb(51, 145, 255)'],
        ]);

        await popupUtils.click('.toggle__off');
        await timeout(500);

        await expectStyles([
            ['document', 'background-color', 'rgba(0, 0, 0, 0)'],
            ['document', 'color', 'rgb(0, 0, 0)'],
            ['body', 'background-color', 'rgba(0, 0, 0, 0)'],
            ['body', 'color', 'rgb(0, 0, 0)'],
            ['h1', 'color', 'rgb(255, 0, 0)'],
            ['a', 'color', 'rgb(0, 0, 238)'],
        ]);

        await popupUtils.click('.toggle__on');
        await timeout(500);

        await expectStyles([
            ['document', 'background-color', 'rgb(24, 26, 27)'],
            ['document', 'color', 'rgb(232, 230, 227)'],
            ['body', 'background-color', 'rgb(24, 26, 27)'],
            ['body', 'color', 'rgb(232, 230, 227)'],
            ['h1', 'color', 'rgb(255, 26, 26)'],
            ['a', 'color', 'rgb(51, 145, 255)'],
        ]);
    });

    it('should follow system color scheme', async () => {
        await loadBasicPage('Automation (color scheme)');

        await emulateColorScheme('light');

        await expectStyles([
            ['document', 'background-color', 'rgb(24, 26, 27)'],
            ['document', 'color', 'rgb(232, 230, 227)'],
            ['body', 'background-color', 'rgb(24, 26, 27)'],
            ['body', 'color', 'rgb(232, 230, 227)'],
            ['h1', 'color', 'rgb(255, 26, 26)'],
            ['a', 'color', 'rgb(51, 145, 255)'],
        ]);

        await popupUtils.click(automationMenuSelector);
        await popupUtils.click(automationSystemSelector);

        await expectStyles([
            ['document', 'background-color', 'rgba(0, 0, 0, 0)'],
            ['document', 'color', 'rgb(0, 0, 0)'],
            ['body', 'background-color', 'rgba(0, 0, 0, 0)'],
            ['body', 'color', 'rgb(0, 0, 0)'],
            ['h1', 'color', 'rgb(255, 0, 0)'],
            ['a', 'color', 'rgb(0, 0, 238)'],
        ]);
        if ((await backgroundUtils.getManifest()).manifest_version === 3) {
            expect(await backgroundUtils.getChromeStorage('session', ['system-color-state'])).toEqual({
                'system-color-state': {wasLastColorSchemeDark: false},
            });
        }

        await emulateColorScheme('dark');

        await expectStyles([
            ['document', 'background-color', 'rgb(24, 26, 27)'],
            ['document', 'color', 'rgb(232, 230, 227)'],
            ['body', 'background-color', 'rgb(24, 26, 27)'],
            ['body', 'color', 'rgb(232, 230, 227)'],
            ['h1', 'color', 'rgb(255, 26, 26)'],
            ['a', 'color', 'rgb(51, 145, 255)'],
        ]);

        await emulateColorScheme('light');

        await expectStyles([
            ['document', 'background-color', 'rgba(0, 0, 0, 0)'],
            ['document', 'color', 'rgb(0, 0, 0)'],
            ['body', 'background-color', 'rgba(0, 0, 0, 0)'],
            ['body', 'color', 'rgb(0, 0, 0)'],
            ['h1', 'color', 'rgb(255, 0, 0)'],
            ['a', 'color', 'rgb(0, 0, 238)'],
        ]);

        await popupUtils.click(automationSystemSelector);

        await expectStyles([
            ['document', 'background-color', 'rgb(24, 26, 27)'],
            ['document', 'color', 'rgb(232, 230, 227)'],
            ['body', 'background-color', 'rgb(24, 26, 27)'],
            ['body', 'color', 'rgb(232, 230, 227)'],
            ['h1', 'color', 'rgb(255, 26, 26)'],
            ['a', 'color', 'rgb(51, 145, 255)'],
        ]);
    });

    // Note: this test is relevant only to Firefox and Thunderbird
    it('should ignore color watcher messages from subframes', async () => {
        const darkPageExpectations: StyleExpectations = [
            ['document', 'background-color', 'rgb(24, 26, 27)'],
            ['document', 'color', 'rgb(232, 230, 227)'],
            ['body', 'background-color', 'rgb(24, 26, 27)'],
            ['body', 'color', 'rgb(232, 230, 227)'],
            ['h1', 'color', 'rgb(255, 26, 26)'],
            ['a', 'color', 'rgb(51, 145, 255)'],
        ];

        const lightPageExpectations: StyleExpectations = [
            ['document', 'background-color', 'rgba(0, 0, 0, 0)'],
            ['document', 'color', 'rgb(0, 0, 0)'],
            ['body', 'background-color', 'rgba(0, 0, 0, 0)'],
            ['body', 'color', 'rgb(0, 0, 0)'],
            ['h1', 'color', 'rgb(255, 0, 0)'],
            ['a', 'color', 'rgb(0, 0, 238)'],
        ];

        const darkSubframePageExpectations: StyleExpectations = [
            [['iframe', 'h1'], 'color', 'rgb(255, 26, 26)'],
            [['iframe', 'a'], 'color', 'rgb(51, 145, 255)'],
        ];

        const lightSubframePageExpectations: StyleExpectations = [
            [['iframe', 'h1'], 'color', 'rgb(255, 0, 0)'],
            [['iframe', 'a'], 'color', 'rgb(0, 0, 238)'],
        ];

        let releaseSubframe!: () => void;
        const subframeResponse = new Promise<void>((resolve) => {
            releaseSubframe = resolve;
        });
        const topReady = awaitForEvent('ready-/');
        const loadCompleted = loadTestPage({
            '/': multiline(
                '<!DOCTYPE html>',
                '<html>',
                '<head>',
                '    <style>',
                '        h1 { color: red; }',
                '    </style>',
                '</head>',
                '<body>',
                `    <h1>Color scheme detector</h1>`,
                '    <p>Text</p>',
                '    <a href="#">Link</a>',
                '    <iframe src="/subframe.html" style="color-scheme: light"></iframe>',
                '</body>',
                '</html>',
            ),
            '/subframe.html': async (_, res) => {
                res.statusCode = 200;
                res.setHeader('Content-Type', 'text/html');

                await subframeResponse;

                res.end(
                    multiline(
                        '<!DOCTYPE html>',
                        '<html>',
                        '<head>',
                        '    <style>',
                        '        h1 { color: red; }',
                        '    </style>',
                        '</head>',
                        '<body>',
                        '    <h1>Header</h1>',
                        '    <p>Text</p>',
                        '    <a href="#">Link</a>',
                        '</body>',
                        '</html>',
                    ),
                    'utf8'
                );
            },
        }, {
            waitUntil: 'domcontentloaded',
        });

        try {
            // The browser can finish top-level navigation only after the held frame loads.
            await Promise.race([topReady, loadCompleted]);

            await emulateColorScheme('dark');
            await expectStyles(darkPageExpectations);

            await popupUtils.click(automationMenuSelector);
            await popupUtils.click(automationSystemSelector);

            await expectStyles(darkPageExpectations);

            const subframeReady = awaitForEvent('ready-/subframe.html');
            releaseSubframe();
            await Promise.all([loadCompleted, subframeReady]);

            await expectStyles(darkSubframePageExpectations);
            await expectStyles(darkPageExpectations);

            await emulateColorScheme('light');

            await expectStyles(lightPageExpectations);
            await expectStyles(lightSubframePageExpectations);

            await popupUtils.click(automationSystemSelector);

            await expectStyles(darkPageExpectations);
        } finally {
            releaseSubframe();
            await loadCompleted.catch(() => {});
        }
    });

    it.each([
        ['a live fixture', null, false],
        ['an excluded document', 'dark', true],
    ] as const)('should restore settings and color emulation after failure on %s', async (_, override, excluded) => {
        await loadBasicPage('Teardown fixture');
        if (override) {
            await emulateColorScheme(override);
        }
        const saved = await snapshotToggleState();
        const savedColorScheme = await getColorScheme();
        expect(saved.scheme.override).toBe(override);
        if (product === 'firefox') {
            expect(saved.scheme.pageOverride).toBe(override);
        }

        const failure = new Error('Simulated failure before normal cleanup');
        const changedColorScheme = savedColorScheme === 'dark' ? 'light' : 'dark';
        const failBeforeCleanup = async () => {
            try {
                await emulateColorScheme(changedColorScheme);
                await backgroundUtils.changeSettings({
                    enabled: false,
                    automation: {...saved.settings.automation, enabled: true, mode: AutomationMode.SYSTEM},
                });
                await expect(getColorScheme()).resolves.toBe(changedColorScheme);
                if (excluded) {
                    await loadExcludedPage();
                }
                throw failure;
            } finally {
                await saved.restore();
            }
        };
        await expect(failBeforeCleanup()).rejects.toBe(failure);

        const restored = await snapshotToggleState();
        expect(restored.settings).toEqual(saved.settings);
        expect(restored.scheme.override).toBe(override);
        if (product === 'firefox') {
            expect(restored.scheme.pageOverride).toBe(excluded ? undefined : override);
        }
        await expect(getColorScheme()).resolves.toBe(savedColorScheme);
        await loadBasicPage('Fresh fixture after teardown');
        await expectStyles([['h1', 'color', 'rgb(255, 26, 26)']]);
    });

    it('should have new design button on desktop', async () => {
        await devtoolsUtils.click('.settings-tab-panel__button:nth-child(4)');
        expect(await devtoolsUtils.exists('.preview-design-button'));
    });

    it('should apply the dynamic theme to the page stylesheet', async () => {
        await loadBasicPage('Dynamic styles');

        expect(await pageUtils.evaluateScript(() => document.documentElement.dataset.darkreaderMode)).toBe('dynamic');
        await expectStyles([['h1', 'color', 'rgb(255, 26, 26)']]);
    });
});
