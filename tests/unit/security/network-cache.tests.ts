import type * as Network from '../../../src/utils/network';

const originalChrome = Object.getOwnPropertyDescriptor(globalThis, 'chrome');

afterEach(() => {
    Object.assign(globalThis, {__CHROMIUM_MV3__: false, __FIREFOX_MV2__: false, __TEST__: true});
    jest.restoreAllMocks();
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

describe('network cache, redirect, and failure-tracker hardening', () => {
    const origin = 'https://page.example.org';
    let network: typeof Network;

    async function loadNetwork(globals: Record<string, unknown> = {}) {
        Object.assign(globalThis, globals);
        await jest.isolateModulesAsync(async () => {
            network = await import('../../../src/utils/network');
        });
    }

    test.each([
        {label: 'omitted forceCache', forceCache: undefined, expected: 'no-store'},
        {label: 'explicit false', forceCache: false, expected: 'no-store'},
        {label: 'explicit true', forceCache: true, expected: 'force-cache'},
    ])('defaults getOKResponse cache to $expected for $label', async ({forceCache, expected}) => {
        await loadNetwork();
        const fetch = jest.spyOn(globalThis, 'fetch').mockResolvedValue(
            new Response('body { color: black; }', {headers: {'Content-Type': 'text/css'}}),
        );
        await expect(network.loadAsText(`${origin}/app.css`, 'text/css', origin, forceCache)).resolves.toContain('color');
        expect(fetch).toHaveBeenCalledWith(`${origin}/app.css`, expect.objectContaining({cache: expected}));
    });

    test('omits referrer and blocks unsafe redirect targets before MIME inspection on Firefox opaqueredirect', async () => {
        await loadNetwork({__FIREFOX_MV2__: true, __TEST__: false});
        const opaque = Object.defineProperty(new Response(null), 'type', {value: 'opaqueredirect'});
        const cancel = jest.fn(() => Promise.resolve());
        const redirected = Object.defineProperties(
            new Response(new ReadableStream<Uint8Array>({cancel}), {headers: {'Content-Type': 'text/html'}}),
            {
                redirected: {value: true},
                url: {value: 'http://localhost/app.css'},
            },
        );
        const fetch = jest.spyOn(globalThis, 'fetch');
        fetch.mockResolvedValueOnce(opaque).mockResolvedValueOnce(redirected);

        await expect(network.loadAsText(`${origin}/app.css`, 'text/css', origin)).rejects.toThrow('Cross-origin limit reached');
        expect(fetch).toHaveBeenNthCalledWith(1, `${origin}/app.css`, expect.objectContaining({
            cache: 'no-store',
            redirect: 'manual',
            referrer: origin,
        }));
        expect(fetch).toHaveBeenNthCalledWith(2, `${origin}/app.css`, {
            cache: 'no-store',
            credentials: 'omit',
            referrerPolicy: 'no-referrer',
        });
        expect(cancel).toHaveBeenCalledTimes(1);
    });

    test('keeps request failure tracking stubbed as a no-op', async () => {
        await loadNetwork({__CHROMIUM_MV3__: true, chrome: {extension: {inIncognitoContext: false}}});
        for (let i = 0; i < 32; i++) {
            network.countRequestFailure(origin);
        }
        expect(network.hasTooManyFailures(origin)).toBe(false);
    });
});
