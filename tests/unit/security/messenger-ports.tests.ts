import Messenger from '../../../src/background/messenger';
import type {ExtensionAdapter} from '../../../src/background/messenger';
import {MessageTypeUItoBG} from '../../../src/utils/message';

jest.mock('../../../src/utils/platform', () => ({...jest.requireActual('../../../src/utils/platform'), isFirefox: true}));

type Listener = (...args: any[]) => unknown;

function event<T extends Listener>() {
    const listeners = new Set<T>();
    return {
        addListener: (listener: T) => listeners.add(listener),
        removeListener: (listener: T) => listeners.delete(listener),
        dispatch: (...args: Parameters<T>) => listeners.forEach((listener) => listener(...args)),
    };
}

const id = 'test-addon';
const getURL = (path: string) => `moz-extension://local-fixture${path}`;
const ui = {url: getURL('/ui/devtools/index.html'), id};
const originalChrome = globalThis.chrome;
const adapter = {
    waitUntilReady: jest.fn(async () => {}),
    collect: jest.fn(async () => ({enabled: true})),
    collectDevToolsData: jest.fn(async () => ({dynamic: 'local fixture'})),
    applyDevFixes: jest.fn(() => null),
};
let onConnect: ReturnType<typeof event<(port: chrome.runtime.Port) => void>>;
let onMessage: ReturnType<typeof event<(message: unknown, sender: chrome.runtime.MessageSender, respond: () => void) => void>>;

function connect(name: string, sender?: chrome.runtime.MessageSender) {
    const port = {
        name, sender,
        disconnect: jest.fn(),
        postMessage: jest.fn(),
        onMessage: event<(message: unknown) => void>(),
        onDisconnect: event<() => void>(),
    };
    onConnect.dispatch(port as unknown as chrome.runtime.Port);
    return port;
}

beforeEach(() => {
    onConnect = event();
    onMessage = event();
    globalThis.chrome = {runtime: {id, getURL, onConnect, onMessage}} as unknown as typeof chrome;
    Messenger.init(adapter as unknown as ExtensionAdapter);
});

afterEach(() => {
    jest.clearAllMocks();
    globalThis.chrome = originalChrome;
});

test.each([MessageTypeUItoBG.GET_DATA, MessageTypeUItoBG.GET_DEVTOOLS_DATA])('trusted UI can read %s through a Firefox port', async (name) => {
    const port = connect(name, ui);
    await new Promise(setImmediate);
    expect(port.disconnect).not.toHaveBeenCalled();
    expect(adapter.waitUntilReady).toHaveBeenCalledTimes(1);
    expect(port.postMessage).toHaveBeenCalledWith({data: name === MessageTypeUItoBG.GET_DATA ? {enabled: true} : {dynamic: 'local fixture'}});
});

test.each([undefined, {id, url: 'https://fixture.example.test/'}, {...ui, id: 'other-addon'}, {url: ui.url},
    {id, url: getURL('/ui/other/index.html')}])('untrusted or absent sender is denied before any read or write adapter', async (sender) => {
    for (const name of [MessageTypeUItoBG.GET_DATA, MessageTypeUItoBG.GET_DEVTOOLS_DATA, MessageTypeUItoBG.APPLY_DEV_FIXES]) {
        const port = connect(name, sender);
        port.onMessage.dispatch({data: {type: 'dynamic', text: 'sample'}});
        expect(port.disconnect).toHaveBeenCalled();
    }
    if (sender) {
        onMessage.dispatch({type: MessageTypeUItoBG.GET_DATA}, sender, jest.fn());
    }
    await new Promise(setImmediate);
    Object.values(adapter).forEach((method) => expect(method).not.toHaveBeenCalled());
});

test('named dev-fix port accepts one valid operation from the UI', async () => {
    const port = connect(MessageTypeUItoBG.APPLY_DEV_FIXES, ui);
    const payload = {data: {type: 'static', text: 'example.test'}};
    port.onMessage.dispatch(payload);
    port.onMessage.dispatch(payload);
    await new Promise(setImmediate);
    expect(adapter.applyDevFixes).toHaveBeenCalledTimes(1);
    expect(adapter.applyDevFixes).toHaveBeenCalledWith('static', 'example.test');
    expect(port.postMessage).toHaveBeenCalledWith({data: null});
});

test.each([null, {}, {data: {type: 'other', text: 'sample'}}, {data: {type: 'dynamic', text: 12}},
    {data: {type: 'dynamic', text: 'sample', extra: 1}}, {data: {type: 'dynamic', text: 'sample'}, extra: 1}])('malformed requests disconnect before invoking an adapter', (message) => {
    const port = connect(MessageTypeUItoBG.APPLY_DEV_FIXES, ui);
    port.onMessage.dispatch(message);
    expect(port.disconnect).toHaveBeenCalled();
    Object.values(adapter).forEach((method) => expect(method).not.toHaveBeenCalled());
});

test('other operation names are refused even for the UI', () => {
    const port = connect(MessageTypeUItoBG.RESET_DEV_FIXES, ui);
    expect(port.disconnect).toHaveBeenCalled();
    Object.values(adapter).forEach((method) => expect(method).not.toHaveBeenCalled());
});
