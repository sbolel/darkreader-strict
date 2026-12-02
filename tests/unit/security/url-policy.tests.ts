import {isRestrictedSensitiveUrl} from '../../../src/background/security/url-policy';
import TabManager from '../../../src/background/tab-manager';
import {DEFAULT_SETTINGS} from '../../../src/defaults';
import {MessageTypeBGtoCS, MessageTypeCStoBG} from '../../../src/utils/message';
import {isURLEnabled} from '../../../src/utils/url';

const stylesheetURLs = [
    'https://cdn.example.com/theme.css', 'https://cdn.example.com:443/theme.css', 'https://cdn.example.com./theme.css',
    'https://site.example.org/theme.css',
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
});

test.each(['https://notbitwarden.com/', 'https://bitwarden.com.example.com/', 'https://proton.me/mail',
    'https://proton.me/passwords', 'http://news.example.org/', 'https://accounts.google.com.example.org/'])('permits unrelated site %s', (url) => {
    expect(isRestrictedSensitiveUrl(url)).toBe(false);
});

describe('background stylesheet messages', () => {
    const sender = {
        id: 'extension', frameId: 0, documentId: 'document', url: 'https://site.example.org/', origin: 'https://site.example.org',
        tab: {id: 0, url: 'https://site.example.org/'},
    } as chrome.runtime.MessageSender;
    const request = {
        type: MessageTypeCStoBG.FETCH, id: 'request-id',
        data: {url: 'https://cdn.example.com/theme.css', responseType: 'text', mimeType: 'text/css', origin: sender.origin},
    };
    let onMessage: Parameters<typeof chrome.runtime.onMessage.addListener>[0];
    const sendMessage = jest.fn().mockResolvedValue(undefined);
    const fetch = jest.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('body {}', {headers: {'Content-Type': 'text/css'}}));

    beforeAll(() => {
        function addListener(listener: typeof onMessage) {
            onMessage = listener;
        }
        const chromeMock = {
            runtime: {id: sender.id, onMessage: {addListener}},
            storage: {session: {}},
            tabs: {sendMessage, onRemoved: {addListener: jest.fn()}, onUpdated: {addListener: jest.fn()}},
        };
        Object.defineProperty(globalThis, 'chrome', {configurable: true, value: chromeMock});
        Object.assign(globalThis, {__CHROMIUM_MV3__: true});
        TabManager.init({getConnectionMessage: jest.fn(), getTabMessage: jest.fn(), onColorSchemeChange: jest.fn(), waitUntilReady: jest.fn()});
    });
    beforeEach(() => {
        sendMessage.mockClear();
        fetch.mockClear();
    });
    afterAll(() => {
        Object.assign(globalThis, {__CHROMIUM_MV3__: false});
        Reflect.deleteProperty(globalThis, 'chrome');
        fetch.mockRestore();
    });

    function dispatch(data: unknown, source = sender, id = request.id) {
        onMessage({...request, id, data}, source, jest.fn());
    }

    function expectDenial(id = request.id) {
        expect(fetch).not.toHaveBeenCalled();
        expect(sendMessage).toHaveBeenCalledWith(sender.tab!.id, {
            type: MessageTypeBGtoCS.FETCH_RESPONSE, id, error: 'Background stylesheet requests are disabled',
        }, {documentId: sender.documentId});
    }

    test.each(stylesheetURLs)('denies %j before a network request', (url) => {
        dispatch({...request.data, url});
        expectDenial();
    });

    test('repeated requests for the same DNS name are always denied', () => {
        for (const id of ['first', 'second']) {
            dispatch(request.data, sender, id);
            expectDenial(id);
        }
        expect(sendMessage).toHaveBeenCalledTimes(2);
    });

    test.each([null, {responseType: 'data-url'}, {mimeType: 'image/png'}, {targetAddressSpace: 'public'}])('denies payload %j', (data) => {
        dispatch(data && {...request.data, ...data});
        expectDenial();
    });

    test.each([{tab: undefined}, {tab: {id: -1}}, {url: undefined}, {url: 'about:blank'}, {frameId: undefined}, {documentId: undefined},
        {url: 'https://vault.bitwarden.com/'}, {id: 'another'}, {origin: 'null'},
        {tab: {id: 1, url: 'https://tenant.okta.com/'}}])('drops an invalid sender %j', (overrides) => {
        dispatch(request.data, {...sender, ...overrides} as chrome.runtime.MessageSender);
        expect(sendMessage).not.toHaveBeenCalled();
        expect(fetch).not.toHaveBeenCalled();
    });
});
