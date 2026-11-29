import Messenger from '../../../src/background/messenger';
import {fetchStylesheet, isAllowedFetchURL, isRestrictedSensitiveUrl} from '../../../src/background/security/url-policy';
import {DEFAULT_SETTINGS} from '../../../src/defaults';
import {isURLEnabled} from '../../../src/utils/url';

const cssURL = 'https://cdn.example.com/styles.css';
const cap = 2 * 1024 * 1024;

afterEach(() => {
    jest.restoreAllMocks();
    jest.useRealTimers();
});

const blockedURLs = [
    '', '/relative.css', 'http://example.com/', 'ftp://example.com/', 'file:///style.css',
    'data:text/css,body{}', 'blob:https://example.com/style', 'javascript:void(0)', 'about:blank',
    'chrome-extension://abc/style.css', 'chrome://settings/', 'wss://example.com/', 'ws://example.com/',
    'https://localhost', 'https://one.localhost.', 'https://printer.local', 'https://a.internal/',
    'https://host.lan/', 'https://home.arpa/', 'https://host.home.arpa./', 'https://server',
    'https://127.0.0.1/', 'https://10.1.2.3/', 'https://172.31.255.255/', 'https://192.168.1.1/',
    'https://169.254.1.1/', 'https://100.64.0.1/', 'https://0.0.0.0/', 'https://8.8.8.8/',
    'https://[::1]/', 'https://[fe80::1]/', 'https://[::ffff:192.168.0.1]/', 'https://[2001:db8::1]/',
    'https://127.1/', 'https://2130706433/', 'https://0x7f000001/', 'https://0177.0.0.1/',
    'https://user@example.com/', 'https://user:password@example.com/', 'https://:password@example.com/',
    'https://example.com:444/', 'https://example.com:80/', 'https://a.nip.io/', 'https://localtest.me/',
    'https://DarkReader.org./blog/posts.json', 'https://raw.githubusercontent.com/config',
];

test.each(blockedURLs)('rejects %j before fetch', async (url) => {
    const fetch = jest.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('unexpected fetch'));
    expect(isAllowedFetchURL(url)).toBe(false);
    await expect(fetchStylesheet(url)).rejects.toThrow('URL is restricted');
    expect(fetch).not.toHaveBeenCalled();
});

test.each([cssURL, 'https://cdn.example.com:443/a', 'https://cdn.example.com./a'])('allows %s', (url) => {
    expect(isAllowedFetchURL(url)).toBe(true);
});

test.each([
    'http://router/', 'https://host.local/', 'https://a.b.localhost./', 'https://10.0.0.5/',
    'https://100.127.255.255/', 'https://[fc00::2]/', 'https://1password.com/', 'https://my.1password.com/',
    'https://vault.bitwarden.com/', 'https://bitwarden.eu/', 'https://foo.bitwarden.eu/',
    'https://proton.me/pass', 'https://account.proton.me/pass/', 'https://account.proton.me/%70ass/item',
    'https://pass.proton.me/', 'https://app.dashlane.com/', 'https://accounts.google.com./signin',
    'https://login.microsoftonline.com/common/', 'https://tenant.okta.com/', 'https://a.b.duosecurity.com/',
])('user settings cannot enable %s', (url) => {
    const settings = {...DEFAULT_SETTINGS, enableForProtectedPages: true, enabledFor: ['*'], enabledByDefault: true};
    expect(isRestrictedSensitiveUrl(url)).toBe(true);
    expect(isURLEnabled(url, settings, {isProtected: false})).toBe(false);
    expect(isAllowedFetchURL(url)).toBe(false);
});

test.each(['https://notbitwarden.com/', 'https://bitwarden.com.example.com/', 'https://proton.me/mail',
    'https://proton.me/passwords', 'http://news.example.org/', 'https://accounts.google.com.example.org/'])('permits unrelated site %s', (url) => {
    expect(isRestrictedSensitiveUrl(url)).toBe(false);
});

function cssResponse(chunks: Uint8Array[], headers: Record<string, string> = {}) {
    const body = new ReadableStream({
        start(controller) {
            chunks.forEach((chunk) => controller.enqueue(chunk));
            controller.close();
        },
    });
    return new Response(body, {headers: {'Content-Type': 'text/css', ...headers}});
}

test('uses the strict request options and decodes UTF-8 across chunks', async () => {
    const bytes = new TextEncoder().encode('/* é */');
    const fetch = jest.spyOn(globalThis, 'fetch').mockResolvedValue(cssResponse([bytes.slice(0, 4), bytes.slice(4)], {'Content-Type': 'Text/CSS; charset=utf-8'}));
    await expect(fetchStylesheet(cssURL)).resolves.toBe('/* é */');
    expect(fetch).toHaveBeenCalledWith(cssURL, {
        credentials: 'omit', cache: 'no-store', referrerPolicy: 'no-referrer', redirect: 'error', signal: expect.any(AbortSignal),
    });
});

test.each(['text/html', 'image/png', 'text/css-unsafe', 'text/plain', ''])('rejects unexpected MIME %j', async (mime) => {
    jest.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('body{}', {headers: {'Content-Type': mime}}));
    await expect(fetchStylesheet(cssURL)).rejects.toThrow('CSS response');
});

test.each([302, 404])('rejects HTTP status %i without another request', async (status) => {
    const fetch = jest.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, {status, headers: {'Content-Type': 'text/css'}}));
    await expect(fetchStylesheet(cssURL)).rejects.toThrow();
    expect(fetch).toHaveBeenCalledTimes(1);
});

test('rejects excessive Content-Length before reading', async () => {
    const response = cssResponse([], {'Content-Length': String(cap + 1)});
    const reader = jest.spyOn(response.body!, 'getReader');
    jest.spyOn(globalThis, 'fetch').mockResolvedValue(response);
    await expect(fetchStylesheet(cssURL)).rejects.toThrow('size limit');
    expect(reader).not.toHaveBeenCalled();
});

test.each([{}, {'Content-Length': '1'}])('enforces the cumulative limit with headers %j', async (headers) => {
    jest.spyOn(globalThis, 'fetch').mockResolvedValue(cssResponse([new Uint8Array(cap), new Uint8Array(1)], headers as Record<string, string>));
    await expect(fetchStylesheet(cssURL)).rejects.toThrow('size limit');
});

test('accepts exactly 2 MiB', async () => {
    jest.spyOn(globalThis, 'fetch').mockResolvedValue(cssResponse([new Uint8Array(cap)]));
    expect((await fetchStylesheet(cssURL)).length).toBe(cap);
});

test('aborts a stalled body at 5000 ms even after receiving headers', async () => {
    jest.useFakeTimers();
    let signal: AbortSignal;
    jest.spyOn(globalThis, 'fetch').mockImplementation(async (_, init) => {
        signal = init!.signal!;
        return new Response(new ReadableStream({
            start(controller) {
                signal.addEventListener('abort', () => controller.error(new Error('aborted')));
            },
        }), {headers: {'Content-Type': 'text/css'}});
    });
    const result = expect(fetchStylesheet(cssURL)).rejects.toThrow('aborted');
    await jest.advanceTimersByTimeAsync(4999);
    expect(signal!.aborted).toBe(false);
    await jest.advanceTimersByTimeAsync(1);
    await result;
});

describe('content-script fetch messages', () => {
    const sender = {
        id: 'extension', frameId: 0, url: 'https://site.example.org/', origin: 'https://site.example.org',
        tab: {id: 0, url: 'https://site.example.org/'},
    } as chrome.runtime.MessageSender;
    const request = {url: cssURL, responseType: 'text', mimeType: 'text/css', origin: 'https://site.example.org'};

    beforeAll(() => Object.defineProperty(globalThis, 'chrome', {value: {runtime: {id: 'extension'}}, configurable: true}));
    afterAll(() => Reflect.deleteProperty(globalThis, 'chrome'));

    test.each([{tab: undefined}, {tab: {id: -1}}, {url: undefined}, {url: 'about:blank'},
        {url: 'https://vault.bitwarden.com/'}, {id: 'another'}, {origin: 'null'},
        {tab: {id: 1, url: 'https://tenant.okta.com/'}}])('rejects invalid sender %j', async (overrides) => {
        const fetch = jest.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('unexpected fetch'));
        await expect(Messenger.fetchStylesheet(request, {...sender, ...overrides} as chrome.runtime.MessageSender)).rejects.toThrow('sender');
        expect(fetch).not.toHaveBeenCalled();
    });

    test.each([{responseType: 'data-url'}, {mimeType: 'image/png'}, {mimeType: undefined}])('rejects non-CSS payload %j', async (overrides) => {
        const fetch = jest.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('unexpected fetch'));
        await expect(Messenger.fetchStylesheet({...request, ...overrides}, sender)).rejects.toThrow('stylesheet requests');
        expect(fetch).not.toHaveBeenCalled();
    });

    test('accepts a stylesheet from a public document', async () => {
        jest.spyOn(globalThis, 'fetch').mockResolvedValue(cssResponse([]));
        await expect(Messenger.fetchStylesheet(request, sender)).resolves.toBe('');
    });
});
