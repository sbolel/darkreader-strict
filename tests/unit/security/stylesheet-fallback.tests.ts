// Details and fetching use the real style manager. The sheet renderer is outside these checks.
const mockDisposeModifier = jest.fn();
jest.mock('../../../src/inject/dynamic-theme/stylesheet-modifier', () => ({
    createStyleSheetModifier: () => ({dispose: mockDisposeModifier}),
}));

const fixture = 'https://cdn.example.org/fixture.css';
const pageOrigin = 'https://page.example.org';
const flags = ['__CHROMIUM_MV2__', '__FIREFOX_MV2__', '__THUNDERBIRD__', '__CHROMIUM_MV3__'];

class TestLink extends EventTarget {
    href = fixture;
    sheet: {readonly cssRules: Array<{cssText: string}>} = {get cssRules(): Array<{cssText: string}> {
        throw new DOMException('This stylesheet is opaque', 'SecurityError');
    }};
    nextElementSibling = null;
}

beforeEach(() => {
    jest.resetModules();
    mockDisposeModifier.mockClear();
    Object.assign(globalThis, {
        window: globalThis,
        location: new URL(pageOrigin),
        document: Object.assign(new EventTarget(), {createElement: () => ({href: ''})}),
        HTMLLinkElement: TestLink,
        HTMLStyleElement: class {},
        MutationObserver: class {
            disconnect() {
            }
        },
        CSSStyleSheet: class {
            cssRules: Array<{cssText: string}> = [];
            replaceSync(text: string) {
                this.cssRules = [{cssText: text}];
            }
        },
    });
});
afterEach(() => {
    for (const key of ['window', 'location', 'document', 'HTMLLinkElement', 'HTMLStyleElement', 'MutationObserver', 'CSSStyleSheet', 'chrome']) {
        Reflect.deleteProperty(globalThis, key);
    }
    flags.forEach((flag) => Object.assign(globalThis, {[flag]: false}));
    jest.restoreAllMocks();
});

test.each(flags)('%s settles opaque sheets locally and retains readable CSSOM rules', async (flag) => {
    const sendMessage = jest.fn();
    const addListener = jest.fn();
    Object.assign(globalThis, {[flag]: true, chrome: {runtime: {sendMessage, onMessage: {addListener}}}});
    const fetch = jest.spyOn(globalThis, 'fetch');
    const {manageStyle} = await import('../../../src/inject/dynamic-theme/style-manager');
    const link = new TestLink();
    const callbacks = {loadingStart: jest.fn(), loadingEnd: jest.fn(), update: jest.fn()};
    const manager = manageStyle(link as unknown as HTMLLinkElement, callbacks);
    expect(manager.details({secondRound: false})).toBeNull();
    const rules = [{cssText: '.swatch { color: red; }'}];
    link.sheet = {cssRules: rules};
    expect(manager.details({secondRound: true})).toEqual({rules});
    expect(callbacks.loadingStart).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
    expect(sendMessage).not.toHaveBeenCalled();
    expect(addListener).not.toHaveBeenCalled();
});

test('an extension link releases the modifier for each retired stylesheet source', async () => {
    Object.assign(globalThis, {__CHROMIUM_MV3__: true});
    const {manageStyle} = await import('../../../src/inject/dynamic-theme/style-manager');
    const link = new TestLink();
    const firstRules = [{cssText: '.fixture { color: red }'}];
    const nextRules = [{cssText: '.fixture { color: green }'}];
    link.sheet = {cssRules: firstRules};
    const manager = manageStyle(link as unknown as HTMLLinkElement, {loadingStart: jest.fn(), loadingEnd: jest.fn(), update: jest.fn()});
    expect(manager.details({secondRound: false})).toEqual({rules: firstRules});

    link.href = 'https://page.example.org/new.css';
    expect(manager.details({secondRound: false})).toBeNull();
    expect(mockDisposeModifier).toHaveBeenCalledTimes(1);
    link.sheet = {cssRules: nextRules};
    expect(manager.details({secondRound: false})).toEqual({rules: nextRules});
    expect(mockDisposeModifier).toHaveBeenCalledTimes(1);

    manager.destroy();
    expect(mockDisposeModifier).toHaveBeenCalledTimes(2);
});

test('the standalone library can read an opaque sheet with its explicit fetch callback', async () => {
    await import('../../../src/api/chrome');
    const {setFetchMethod} = await import('../../../src/api/fetch');
    const {manageStyle} = await import('../../../src/inject/dynamic-theme/style-manager');
    const css = '.swatch { color: red; }';
    const fetch = jest.fn().mockResolvedValue(new Response(css));
    setFetchMethod(fetch);
    const link = new TestLink();
    let finish: () => void;
    const updated = new Promise<void>((resolve) => finish = resolve);
    const manager = manageStyle(link as unknown as HTMLLinkElement, {loadingStart: jest.fn(), loadingEnd: jest.fn(), update: () => finish()});
    expect(manager.details({secondRound: false})).toBeNull();
    await updated;
    expect(fetch).toHaveBeenCalledWith(fixture);
    expect(manager.details({secondRound: true})).toEqual({rules: [{cssText: css}]});
});
