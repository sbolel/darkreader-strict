import TabManager from '../../../src/background/tab-manager';
import {createDocumentPolicy} from '../../../src/inject/document-policy';
import {MessageTypeCStoBG} from '../../../src/utils/message';

function frameAt(href: string, parent?: Window): Window {
    const {origin} = new URL(href);
    const frame = Object.assign(new EventTarget(), {
        origin,
        location: {href, origin, ancestorOrigins: parent ? [parent.location.origin, ...Array.from(parent.location.ancestorOrigins)] : []},
        navigation: Object.assign(new EventTarget(), {currentEntry: {}}),
    }) as unknown as Window;
    Object.defineProperties(frame, {parent: {value: parent || frame}, top: {value: parent?.top || frame}});
    return frame;
}

const ordinaryOrigin = 'https://fixture.example.org';
const pathSensitiveOrigin = 'https://fixture.proton.me';

test('a path-sensitive intermediate requires a readable, observable allowed path', () => {
    const top = frameAt(ordinaryOrigin);
    const intermediate = frameAt(`${pathSensitiveOrigin}/mail`, top);
    expect(createDocumentPolicy(frameAt(ordinaryOrigin, intermediate))).toBeNull();
    expect(createDocumentPolicy(frameAt(pathSensitiveOrigin, intermediate))).toBeTruthy();
    intermediate.location.href = `${pathSensitiveOrigin}/%70ass/item`;
    expect(createDocumentPolicy(frameAt(pathSensitiveOrigin, intermediate))).toBeNull();
    intermediate.location.href = `${pathSensitiveOrigin}/mail`;
    Object.defineProperty(intermediate.navigation, 'currentEntry', {value: null});
    expect(createDocumentPolicy(frameAt(pathSensitiveOrigin, intermediate))).toBeNull();
});

test('missing or opaque ancestor origins cannot establish a complete chain', () => {
    const child = frameAt(ordinaryOrigin, frameAt(pathSensitiveOrigin));
    Object.defineProperty(child.location, 'ancestorOrigins', {configurable: true, value: []});
    expect(createDocumentPolicy(child)).toBeNull();
    Object.defineProperty(child.location, 'ancestorOrigins', {value: ['null']});
    expect(createDocumentPolicy(child)).toBeNull();
});

test('an intermediate route change synchronously cleans its active descendants and preserves a permitted sibling', () => {
    const top = frameAt(ordinaryOrigin);
    const intermediate = frameAt(`${pathSensitiveOrigin}/mail`, top);
    const child = frameAt(`${pathSensitiveOrigin}/child`, intermediate);
    const grandchild = frameAt(`${pathSensitiveOrigin}/grandchild`, child);
    const sibling = frameAt(ordinaryOrigin, top);
    const policies = [intermediate, child, grandchild, sibling].map((frame) => createDocumentPolicy(frame)!);
    const cleanups = policies.map(() => jest.fn());
    policies.forEach((policy, i) => policy.onRevoke(cleanups[i]));
    intermediate.location.href = `${pathSensitiveOrigin}/mail/other`;
    intermediate.navigation.dispatchEvent(new Event('currententrychange'));
    expect(policies.map((policy) => policy.isAllowed())).toEqual([true, true, true, true]);
    intermediate.location.href = `${pathSensitiveOrigin}/pass`;
    intermediate.navigation.dispatchEvent(new Event('currententrychange'));
    expect(cleanups.map((cleanup) => cleanup.mock.calls.length)).toEqual([1, 1, 1, 0]);
    expect(policies.map((policy) => policy.isAllowed())).toEqual([false, false, false, true]);
});

test('a delayed renderer checks current document state even before the navigation event arrives', () => {
    const intermediate = frameAt(pathSensitiveOrigin);
    const child = frameAt(pathSensitiveOrigin, intermediate);
    const policy = createDocumentPolicy(child)!;
    const cleanup = jest.fn();
    policy.onRevoke(cleanup);
    intermediate.location.href = `${pathSensitiveOrigin}/pass`;
    expect(policy.isAllowed()).toBe(false);
    expect(cleanup).toHaveBeenCalledTimes(1);
    intermediate.navigation.dispatchEvent(new Event('currententrychange'));
    expect(cleanup).toHaveBeenCalledTimes(1);
    const lateCleanup = jest.fn();
    policy.onRevoke(lateCleanup);
    expect(lateCleanup).toHaveBeenCalledTimes(1);
});

test('the worker waits for startup and rechecks each exact document before scheduling renderer files', async () => {
    const top = frameAt(ordinaryOrigin);
    const intermediate = frameAt(pathSensitiveOrigin, top);
    const documents = new Map([
        ['child', frameAt(pathSensitiveOrigin, intermediate)],
        ['sibling', frameAt(ordinaryOrigin, top)],
    ]);
    for (const frame of documents.values()) {
        frame.__darkreader__documentPolicy = createDocumentPolicy(frame)!;
    }
    let onMessage!: Parameters<typeof chrome.runtime.onMessage.addListener>[0];
    const executeScript = jest.fn(async (request: {target: {documentIds: string[]}; func?: () => boolean}) => {
        if (request.func) {
            Object.defineProperty(globalThis, 'window', {configurable: true, value: documents.get(request.target.documentIds[0])});
            return [{result: request.func()}];
        }
        return [];
    });
    const chromeMock = {
        runtime: {id: 'extension', onMessage: {addListener: (listener: typeof onMessage) => onMessage = listener}},
        scripting: {executeScript},
        storage: {session: {}},
        tabs: {onRemoved: {addListener: jest.fn()}, onUpdated: {addListener: jest.fn()}},
    };
    Object.defineProperty(globalThis, 'chrome', {configurable: true, value: chromeMock});
    Object.assign(globalThis, {__CHROMIUM_MV3__: true});
    const startup = Promise.withResolvers<void>();
    try {
        TabManager.init({getConnectionMessage: jest.fn(), getTabMessage: jest.fn(), onColorSchemeChange: jest.fn(), waitUntilReady: () => startup.promise});
        let frameId = 0;
        const replies = new Map<string, jest.Mock>();
        for (const [documentId, frame] of documents) {
            const sender = {id: 'extension', documentId, frameId: ++frameId, origin: frame.origin, url: frame.location.href, tab: {id: 7, url: top.location.href}};
            const reply = jest.fn();
            replies.set(documentId, reply);
            expect(onMessage({type: MessageTypeCStoBG.REQUEST_INJECTION}, sender as chrome.runtime.MessageSender, reply)).toBe(true);
        }
        expect(executeScript).not.toHaveBeenCalled();
        intermediate.location.href = `${pathSensitiveOrigin}/pass`;
        startup.resolve();
        await new Promise<void>((resolve) => setImmediate(resolve));
        expect(executeScript).toHaveBeenCalledTimes(3);
        expect(executeScript.mock.calls[2][0]).toEqual({
            target: {tabId: 7, documentIds: ['sibling']}, world: 'ISOLATED', injectImmediately: true,
            files: ['inject/index.js'],
        });
        expect(replies.get('child')).toHaveBeenCalledWith(false);
        expect(replies.get('sibling')).toHaveBeenCalledWith(true);
    } finally {
        Object.assign(globalThis, {__CHROMIUM_MV3__: false});
        Reflect.deleteProperty(globalThis, 'chrome');
        Reflect.deleteProperty(globalThis, 'window');
    }
});

test.each([true, false])('an ordinary mail message takes the default enabled path only for Thunderbird (Thunderbird = %s)', async (thunderbird) => {
    const mail = 'mailbox://nobody@local/Mail/Inbox?number=1';
    Object.assign(globalThis, {__THUNDERBIRD__: thunderbird, __CHROMIUM_MV3__: !thunderbird});
    try {
        // Platform and preference defaults are selected when their modules load.
        await jest.isolateModulesAsync(async () => {
            const {isProtectedTabURL} = await import('../../../src/background/security/url-policy');
            const {DEFAULT_SETTINGS} = await import('../../../src/defaults');
            const {isURLEnabled} = await import('../../../src/utils/url');
            const isProtected = isProtectedTabURL(mail);
            expect(DEFAULT_SETTINGS.enableForProtectedPages).toBe(false);
            expect(isProtected).toBe(!thunderbird);
            expect(isURLEnabled(mail, DEFAULT_SETTINGS, {isProtected})).toBe(thunderbird);
        });
    } finally {
        Object.assign(globalThis, {__THUNDERBIRD__: false, __CHROMIUM_MV3__: false});
    }
});
