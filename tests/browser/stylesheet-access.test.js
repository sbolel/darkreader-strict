import assert from 'node:assert/strict';
import test from 'node:test';
import {fileURLToPath} from 'node:url';

import {launch} from 'puppeteer-core';

import {getChromePath} from './paths.js';

test('Chrome MV3 themes readable rules without requesting a second copy of any stylesheet', async (t) => {
    const browser = await launch({
        executablePath: await getChromePath(),
        headless: true,
        pipe: true,
        enableExtensions: true,
        args: [
            '--enable-unsafe-extension-debugging', '--disable-background-networking', '--disable-sync',
            '--no-proxy-server', '--host-resolver-rules=MAP * ~NOTFOUND',
        ],
    });
    t.after(() => browser.close());
    const extensionDir = fileURLToPath(new URL('../../build/release/chrome-mv3', import.meta.url));
    const id = await browser.installExtension(extensionDir);
    const worker = await browser.waitForTarget((target) => target.type() === 'service_worker' && target.url().startsWith(`chrome-extension://${id}/`));
    const session = await worker.createCDPSession();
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
    const html = `<!doctype html>
        <style>.inline { color: red }</style>
        <link rel="stylesheet" href="/parent.css">
        <link rel="stylesheet" href="${cdn}/opaque.css">
        <link rel="stylesheet" crossorigin="anonymous" href="${cdn}/readable.css">
        <body>${['inline', 'parent', 'child', 'cors', 'opaque', 'opaque-import', 'delayed', 'sibling'].map((name) => `<p class="${name}">${name}</p>`).join('')}</body>`;
    const styles = new Map([
        [`${site}/parent.css`, `@import "/child.css"; @import "${cdn}/opaque-import.css"; .parent { color: red }`],
        [`${site}/child.css`, '.child { color: red }'],
        [`${cdn}/readable.css`, '.cors { color: red }'],
        [`${cdn}/opaque.css`, '.opaque { color: red }'],
        [`${cdn}/opaque-import.css`, '.opaque-import { color: red }'],
        [delayedURL, '.delayed { color: red }'],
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
    await waitForThemedRules('inline', 'parent', 'child', 'cors');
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

    assert.deepEqual(pageRequests.sort(), [...styles.keys()].map((url) => [url, 'stylesheet']).sort());
    assert.deepEqual(workerRequests, []);
});
