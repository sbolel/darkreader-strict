import assert from 'node:assert/strict';
import test from 'node:test';

import {loadChromeMV3Release} from './chrome-mv3-release.js';

test('Chrome MV3 styles inline SVG logo colors without serializing the logo', async (t) => {
    const {browser, workerTarget} = await loadChromeMV3Release(t);
    const page = await browser.newPage();
    await page.setRequestInterception(true);
    page.on('request', (request) => request.respond({status: 200, contentType: 'text/html', body: '<!doctype html><body></body>'}));
    await page.goto('https://logo.example.org/');
    await page.waitForFunction(() => document.documentElement.dataset.darkreaderMode === 'dynamic');

    const worker = await workerTarget.worker();
    await worker.evaluate(async (url) => {
        const [tab] = await chrome.tabs.query({url});
        await chrome.scripting.executeScript({
            target: {tabId: tab.id}, world: 'ISOLATED',
            func: () => {
                const ns = 'http://www.w3.org/2000/svg';
                const logo = document.createElementNS(ns, 'svg');
                logo.id = 'fixture-logo';
                logo.setAttribute('class', 'brand-logo');
                logo.setAttribute('width', '16');
                logo.setAttribute('height', '16');
                const shape = document.createElementNS(ns, 'rect');
                for (const [name, value] of Object.entries({width: '16', height: '16', fill: '#000', stroke: '#000'})) {
                    shape.setAttribute(name, value);
                }
                logo.append(shape);
                // Count requests for the full markup in the renderer's own world.
                // A small fixture stands in for a subtree of any serialized size.
                let reads = 0;
                logo.dataset.markupReads = '0';
                Object.defineProperty(logo, 'outerHTML', {get() {
                    logo.dataset.markupReads = String(++reads);
                    return '';
                }});
                document.body.append(logo);
            },
        });
    }, page.url());

    await page.waitForSelector('#fixture-logo rect[data-darkreader-inline-fill][data-darkreader-inline-stroke]');
    const result = await page.$eval('#fixture-logo', (logo) => {
        const style = getComputedStyle(logo.firstElementChild);
        return {reads: logo.dataset.markupReads, filter: getComputedStyle(logo).filter, fill: style.fill, stroke: style.stroke};
    });
    assert.equal(result.reads, '0');
    assert.equal(result.filter, 'none');
    assert.notEqual(result.fill, 'rgb(0, 0, 0)');
    assert.notEqual(result.stroke, 'rgb(0, 0, 0)');
});

test('Chrome MV3 themes and reuses a small image independently of the page session cache', async (t) => {
    const {browser} = await loadChromeMV3Release(t);
    const page = await browser.newPage();
    const site = 'https://images.example.org';
    const url = `${site}/swatch.png`;
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAIAAAAmkwkpAAAAD0lEQVR4nGP4jwQYiOMAANuQL9FuRbCyAAAAAElFTkSuQmCC', 'base64');
    let analyses = 0;
    await page.setRequestInterception(true);
    page.on('request', (request) => {
        if (request.url() === `${site}/`) {
            return request.respond({status: 200, contentType: 'text/html', body: '<!doctype html><body><div id="first"></div><div id="second"></div></body>'});
        }
        if (request.url() === url) {
            if (request.resourceType() === 'fetch') {
                analyses++;
            }
            return request.respond({status: 200, contentType: 'image/png', body: png});
        }
        return request.respond({status: 404});
    });
    await page.goto(site);
    await page.evaluate((imageURL) => {
        sessionStorage.setItem('__darkreader__imageDetails_v2_list', JSON.stringify([imageURL]));
        sessionStorage.setItem(`__darkreader__imageDetails_v2_${imageURL}`, JSON.stringify({width: 'unknown'}));
    }, url);

    for (const id of ['first', 'second']) {
        await page.evaluate((id, imageURL) => {
            const sheet = document.createElement('style');
            sheet.textContent = `#${id} { width: 4px; height: 4px; background-image: url("${imageURL}"); }`;
            document.head.append(sheet);
        }, id, url);
        await page.waitForFunction((id) => getComputedStyle(document.getElementById(id)).backgroundImage.startsWith('url("data:image/svg+xml;base64,'), {}, id);
    }

    const [first, second] = await page.evaluate(() => ['first', 'second'].map((id) => getComputedStyle(document.getElementById(id)).backgroundImage));
    assert.equal(second, first);
    const pixel = await page.evaluate(async (background) => {
        const image = new Image();
        image.src = background.slice(5, -2);
        await image.decode();
        const canvas = document.createElement('canvas');
        const context = canvas.getContext('2d');
        context.drawImage(image, 0, 0);
        return [...context.getImageData(0, 0, 1, 1).data];
    }, first);
    assert.ok(pixel.slice(0, 3).every((channel) => channel < 128), JSON.stringify(pixel));
    assert.equal(pixel[3], 255);
    assert.equal(analyses, 1);
    assert.equal(await page.evaluate((url) => sessionStorage.getItem(`__darkreader__imageDetails_v2_${url}`), url), '{"width":"unknown"}');

    const originals = await page.evaluate(() => {
        const shapes = [
            ['relative-size', 'width="100%" height="4"'],
            ['styled-size', 'width="4" height="4" style="width: 8em"'],
            ['viewbox-size', 'viewBox="0 0 4 4"'],
        ];
        const sheet = document.createElement('style');
        const originals = shapes.map(([id, viewport]) => {
            const el = document.createElement('div');
            el.id = id;
            document.body.append(el);
            const svg = `<svg xmlns="http://www.w3.org/2000/svg" ${viewport}><rect width="100%" height="100%" fill="white"/></svg>`;
            const original = `url("data:image/svg+xml;base64,${btoa(svg)}")`;
            sheet.textContent += `#${id} { width:4px; height:4px; background-image:${original}; }\n`;
            return original;
        });
        document.head.append(sheet);
        document.body.style.backgroundImage = originals[0];
        return originals;
    });
    await page.waitForFunction((source) => {
        const rendered = getComputedStyle(document.getElementById('viewbox-size')).backgroundImage;
        return rendered.startsWith('url("data:image/svg+xml;base64,') && rendered !== source;
    }, {}, originals[2]);
    const untouched = await page.evaluate(() => ['relative-size', 'styled-size'].map((id) => getComputedStyle(document.getElementById(id)).backgroundImage));
    assert.deepEqual(untouched, originals.slice(0, 2));
    await page.waitForFunction(() => document.body.hasAttribute('data-darkreader-inline-bgimage'));
    assert.equal(await page.evaluate(() => getComputedStyle(document.body).backgroundImage), originals[0]);
});
