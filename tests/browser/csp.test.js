import assert from 'node:assert/strict';
import {mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';

import {loadChromeMV3Release} from './chrome-mv3-release.js';

// Puppeteer runs this function inside the extension context being tested.
async function observeConnection(url) {
    const target = new URL(url);
    const controller = new AbortController();
    let socket;
    let timer;
    try {
        const violation = new Promise((resolve) => {
            self.addEventListener('securitypolicyviolation', (event) => {
                if (event.blockedURI === target.href || event.blockedURI === target.origin) {
                    resolve({
                        effectiveDirective: event.effectiveDirective,
                        disposition: event.disposition,
                        originalPolicy: event.originalPolicy,
                        isTrusted: event.isTrusted,
                    });
                }
            }, {signal: controller.signal});
        });
        let connection;
        if (target.protocol === 'https:') {
            connection = fetch(url, {credentials: 'omit', signal: controller.signal});
        } else {
            connection = new Promise((resolve, reject) => {
                socket = new WebSocket(url);
                socket.onopen = resolve;
                socket.onerror = reject;
            });
        }
        const blocked = connection.then(() => false, () => true);
        const deadline = new Promise((_, reject) => {
            timer = setTimeout(() => reject(new Error(`Timed out waiting for a blocked connection and CSP violation for ${url}`)), 5000);
        });
        return await Promise.race([Promise.all([violation, blocked]), deadline]);
    } finally {
        clearTimeout(timer);
        controller.abort();
        socket?.close();
    }
}

test('Chrome MV3 enforces the extension connection policy', async (t) => {
    const {browser, workerTarget} = await loadChromeMV3Release(t);
    const worker = await workerTarget.worker();
    assert.ok(worker);
    const popupURL = await worker.evaluate(async () => {
        await chrome.action.openPopup();
        return chrome.runtime.getURL(chrome.runtime.getManifest().action.default_popup);
    });
    const popupTarget = await browser.waitForTarget((target) => target.type() === 'page' && target.url() === popupURL);
    const popup = await popupTarget.asPage();
    assert.ok(await popup.evaluate(() => chrome.extension.getViews({type: 'popup'}).includes(window)));

    const attempts = [
        ['HTTPS fetch', 'https://csp-probe.invalid/'],
        ['WebSocket', 'wss://csp-probe.invalid/'],
        ['debug-watch WebSocket', 'ws://localhost:8890/'],
        ['debug-log WebSocket', 'ws://localhost:9000/'],
    ];
    for (const [name, context] of [['popup', popup], ['service worker', worker]]) {
        for (const [transport, url] of attempts) {
            await t.test(`${name} blocks ${transport} with connect-src`, async () => {
                const [violation, blocked] = await context.evaluate(observeConnection, url);
                assert.equal(blocked, true);
                assert.equal(violation.effectiveDirective, 'connect-src');
                assert.equal(violation.disposition, 'enforce');
                assert.equal(violation.isTrusted, true);
                assert.match(violation.originalPolicy, /(?:^|;)\s*connect-src\s+'none'\s*(?:;|$)/);
            });
        }
    }

    await t.test('popup renders with packaged styles and fonts and denies remote subresources', async () => {
        assert.ok(await popup.evaluate(async () => {
            const fonts = await document.fonts.load('12px "Open Sans"');
            return fonts.length > 0 && fonts.every((font) => font.status === 'loaded') &&
                [...document.styleSheets].some((sheet) => sheet.href?.startsWith(location.origin) && sheet.cssRules.length > 0);
        }));
        const violations = await popup.evaluate(() => new Promise((resolve, reject) => {
            const reports = {};
            const timer = setTimeout(() => reject(new Error(`Missing subresource violations: ${ JSON.stringify(reports)}`)), 5000);
            const root = document.createElement('div');
            function onViolation(event) {
                if (event.isTrusted && event.disposition === 'enforce' && event.blockedURI.startsWith('https:') &&
                    new URL(event.blockedURI).hostname.endsWith('.resources.invalid')) {
                    reports[new URL(event.blockedURI).hostname.split('.')[0]] = event.effectiveDirective;
                    if (Object.keys(reports).length === 4) {
                        clearTimeout(timer);
                        document.removeEventListener('securitypolicyviolation', onViolation);
                        root.remove();
                        resolve(reports);
                    }
                }
            }
            document.addEventListener('securitypolicyviolation', onViolation);
            const style = document.createElement('link');
            style.rel = 'stylesheet';
            style.href = 'https://style.resources.invalid/';
            const image = new Image();
            image.src = 'https://image.resources.invalid/';
            const frame = document.createElement('iframe');
            frame.src = 'https://frame.resources.invalid/';
            root.append(style, image, frame);
            document.body.append(root);
            new FontFace('OfflineFixture', 'url(https://font.resources.invalid/)').load().catch(() => {});
        }));
        assert.deepEqual(violations, {style: 'style-src-elem', image: 'img-src', frame: 'frame-src', font: 'font-src'});
    });

    await t.test('the packaged settings control exports a local JSON download', {timeout: 20000}, async () => {
        const dir = await mkdtemp(join(tmpdir(), 'darkreader-download-'));
        try {
            const session = await browser.target().createCDPSession();
            await session.send('Browser.setDownloadBehavior', {behavior: 'allow', downloadPath: dir, eventsEnabled: true});
            const completed = new Promise((resolve, reject) => {
                session.on('Browser.downloadProgress', ({state}) => {
                    if (state === 'completed') {
                        resolve();
                    } else if (state === 'canceled') {
                        reject(new Error('Settings download canceled'));
                    }
                });
            });
            const options = await browser.newPage();
            await options.goto(await worker.evaluate(() => chrome.runtime.getURL('/ui/options/index.html')));
            await options.waitForSelector('.settings-icon-advanced');
            await options.click('.settings-icon-advanced');
            await options.click('.advanced__export-settings-button');
            await completed;
            const backup = JSON.parse(await readFile(join(dir, 'Dark-Reader-Settings.json'), 'utf8'));
            assert.equal(backup.syncSitesFixes, false);
            assert.ok(Array.isArray(backup.disabledFor));
        } finally {
            await rm(dir, {recursive: true, force: true});
        }
    });

    await t.test('importing an old backup keeps account sync off', {timeout: 20000}, async () => {
        const dir = await mkdtemp(join(tmpdir(), 'darkreader-import-'));
        try {
            const path = join(dir, 'backup.json');
            const site = 'restored.example.org';
            await writeFile(path, JSON.stringify({syncSettings: true, enabledFor: [site]}));
            const options = await browser.newPage();
            await options.goto(await worker.evaluate(() => chrome.runtime.getURL('/ui/options/index.html')));
            await options.waitForSelector('.settings-icon-advanced');
            await options.click('.settings-icon-advanced');
            await options.click('.advanced__import-settings-button');
            const [chooser] = await Promise.all([
                options.waitForFileChooser(),
                options.click('.message-box__button-ok'),
            ]);
            await chooser.accept([path]);
            await options.waitForFunction(async (site) => {
                const stored = await chrome.storage.local.get('enabledFor');
                return stored.enabledFor?.includes(site);
            }, {timeout: 5000}, site);
            assert.equal(await options.evaluate(async () => (await chrome.storage.local.get('syncSettings')).syncSettings), false);
            assert.deepEqual(await options.evaluate(() => chrome.storage.sync.get(null)), {});
        } finally {
            await rm(dir, {recursive: true, force: true});
        }
    });
});


test('settings and popup explain fixed site exclusions', async (t) => {
    const {browser, workerTarget} = await loadChromeMV3Release(t);
    const worker = await workerTarget.worker();
    const options = await browser.newPage();
    await options.goto(await worker.evaluate(() => chrome.runtime.getURL('/ui/options/index.html')));
    await options.waitForSelector('.settings-icon-advanced');
    await options.click('.settings-icon-advanced');
    await options.waitForFunction(() => document.body.innerText.includes('private-network sites excluded by Dark Reader stay excluded.'));

    const page = await browser.newPage();
    await page.setRequestInterception(true);
    page.on('request', (request) => request.respond({status: 200, contentType: 'text/html', body: '<p>Excluded fixture</p>'}));
    await page.goto('https://copy-fixture.local/');
    await page.bringToFront();
    const popupURL = await worker.evaluate(async () => {
        await chrome.action.openPopup();
        return chrome.runtime.getURL(chrome.runtime.getManifest().action.default_popup);
    });
    const target = await browser.waitForTarget((entry) => entry.type() === 'page' && entry.url() === popupURL);
    const popup = await target.asPage();
    await popup.waitForFunction(() => document.body.innerText.includes('Excluded by Dark Reader’s safety rules'), {timeout: 5000});
    assert.ok(await popup.$('.site-toggle--disabled'));
});
