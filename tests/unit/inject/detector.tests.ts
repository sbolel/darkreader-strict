import type {DetectorHint} from '../../../src/definitions';
import {runDarkThemeDetector, stopDarkThemeDetector} from '../../../src/inject/detector';
import * as colors from '../../../src/utils/color';

const transparent = 'rgba(0, 0, 0, 0)';

function surface(backgroundColor: string, parentElement: object | null = null, tagName = 'DIV') {
    return {
        tagName,
        parentElement,
        style: {backgroundColor, color: 'black', filter: 'none', colorScheme: 'normal'},
        classList: {contains: () => false},
        dataset: {},
    };
}

function page(sampleColor: string, rootColor = 'black', bodyColor = transparent) {
    const root = surface(rootColor, null, 'HTML');
    const body = Object.assign(surface(bodyColor, root, 'BODY'), {
        clientHeight: 600,
        scrollHeight: 600,
        children: [{tagName: 'DIV'}],
        childElementCount: 1,
    });
    const sample = surface(sampleColor, body);
    const doc = Object.assign(new EventTarget(), {
        documentElement: root,
        body: body as typeof body | null,
        styleSheets: [],
        readyState: 'complete',
        elementFromPoint: jest.fn(() => sample),
        querySelector: jest.fn((): {content: string} | null => null),
    });
    Object.assign(globalThis, {
        document: doc,
        innerWidth: 1280,
        innerHeight: 1024,
        getComputedStyle: jest.fn((element: typeof sample) => element.style),
        MutationObserver: class {
            observe() {}
            disconnect() {}
        },
    });
    return {root, body, sample, doc};
}

function detect(hints: DetectorHint[] = []) {
    const callback = jest.fn();
    runDarkThemeDetector(callback, hints);
    expect(callback).toHaveBeenCalledTimes(1);
    return callback.mock.calls[0][0];
}

afterEach(() => {
    stopDarkThemeDetector();
    jest.restoreAllMocks();
    for (const key of ['document', 'innerWidth', 'innerHeight', 'getComputedStyle', 'MutationObserver']) {
        Reflect.deleteProperty(globalThis, key);
    }
});

test.each([
    {alpha: 0, dark: true},
    {alpha: 0.1, dark: true},
    {alpha: 0.9, dark: false},
    {alpha: 1, dark: false},
])('a white panel at alpha $alpha over a black page yields dark=$dark', ({alpha, dark}) => {
    page(`rgba(255, 255, 255, ${alpha})`);
    expect(detect()).toBe(dark);
});

test('a dark panel cannot make a white page count as a dark theme', () => {
    page('rgba(0, 0, 0, 0.9)', 'white');
    expect(detect()).toBe(false);
});

test.each([0, 0.01, 0.1])('a sample at alpha %s uses its closest painted ancestor', (alpha) => {
    const {body, sample} = page(`rgba(0, 0, 0, ${alpha})`);
    sample.parentElement = surface('white', body);
    expect(detect()).toBe(false);
    sample.parentElement = surface('black', body);
    expect(detect()).toBe(true);
});

test('the root and body contribute only once to a translucent surface', () => {
    const {doc, body} = page('rgba(255, 255, 255, 0.1)', 'black', 'rgba(255, 255, 255, 0.45)');
    expect(detect()).toBe(true);
    doc.elementFromPoint.mockReturnValue(body);
    expect(detect()).toBe(true);
});

test('fully transparent documents use root text and ignore image samples', () => {
    const {root, sample, doc} = page('white', transparent);
    sample.tagName = 'IMG';
    root.style.color = 'white';
    expect(detect()).toBe(true);
    expect(doc.elementFromPoint).toHaveBeenCalledTimes(16);
    root.style.color = 'black';
    expect(detect()).toBe(false);
});

test('a ready-state change can finish detection without a body', () => {
    const {doc, root, sample} = page('rgba(255, 255, 255, 0.9)');
    doc.readyState = 'loading';
    doc.body = null;
    sample.parentElement = root;
    const callback = jest.fn();
    runDarkThemeDetector(callback, []);
    expect(callback).not.toHaveBeenCalled();
    doc.readyState = 'complete';
    doc.dispatchEvent(new Event('readystatechange'));
    expect(callback).toHaveBeenCalledWith(false);
});

test('unknown backing colors do not imply a dark theme', () => {
    const {body, sample} = page('rgba(0, 0, 0, 0.1)');
    sample.parentElement = surface('unknown', body);
    const parse = colors.parseColorWithCache;
    jest.spyOn(colors, 'parseColorWithCache').mockImplementation((value) => value === 'unknown' ? null : parse(value));
    expect(detect()).toBe(false);
});

test('unresolved deep layers stop at the style read budget', () => {
    const {body, sample} = page('rgba(0, 0, 0, 0.1)');
    let layer = sample;
    for (let i = 0; i < 100; i++) {
        const parent = surface(transparent, body);
        layer.parentElement = parent;
        layer = parent;
    }
    expect(detect()).toBe(false);
    // Root and body are read once, followed by at most 16 sample layers.
    expect(getComputedStyle).toHaveBeenCalledTimes(18);
});

test('hints and explicit metadata take precedence over sampling', () => {
    const {doc} = page('white');
    doc.querySelector.mockReturnValue({content: 'only dark'});
    expect(detect()).toBe(true);
    expect(detect([{noDarkTheme: true} as DetectorHint])).toBe(false);
    expect(doc.elementFromPoint).not.toHaveBeenCalled();
});
