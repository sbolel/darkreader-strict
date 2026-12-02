import assert from 'node:assert/strict';
import test from 'node:test';

import {loadChromeMV3Release} from './chrome-mv3-release.js';

test('Chrome MV3 themes readable rules without requesting a second copy of any stylesheet', async (t) => {
    const {browser, workerTarget} = await loadChromeMV3Release(t);
    const session = await workerTarget.createCDPSession();
    const workerRequests = [];
    session.on('Network.requestWillBeSent', ({request}) => {
        if (/^https?:/.test(request.url)) {
            workerRequests.push(request.url);
        }
    });
    await session.send('Network.enable');

    const site = 'https://page.example.org';
    const cdn = 'https://cdn.example.org';
    const delayedURL = `${site}/delayed.css`;
    const firstSource = `${site}/first.css`;
    const opaqueSource = `${cdn}/replacement.css`;
    const lastSource = `${site}/last.css`;
    const html = `<!doctype html>
        <style>.inline { color: red }</style>
        <link rel="stylesheet" href="/parent.css">
        <link rel="stylesheet" href="${cdn}/opaque.css">
        <link rel="stylesheet" crossorigin="anonymous" href="${cdn}/readable.css">
        <link id="changing-sheet" rel="stylesheet" href="${firstSource}">
        <body>${['inline', 'parent', 'child', 'cors', 'opaque', 'opaque-import', 'delayed', 'sibling', 'changing'].map((name) => `<p class="${name}">${name}</p>`).join('')}</body>`;
    const styles = new Map([
        [`${site}/parent.css`, `@import "/child.css"; @import "${cdn}/opaque-import.css"; .parent { color: red }`],
        [`${site}/child.css`, '.child { color: red }'],
        [`${cdn}/readable.css`, '.cors { color: red }'],
        [`${cdn}/opaque.css`, '.opaque { color: red }'],
        [`${cdn}/opaque-import.css`, '.opaque-import { color: red }'],
        [delayedURL, '.delayed { color: red }'],
        [firstSource, '.changing { color: red }'],
        [opaqueSource, '.changing { color: green }'],
        [lastSource, '.changing { color: red }'],
    ]);

    const page = await browser.newPage();
    await page.setRequestInterception(true);
    const pageRequests = [];
    page.on('request', (request) => {
        const url = request.url();
        if (url === `${site}/`) {
            return request.respond({status: 200, contentType: 'text/html', body: html});
        }
        if (!styles.has(url)) {
            return request.respond({status: 404});
        }
        pageRequests.push([url, request.resourceType()]);
        if (url === delayedURL) {
            return;
        }
        const headers = url === `${cdn}/readable.css` ? {'Access-Control-Allow-Origin': site} : {};
        return request.respond({status: 200, contentType: 'text/css', headers, body: styles.get(url)});
    });

    function waitForThemedRules(...classes) {
        return page.waitForFunction((names) => names.every((name) => getComputedStyle(document.querySelector(`.${name}`)).color === 'rgb(255, 26, 26)'), {}, classes);
    }
    await page.goto(`${site}/`);
    await waitForThemedRules('inline', 'parent', 'child', 'cors', 'changing');
    for (const name of ['opaque', 'opaque-import']) {
        assert.equal(await page.$eval(`.${name}`, (el) => getComputedStyle(el).color), 'rgb(255, 0, 0)');
    }

    // Hold the import until the parent has rendered. Its rule count stays the same when the import finishes.
    const [delayedRequest] = await Promise.all([
        page.waitForRequest(delayedURL),
        page.evaluate(() => {
            const style = document.createElement('style');
            style.textContent = '@import "/delayed.css"; .sibling { color: red }';
            document.head.append(style);
        }),
    ]);
    await waitForThemedRules('sibling');
    await delayedRequest.respond({status: 200, contentType: 'text/css', body: styles.get(delayedURL)});
    await waitForThemedRules('delayed');

    async function switchSource(url) {
        await page.evaluate((url) => new Promise((resolve, reject) => {
            const link = document.getElementById('changing-sheet');
            const timer = setTimeout(() => reject(new Error('Replacement stylesheet did not load')), 5000);
            link.addEventListener('load', () => {
                clearTimeout(timer);
                resolve();
            }, {once: true});
            link.href = url;
        }), url);
    }

    await switchSource(opaqueSource);
    const opaqueColor = await page.$eval('.changing', async (element) => {
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        return getComputedStyle(element).color;
    });
    assert.equal(opaqueColor, 'rgb(0, 128, 0)');
    await switchSource(lastSource);
    await waitForThemedRules('changing');

    assert.deepEqual(pageRequests.sort(), [...styles.keys()].map((url) => [url, 'stylesheet']).sort());
    assert.deepEqual(workerRequests, []);
});
