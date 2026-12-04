import type * as Network from '../../../src/utils/network';

const originalChrome = Object.getOwnPropertyDescriptor(globalThis, 'chrome');

afterEach(() => {
    Object.assign(globalThis, {__CHROMIUM_MV3__: false});
    if (originalChrome) {
        Object.defineProperty(globalThis, 'chrome', originalChrome);
    } else {
        Reflect.deleteProperty(globalThis, 'chrome');
    }
});

test.each([
    {context: 'the standalone library', isExtension: false, chrome: {extension: {inIncognitoContext: false}}, allowed: false},
    {context: 'an extension without chrome', isExtension: true, chrome: undefined, allowed: false},
    {context: 'an extension without chrome.extension', isExtension: true, chrome: {}, allowed: false},
    {context: 'an extension with unknown incognito status', isExtension: true, chrome: {extension: {}}, allowed: false},
    {context: 'an incognito extension', isExtension: true, chrome: {extension: {inIncognitoContext: true}}, allowed: false},
    {context: 'a non-incognito extension', isExtension: true, chrome: {extension: {inIncognitoContext: false}}, allowed: true},
])('disk cache policy for $context', async ({isExtension, chrome, allowed}) => {
    Object.assign(globalThis, {__CHROMIUM_MV3__: isExtension});
    if (chrome === undefined) {
        Reflect.deleteProperty(globalThis, 'chrome');
    } else {
        Object.assign(globalThis, {chrome});
    }
    await jest.isolateModulesAsync(async () => {
        const {canUseDiskCache} = await import('../../../src/utils/platform');
        expect(canUseDiskCache()).toBe(allowed);
    });
});

describe('request failure tracking', () => {
    const origin = 'https://page.example.org';
    let network: typeof Network;

    function recordFailures(origin: string, count: number) {
        for (let i = 0; i < count; i++) {
            network.countRequestFailure(origin);
        }
    }

    beforeEach(async () => {
        jest.useFakeTimers({now: 0});
        Object.assign(globalThis, {__CHROMIUM_MV3__: true, chrome: {extension: {inIncognitoContext: false}}});
        await jest.isolateModulesAsync(async () => {
            network = await import('../../../src/utils/network');
        });
    });

    afterEach(() => jest.useRealTimers());

    test('ignores failures recorded in incognito', () => {
        Object.assign(globalThis, {chrome: {extension: {inIncognitoContext: true}}});
        recordFailures(origin, 16);
        expect(network.hasTooManyFailures(origin)).toBe(false);

        Object.assign(globalThis, {chrome: {extension: {inIncognitoContext: false}}});
        network.countRequestFailure(origin);
        expect(network.hasTooManyFailures(origin)).toBe(false);
    });

    test('trips on the sixteenth failure for an origin', () => {
        recordFailures(origin, 15);
        expect(network.hasTooManyFailures(origin)).toBe(false);

        network.countRequestFailure(origin);
        expect(network.hasTooManyFailures(origin)).toBe(true);
        expect(network.hasTooManyFailures('https://other.example.org')).toBe(false);
    });

    test('expires failures ten minutes after the last failure', () => {
        const tenMinutes = 10 * 60 * 1000;
        recordFailures(origin, 15);
        jest.advanceTimersByTime(1000);
        network.countRequestFailure(origin);

        jest.advanceTimersByTime(tenMinutes - 1);
        expect(network.hasTooManyFailures(origin)).toBe(true);

        jest.advanceTimersByTime(2);
        expect(network.hasTooManyFailures(origin)).toBe(false);
        network.countRequestFailure(origin);
        expect(network.hasTooManyFailures(origin)).toBe(false);
    });

    test('evicts the oldest record when a sixty-fifth origin is added', () => {
        const origins = Array.from({length: 64}, (_, index) => `https://site-${index}.example.org`);
        for (const siteOrigin of origins) {
            recordFailures(siteOrigin, 16);
        }
        expect(origins.filter(network.hasTooManyFailures)).toEqual(origins);

        recordFailures(origin, 16);
        expect(network.hasTooManyFailures(origin)).toBe(true);
        expect(origins.filter(network.hasTooManyFailures)).toEqual(origins.slice(1));
    });
});
