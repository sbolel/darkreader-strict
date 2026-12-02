import {multiline} from '../../support/test-utils';

async function loadBasicPage(header = 'E2E test page') {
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

describe('Test environment', () => {
    it('themes the fixture host and keeps localhost unthemed', async () => {
        await loadBasicPage();
        await emulateColorScheme('light');
        await expectPageStyles(expect, ['h1', 'color', 'rgb(255, 26, 26)']);
        await loadExcludedPage();
        await expectPageStyles(expect, ['h1', 'color', 'rgb(255, 0, 0)']);
        expect(await pageUtils.evaluateScript(() => document.documentElement.hasAttribute('data-darkreader-mode'))).toBe(false);
    });

    it('should turn On/Off', async () => {
        await loadBasicPage();

        const initialColorScheme = await getColorScheme();
        const overrideColorScheme = initialColorScheme === 'dark' ? 'light' : 'dark';

        expect(initialColorScheme === 'light' || initialColorScheme === 'dark');
        if (product === 'firefox') {
            await expect(backgroundUtils.getColorScheme()).resolves.toBe(initialColorScheme);
        }

        await emulateColorScheme(overrideColorScheme);
        await expect(getColorScheme()).resolves.toBe(overrideColorScheme);
        if (product === 'firefox') {
            await expect(backgroundUtils.getColorScheme()).resolves.toBe(overrideColorScheme);
        }
    });
});
