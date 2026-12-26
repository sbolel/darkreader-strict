import {execFileSync} from 'node:child_process';

import type {Theme} from '../../../src/definitions';
import {rootDir} from '../../support/test-utils';

const commands = ['INVERT', 'IGNORE INLINE STYLE', 'TARGET', 'MATCH'];
const malformed = 'svg[class*="Logotype_logotype"] {';

test('Strict validates selector directives per line while preserving valid selector text', () => {
    const valid = [
        'example.org', 'INVERT', 'a[href="https://example.org/path"]::after', 'svg:has(use[href$="#tree"])',
        'IGNORE INLINE STYLE', 'svg[class*="Logotype_logotype"]', 'div:not(.a, .b) *',
        '================================', 'example.org', 'TARGET', 'html', 'MATCH', '[data-theme="dark"]',
    ].join('\n');
    const input = commands.map((command) => [
        'example.org', 'CSS', 'a {', '    color: red;', '}', command, '.valid', malformed, '.later',
    ].join('\r\n'));
    // Load the actual ESM compiler with Node, as the build does.
    const result = execFileSync(process.execPath, ['--input-type=module', '-e', `
        import {getStrictSiteFixes, isSiteFixesFile} from './tasks/strict-site-fixes.js';
        const errors = ${JSON.stringify(input)}.map((source) => {
            try {
                getStrictSiteFixes(source);
                return null;
            } catch (error) {
                return error.message;
            }
        });
        console.log(JSON.stringify({
            errors,
            valid: getStrictSiteFixes(${JSON.stringify(valid)}),
            files: ['dynamic-theme-fixes', 'inversion-fixes', 'detector-hints', 'dark-sites'].map((name) => isSiteFixesFile('src/config/' + name + '.config')),
        }));
    `], {cwd: rootDir, encoding: 'utf8'});
    const {errors, valid: output, files} = JSON.parse(result);
    for (const [i, command] of commands.entries()) {
        expect(errors[i]).toContain(command);
        expect(errors[i]).toContain('line 8');
        expect(errors[i]).toContain(malformed);
    }
    expect(output).toBe(valid);
    expect(files).toEqual([true, true, true, false]);
});

test('a malformed custom inline exception leaves subsequent valid matches active', async () => {
    Object.assign(globalThis, {
        __CHROMIUM_MV3__: true,
        document: new EventTarget(),
        window: globalThis,
        location: new URL('https://example.org/'),
    });
    try {
        const {overrideInlineStyle} = await import('../../../src/inject/dynamic-theme/inline-style');
        const matches = jest.fn((selector: string) => {
            if (selector === malformed) {
                throw new DOMException('Invalid selector', 'SyntaxError');
            }
            return selector === '.logo';
        });
        const removeAttribute = jest.fn();
        const selectors = [malformed, '.logo'];
        for (let i = 0; i < 2; i++) {
            const element = {parentNode: {}, hasAttribute: () => false, removeAttribute, matches};
            overrideInlineStyle(element as unknown as HTMLElement, {} as Theme, selectors, []);
        }
        expect(matches.mock.calls).toEqual([[malformed], ['.logo'], ['.logo']]);
        expect(removeAttribute).toHaveBeenCalledWith('data-darkreader-inline-color');
    } finally {
        Object.assign(globalThis, {__CHROMIUM_MV3__: false});
        for (const key of ['document', 'window', 'location']) {
            Reflect.deleteProperty(globalThis, key);
        }
    }
});
