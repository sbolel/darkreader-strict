import '../support/polyfills';
import {setFetchMethod} from '../../../src/api/fetch';
import {DEFAULT_THEME} from '../../../src/defaults';
import type {DynamicThemeFix} from '../../../src/definitions';
import {getSVGFilterMatrixValue} from '../../../src/generators/svg-filter';
import {createOrUpdateDynamicTheme, removeDynamicTheme} from '../../../src/inject/dynamic-theme';
import {getImageDetails} from '../../../src/inject/dynamic-theme/image';
import {getEchoURL} from '../support/echo-client';
import {multiline, timeout, waitForEvent} from '../support/test-utils';

const theme = {
    ...DEFAULT_THEME,
    darkSchemeBackgroundColor: 'black',
    darkSchemeTextColor: 'white',
};
let container: HTMLElement;

beforeEach(() => {
    container = document.body;
    container.innerHTML = '';
});

afterEach(() => {
    removeDynamicTheme();
    container.innerHTML = '';
});

function svgToDataURL(svg: string) {
    return `data:image/svg+xml;base64,${btoa(svg)}`;
}

function getSVGImageCSS(svg: string, width: number, height: number, selector: string) {
    return multiline(
        `${selector} {`,
        `    background-image: url("${svgToDataURL(svg)}");`,
        '    background-position: center;',
        '    background-repeat: no-repeat;',
        '    background-size: cover;',
        '    display: inline-block;',
        `    height: ${height}px;`,
        `    width: ${width}px;`,
        '}',
    );
}

const images = {
    darkIcon: multiline(
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 8 8" width="8" height="8">',
        '    <rect fill="black" width="100%" height="100%" />',
        '    <rect fill="#444" width="50%" height="50%" />',
        '</svg>',
    ),
    lightIcon: multiline(
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 8 8" width="8" height="8">',
        '    <rect fill="white" width="100%" height="100%" />',
        '    <rect fill="#aaa" width="50%" height="50%" />',
        '</svg>',
    ),
    darkTransparentIcon: multiline(
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 8 8" width="8" height="8">',
        '    <circle fill="black" cx="4" cy="4" r="3" />',
        '</svg>',
    ),
    lightTransparentIcon: multiline(
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 8 8" width="8" height="8">',
        '    <circle fill="white" cx="4" cy="4" r="3" />',
        '</svg>',
    ),
    viewBoxOnlyIcon: multiline(
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 8 8">',
        '    <circle fill="black" cx="4" cy="4" r="3" />',
        '</svg>',
    ),
    viewBoxOnlyStrokeIcon: multiline(
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 8 8" stroke="black" stroke-width="1">',
        '    <circle fill="none" cx="4" cy="4" r="3" />',
        '</svg>',
    ),
    largeDarkImage: multiline(
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 8 8" width="1024" height="1024">',
        '    <rect fill="black" width="100%" height="100%" />',
        '    <rect fill="#444" width="50%" height="50%" />',
        '</svg>',
    ),
    largeLightImage: multiline(
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 8 8" width="1024" height="1024">',
        '    <rect fill="white" width="100%" height="100%" />',
        '    <rect fill="#aaa" width="50%" height="50%" />',
        '</svg>',
    ),
};

async function urlToImage(url: string) {
    return new Promise<HTMLImageElement>((resolve, reject) => {
        const image = new Image();
        image.onload = () => resolve(image);
        image.onerror = () => reject(`Unable to load image ${url}`);
        image.src = url;
    });
}

async function expectFilteredSVG(background: string, width: number, height: number, filterTheme = theme) {
    const filterURL = /url\("(blob:[^"]+|data:image\/svg\+xml;base64,[^"]+)"\)/.exec(background)?.[1];
    expect(filterURL).toBeDefined();
    if (!filterURL) {
        return;
    }
    const response = await fetch(filterURL);
    const svg = new DOMParser().parseFromString(await response.text(), 'image/svg+xml').documentElement;
    expect(svg.localName).toBe('svg');
    expect(svg.getAttribute('width')).toBe(String(width));
    expect(svg.getAttribute('height')).toBe(String(height));
    expect(svg.querySelector('feColorMatrix')?.getAttribute('values')).toBe(getSVGFilterMatrixValue(filterTheme));
    expect(svg.querySelector('image')?.getAttribute('filter')).toBe('url(#darkreader-image-filter)');
}

async function waitForBackgroundImage(selector: string, deadline: number, expected: string, matches: (value: string) => boolean) {
    const element = container.querySelector(selector)!;
    let observed = getComputedStyle(element).backgroundImage;
    while (!matches(observed) && performance.now() < deadline) {
        await timeout(20);
        observed = getComputedStyle(element).backgroundImage;
    }
    if (!matches(observed)) {
        throw new Error(`${selector} background-image: expected ${expected}, observed ${observed}`);
    }
    return observed;
}

async function getBgImageInfo(bgImageValue: string) {
    const bgImageURL = bgImageValue.match(/^url\("(.*)"\)$/)![1];
    const image = await urlToImage(bgImageURL);

    const width = 8;
    const height = 8;
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext('2d')!;
    context.drawImage(image, 0, 0, width, height);

    const d = context.getImageData(0, 0, width, height).data;
    let lightPixels = 0;
    let darkPixels = 0;
    let opaquePixels = 0;
    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
            const i = 4 * (x + width * y);
            const r = d[i + 0];
            const g = d[i + 1];
            const b = d[i + 2];
            const a = d[i + 3];
            if (a > 127) {
                opaquePixels++;
                const lightness = (r + g + b) / 3 / 255;
                if (lightness > 0.7) {
                    lightPixels++;
                } else if (lightness < 0.3) {
                    darkPixels++;
                }
            }
        }
    }
    return {
        lightness: lightPixels / opaquePixels,
        darkness: darkPixels / opaquePixels,
    };
}

describe('IMAGE ANALYSIS', () => {
    it('should analyze dark icon', async () => {
        const details = await getImageDetails(svgToDataURL(images.darkIcon));
        expect(details.width).toBe(8);
        expect(details.height).toBe(8);
        expect(details.isDark).toBe(true);
        expect(details.isLight).toBe(false);
        expect(details.isTransparent).toBe(false);
        expect(details.isLarge).toBe(false);
    });

    it('should analyze light icon', async () => {
        const details = await getImageDetails(svgToDataURL(images.lightIcon));
        expect(details.width).toBe(8);
        expect(details.height).toBe(8);
        expect(details.isDark).toBe(false);
        expect(details.isLight).toBe(true);
        expect(details.isTransparent).toBe(false);
        expect(details.isLarge).toBe(false);
    });

    it('should analyze dark transparent icon', async () => {
        const details = await getImageDetails(svgToDataURL(images.darkTransparentIcon));
        expect(details.width).toBe(8);
        expect(details.height).toBe(8);
        expect(details.isDark).toBe(true);
        expect(details.isLight).toBe(false);
        expect(details.isTransparent).toBe(true);
        expect(details.isLarge).toBe(false);
    });

    it('should use viewBox size for SVG without width and height', async () => {
        const details = await getImageDetails(svgToDataURL(images.viewBoxOnlyIcon));
        expect(details.useViewBox).toBe(true);
        expect(details.width).toBe(8);
        expect(details.height).toBe(8);
    });

    it('should use viewBox size for SVG with XML declaration', async () => {
        const details = await getImageDetails(svgToDataURL(`<?xml version="1.0" encoding="UTF-8"?>\n${images.viewBoxOnlyIcon}`));
        expect(details.useViewBox).toBe(true);
        expect(details.width).toBe(8);
        expect(details.height).toBe(8);
    });

    it('should use viewBox size for SVG with leading comment', async () => {
        const details = await getImageDetails(svgToDataURL(`<!-- icon -->\n${images.viewBoxOnlyIcon}`));
        expect(details.useViewBox).toBe(true);
        expect(details.width).toBe(8);
        expect(details.height).toBe(8);
    });

    it('should use viewBox size for SVG with leading whitespace', async () => {
        const details = await getImageDetails(svgToDataURL(`\n${images.viewBoxOnlyIcon}`));
        expect(details.useViewBox).toBe(true);
        expect(details.width).toBe(8);
        expect(details.height).toBe(8);
    });

    it('should use viewBox size for SVG with stroke-width on root element', async () => {
        const details = await getImageDetails(svgToDataURL(images.viewBoxOnlyStrokeIcon));
        expect(details.useViewBox).toBe(true);
        expect(details.width).toBe(8);
        expect(details.height).toBe(8);
    });

    it('should not use viewBox size for SVG with width and height', async () => {
        const details = await getImageDetails(svgToDataURL(images.darkTransparentIcon));
        expect(details.useViewBox).toBe(false);
    });

    it('should not analyze large image', async () => {
        const details = await getImageDetails(svgToDataURL(images.largeDarkImage));
        expect(details.width).toBe(1024);
        expect(details.height).toBe(1024);
        expect(details.isLarge).toBe(true);
    });

    it('should invert dark icons', async () => {
        container.innerHTML = multiline(
            '<style>',
            getSVGImageCSS(images.darkTransparentIcon, 16, 16, 'i'),
            '</style>',
            '<h1>Dark icon <i></i></h1>',
        );
        createOrUpdateDynamicTheme(theme, null, false);
        await waitForEvent('__darkreader__test__asyncQueueComplete');
        await timeout(500);
        const bgImageValue = getComputedStyle(container.querySelector('i')!).backgroundImage;
        const info = await getBgImageInfo(bgImageValue);
        expect(info.darkness).toBe(0);
        expect(info.lightness).toBe(1);
    });

    it('should not invert light icons', async () => {
        container.innerHTML = multiline(
            '<style>',
            getSVGImageCSS(images.lightTransparentIcon, 16, 16, 'i'),
            '</style>',
            '<h1>Light icon <i></i></h1>',
        );
        createOrUpdateDynamicTheme(theme, null, false);
        const bgImageValue = getComputedStyle(container.querySelector('i')!).backgroundImage;
        const info = await getBgImageInfo(bgImageValue);
        expect(info.darkness).toBe(0);
        expect(info.lightness).toBe(1);
    });

    it('should not invert dark backgrounds', async () => {
        container.innerHTML = multiline(
            '<style>',
            getSVGImageCSS(images.largeDarkImage, 320, 320, 'h1'),
            '</style>',
            '<h1>Dark background</h1>',
        );
        createOrUpdateDynamicTheme(theme, null, false);
        const bgImageValue = getComputedStyle(container.querySelector('h1')!).backgroundImage;
        const info = await getBgImageInfo(bgImageValue);
        expect(info.darkness).toBe(1);
        expect(info.lightness).toBe(0);
    });

    it('should hide light backgrounds', async () => {
        container.innerHTML = multiline(
            '<style>',
            getSVGImageCSS(images.largeLightImage, 320, 320, 'h1'),
            getSVGImageCSS(images.darkTransparentIcon, 16, 16, 'i'),
            '</style>',
            '<h1>Light background</h1><i></i>',
        );
        const heading = container.querySelector('h1')!;
        const originalBackground = getComputedStyle(heading).backgroundImage;
        const originalIcon = getComputedStyle(container.querySelector('i')!).backgroundImage;
        const largeImageURL = svgToDataURL(images.largeLightImage);

        // Let the icon's stylesheet update finish while the large image is still waiting to load.
        let loadLargeImage: (() => void) | undefined;
        const setImageSource = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, 'src')!.set!;
        const imageSourceSpy = spyOnProperty(HTMLImageElement.prototype, 'src', 'set').and.callFake(function (this: HTMLImageElement, url: string) {
            if (url === largeImageURL) {
                loadLargeImage = () => setImageSource.call(this, url);
            } else {
                setImageSource.call(this, url);
            }
        });

        const deadline = performance.now() + 3000;
        try {
            createOrUpdateDynamicTheme(theme, null, false);
            const filteredIcon = await waitForBackgroundImage('i', deadline, 'a filtered icon', (value) => value !== 'none' && value !== originalIcon);
            expect(loadLargeImage).toBeDefined();
            expect(getComputedStyle(heading).backgroundImage).toBe(originalBackground);
            await expectFilteredSVG(filteredIcon, 8, 8, {...theme, sepia: theme.sepia + 10});
        } finally {
            imageSourceSpy.and.callThrough();
            loadLargeImage?.();
        }

        const bgImageValue = await waitForBackgroundImage('h1', deadline, 'none', (value) => value === 'none');
        expect(bgImageValue).toBe('none');
    });

    it('should ignore image analysis', async () => {
        container.innerHTML = multiline(
            '<style>',
            getSVGImageCSS(images.darkTransparentIcon, 16, 16, 'i'),
            '</style>',
            '<h1>Dark icon <i></i></h1>',
        );
        const fixes: DynamicThemeFix[] = [{
            url: ['*'],
            invert: [''],
            css: '',
            ignoreInlineStyle: ['.'],
            ignoreImageAnalysis: ['*'],
            ignoreCSSUrl: [],
            disableStyleSheetsProxy: false,
            disableCustomElementRegistryProxy: false,
        }];
        createOrUpdateDynamicTheme(theme, fixes, false);
        const backgroundImage = getComputedStyle(container.querySelector('i')!).backgroundImage;
        expect(backgroundImage).toContain('data:');
    });

    it('should handle background-image with URL and gradient', async () => {
        container.innerHTML = multiline(
            '<style>',
            `    h1 { background-image: url("${svgToDataURL(images.lightIcon)}"), linear-gradient(red, white);`,
            '</style>',
            '<h1>Weird color <strong>Power</strong>!</h1>',
        );
        const original = getComputedStyle(container.querySelector('h1')!).backgroundImage;
        const expected = /^url\("(?:blob:[^"]+|data:image\/svg\+xml;base64,[^"]+)"\), linear-gradient\(rgb\(204, 0, 0\), rgb\(0, 0, 0\)\)$/;
        createOrUpdateDynamicTheme(theme, null, false);
        const background = await waitForBackgroundImage('h1', performance.now() + 3000, 'the filtered SVG followed by the darkened gradient',
            (value) => value !== original && expected.test(value));
        await expectFilteredSVG(background, 8, 8);
    });

    it('should handle background-image with non-base64 data URL', async () => {
        container.innerHTML = multiline(
            '<style>',
            `    h1 { background-image: url('data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg" width="6" height="3">%3Cpath%20d%3D%22m0%202.5%20l2%20-1.5%20l1%200%20l2%201.5%20l1%200%22%20stroke%3D%22%23d11%22%20fill%3D%22none%22%20stroke-width%3D%22.7%22%2F%3E</svg>');`,
            '</style>',
            '<h1>Weird color <strong>Power</strong>!</h1>',
        );
        const original = getComputedStyle(container.querySelector('h1')!).backgroundImage;
        const expected = /^url\("(?:blob:[^"]+|data:image\/svg\+xml;base64,[^"]+)"\)$/;
        createOrUpdateDynamicTheme(theme, null, false);
        const background = await waitForBackgroundImage('h1', performance.now() + 3000, 'a single filtered SVG URL',
            (value) => value !== original && expected.test(value));
        await expectFilteredSVG(background, 6, 3, {...theme, sepia: theme.sepia + 10});
    });

    it('should handle background-image with URL and gradient in reverse order', async () => {
        container.innerHTML = multiline(
            '<style>',
            `    h1 { background-image: linear-gradient(red, white), url("${svgToDataURL(images.lightIcon)}");`,
            '</style>',
            '<h1>Weird color <strong>Power</strong>!</h1>',
        );
        createOrUpdateDynamicTheme(theme, null, false);
        await waitForEvent('__darkreader__test__asyncQueueComplete');
        await timeout(500);
        const background = getComputedStyle(container.querySelector('h1')!).backgroundImage;
        expect(background).toMatch(/^linear-gradient\(rgb\(204, 0, 0\), rgb\(0, 0, 0\)\), url\("[^"]+"\)$/);
        await expectFilteredSVG(background, 8, 8);
    });

    it('should handle background-image with empty URLs', async () => {
        container.innerHTML = multiline(
            '<style>',
            `    h1 { background-image: url(''), url(''), url("${svgToDataURL(images.lightIcon)}");`,
            '</style>',
            '<h1>Weird color <strong>Power</strong>!</h1>',
        );
        createOrUpdateDynamicTheme(theme, null, false);
        await waitForEvent('__darkreader__test__asyncQueueComplete');
        const background = getComputedStyle(container.querySelector('h1')!).backgroundImage;
        expect(background).toMatch(/^url\(""\), url\(""\), url\("[^"]+"\)$/);
        await expectFilteredSVG(background, 8, 8);
    });

    it('renders a cross-origin icon through the standalone fetch callback', async () => {
        const url = getEchoURL(images.darkTransparentIcon, 'image/svg+xml');
        const fetchImage = jasmine.createSpy('fetchImage').and.callFake(async () =>
            new Response(images.darkTransparentIcon, {headers: {'Content-Type': 'image/svg+xml'}}));
        container.innerHTML = multiline(
            '<style>',
            `i { background-image: url("${url}"); }`,
            '</style>',
            '<i></i>',
        );
        const original = getComputedStyle(container.querySelector('i')!).backgroundImage;
        setFetchMethod(fetchImage);
        try {
            createOrUpdateDynamicTheme(theme, null, false);
            const image = await waitForBackgroundImage('i', performance.now() + 3000, 'a filtered icon',
                (value) => value !== 'none' && value !== original);
            expect(fetchImage).toHaveBeenCalledOnceWith(url);
            await expectFilteredSVG(image, 8, 8, {...theme, sepia: theme.sepia + 10});
        } finally {
            setFetchMethod(null!);
        }
    });

    describe('cross-origin images', () => {
        let darkURL: string;
        let lightURL: string;

        beforeEach(() => {
            darkURL = getEchoURL(images.darkTransparentIcon, 'image/svg+xml');
            lightURL = getEchoURL(images.lightTransparentIcon, 'image/svg+xml');
        });

        it('should retain a dark icon without fetching it for analysis', async () => {
            const fetch = spyOn(window, 'fetch').and.callThrough();
            container.innerHTML = multiline(
                '<style>',
                '    i {',
                `        background-image: url("${darkURL}");`,
                '        background-repeat: no-repeat;',
                '        background-size: 16px;',
                '        display: inline-block;',
                '        width: 16px;',
                '        height: 16px;',
                '    }',
                '</style>',
                '<h1>Icon <i></i></h1>',
            );
            createOrUpdateDynamicTheme(theme, null, false);
            await waitForEvent('__darkreader__test__asyncQueueComplete');
            const style = getComputedStyle(container.querySelector('i')!);
            expect(style.backgroundImage).toBe(`url("${darkURL}")`);
            expect(style.filter).toBe('none');
            expect(fetch).not.toHaveBeenCalled();
        });

        it('should not apply filters to light icons', async () => {
            container.innerHTML = multiline(
                '<style>',
                '    i {',
                `        background-image: url("${lightURL}");`,
                '        background-repeat: no-repeat;',
                '        background-size: 16px;',
                '        display: inline-block;',
                '        width: 16px;',
                '        height: 16px;',
                '    }',
                '</style>',
                '<h1>Icon <i></i></h1>',
            );
            createOrUpdateDynamicTheme(theme, null, false);
            await waitForEvent('__darkreader__test__asyncQueueComplete');
            const filter = getComputedStyle(container.querySelector('i')!).filter;
            expect(filter).toBe('none');
        });

        it('should retain the active cross-origin icon when an inactive media rule has another image', async () => {
            container.innerHTML = multiline(
                '<style>',
                '    i {',
                `        background-image: url("${darkURL}");`,
                '        background-repeat: no-repeat;',
                '        background-size: 16px;',
                '        display: inline-block;',
                '        width: 16px;',
                '        height: 16px;',
                '    }',
                '    @media (forced-colors: active) {',
                '        i {',
                `            background-image: url("${lightURL}");`,
                '        }',
                '    }',
                '</style>',
                '<h1>Icon <i></i></h1>',
            );
            createOrUpdateDynamicTheme(theme, null, false);
            await waitForEvent('__darkreader__test__asyncQueueComplete');
            const style = getComputedStyle(container.querySelector('i')!);
            expect(style.backgroundImage).toBe(`url("${darkURL}")`);
            expect(style.filter).toBe('none');
        });
    });
});
