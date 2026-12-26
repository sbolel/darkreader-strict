import type {Theme} from '../../../src/definitions';

// Exercise the real manager and its update scheduling without rendering CSS.
jest.mock('../../../src/inject/dynamic-theme/stylesheet-modifier', () => ({
    createStyleSheetModifier: () => ({
        modifySheet: ({prepareSheet}: {prepareSheet: () => void}) => prepareSheet(),
    }),
}));

class TestStyleRule {
    style = {length: 1};
    constructor(public selectorText: string) {}
}

class TestSheet {
    cssRules: TestStyleRule[] = [];
    insertRule(rule: string) {
        this.cssRules.push(new TestStyleRule(rule));
    }
}

afterEach(() => {
    for (const key of ['document', 'window', 'CSSStyleSheet', 'CSSStyleRule', 'requestAnimationFrame', 'cancelAnimationFrame']) {
        Reflect.deleteProperty(globalThis, key);
    }
    Object.assign(globalThis, {__FIREFOX_MV2__: false, __CHROMIUM_MV3__: false});
    jest.restoreAllMocks();
});

test.each([
    {browser: 'Firefox', shadow: false},
    {browser: 'Firefox', shadow: true},
    {browser: 'Chrome MV3', shadow: false},
    {browser: 'Chrome MV3', shadow: true},
])('$browser tracks adopted sheets and cancels pending updates on destroy (shadow: $shadow)', async ({browser, shadow}) => {
    jest.resetModules();
    const firefox = browser === 'Firefox';
    const first = new TestSheet();
    first.insertRule(':root');
    const second = new TestSheet();
    second.insertRule('.extra');

    const wrapped = [first];
    const forbidden = jest.fn(() => {
        throw new Error('A callback crossed into a wrapped sheet array');
    });
    Object.defineProperties(wrapped, {find: {value: forbidden}, filter: {value: forbidden}});
    const target = Object.assign(new EventTarget(), {
        adoptedStyleSheets: firefox ? Object.assign([], {wrappedJSObject: wrapped}) : [first],
    });
    const sheets = () => firefox ? wrapped : target.adoptedStyleSheets;
    const listen = jest.spyOn(target, 'addEventListener');
    let frame: FrameRequestCallback;
    Object.assign(globalThis, {
        __FIREFOX_MV2__: firefox,
        __CHROMIUM_MV3__: !firefox,
        window: {wrappedJSObject: {CSSStyleSheet: TestSheet}},
        document: shadow ? new EventTarget() : target,
        CSSStyleSheet: TestSheet,
        CSSStyleRule: TestStyleRule,
        requestAnimationFrame: (callback: FrameRequestCallback) => {
            frame = callback;
            return 1;
        },
        cancelAnimationFrame: jest.fn(),
    });
    const notify = () => {
        if (firefox) {
            target.dispatchEvent(new Event('__darkreader__adoptedStyleSheetsChange'));
        } else {
            frame(0);
        }
    };

    const {createAdoptedStyleSheetOverride} = await import('../../../src/inject/dynamic-theme/adopted-style-manger');
    const manager = createAdoptedStyleSheetOverride(target as unknown as Document | ShadowRoot);
    const render = () => manager.render({} as Theme, []);
    const update = jest.fn(render);
    render();
    manager.watch(update);
    expect(sheets()).toHaveLength(2);
    if (!firefox) {
        expect(listen).not.toHaveBeenCalled();
    }

    sheets().push(second);
    notify();
    await Promise.resolve();
    expect(update).toHaveBeenCalledWith([first, second]);
    expect(sheets()).toHaveLength(4);
    expect(sheets()[0]).toBe(first);
    expect(sheets()[2]).toBe(second);

    sheets().splice(0, 1);
    notify();
    await Promise.resolve();
    expect(update).toHaveBeenLastCalledWith([second]);
    expect(sheets()).toHaveLength(2);

    sheets().push(first);
    notify();
    manager.destroy();
    await Promise.resolve();
    expect(update).toHaveBeenCalledTimes(2);
    expect([...sheets()]).toEqual([second, first]);
    expect(forbidden).not.toHaveBeenCalled();
});
