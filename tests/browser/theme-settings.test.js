import assert from 'node:assert/strict';
import {mkdtemp, readFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';

import {loadChromeMV3Release} from './chrome-mv3-release.js';

async function themeFixture(t) {
    const {browser, workerTarget} = await loadChromeMV3Release(t);
    const worker = await workerTarget.worker();
    const options = await browser.newPage();
    await options.goto(await worker.evaluate(() => chrome.runtime.getURL('/ui/options/index.html')));
    await options.waitForSelector('.settings-icon-advanced');
    await options.evaluate(() => chrome.runtime.sendMessage({
        type: 'ui-bg-change-settings',
        data: {previewNewDesign: true, theme: {contrast: 137}},
    }));
    await options.waitForFunction(async () => {
        const {theme} = await chrome.storage.local.get('theme');
        return theme?.contrast === 137;
    }, {timeout: 5000});

    const page = await browser.newPage();
    await page.setRequestInterception(true);
    page.on('request', (request) => request.respond({status: 200, contentType: 'text/html', body: '<p>Theme fixture</p>'}));
    async function openPopup(site) {
        await page.goto(`https://${ site }/`);
        await page.bringToFront();
        const url = await worker.evaluate(async () => {
            await chrome.action.openPopup();
            return chrome.runtime.getURL(chrome.runtime.getManifest().action.default_popup);
        });
        const target = await browser.waitForTarget((candidate) => candidate.type() === 'page' && candidate.url() === url);
        const popup = await target.asPage();
        await popup.waitForSelector('.theme-group__more-button', {timeout: 5000});
        return popup;
    }
    return {browser, options, openPopup};
}

const picker = '.theme-group__presets-wrapper';
const optionSelector = `${picker } .dropdown__list__item`;

async function pickTheme(popup, label) {
    await popup.click(`${picker } .dropdown__selected`);
    await popup.evaluate((selector, label) => {
        const match = [...document.querySelectorAll(selector)].find((option) => option.textContent.trim().includes(label));
        if (!match) {
            throw new Error(`Missing preset picker choice ${ label}`);
        }
        match.click();
    }, optionSelector, label);
}

test('the preset picker keeps a named theme after its last site is unassigned', {timeout: 25000}, async (t) => {
    const {browser, options, openPopup} = await themeFixture(t);
    const first = 'first.example.org';
    const second = 'second.example.org';
    let popup = await openPopup(first);
    await pickTheme(popup, 'Create new theme');
    await popup.waitForFunction(async (site) => {
        const {presets} = await chrome.storage.local.get('presets');
        return presets?.[0]?.urls.includes(site);
    }, {timeout: 5000}, first);
    const [created] = await popup.evaluate(async () => (await chrome.storage.local.get('presets')).presets);
    assert.equal(created.theme.contrast, 137);
    await pickTheme(popup, 'Theme for all websites');
    await popup.waitForFunction(async (site) => {
        const {presets} = await chrome.storage.local.get('presets');
        return !presets?.[0]?.urls.includes(site);
    }, {timeout: 5000}, first);
    const unassigned = {...created, urls: []};
    assert.deepEqual(await popup.evaluate(async () => (await chrome.storage.local.get('presets')).presets), [unassigned]);
    await popup.close();

    const reopenedOptions = await browser.newPage();
    await reopenedOptions.goto(options.url(), {waitUntil: 'domcontentloaded', timeout: 5000});
    await reopenedOptions.waitForSelector('.settings-icon-advanced', {timeout: 5000});
    await reopenedOptions.click('.settings-icon-advanced');
    const dir = await mkdtemp(join(tmpdir(), 'darkreader-preset-export-'));
    t.after(() => rm(dir, {recursive: true, force: true}));
    const session = await browser.target().createCDPSession();
    await session.send('Browser.setDownloadBehavior', {behavior: 'allow', downloadPath: dir, eventsEnabled: true});
    const completed = new Promise((resolve, reject) => {
        session.on('Browser.downloadProgress', ({state}) => {
            if (state === 'completed') {
                resolve();
            } else if (state === 'canceled') {
                reject(new Error('Preset backup download canceled'));
            }
        });
    });
    await reopenedOptions.click('.advanced__export-settings-button');
    await completed;
    const backup = JSON.parse(await readFile(join(dir, 'Dark-Reader-Settings.json'), 'utf8'));
    assert.deepEqual(backup.presets, [unassigned]);

    popup = await openPopup(second);
    await pickTheme(popup, created.name);
    await popup.waitForFunction(async (site) => {
        const {presets} = await chrome.storage.local.get('presets');
        return presets?.[0]?.urls.includes(site);
    }, {timeout: 5000}, second);
    assert.deepEqual(await popup.evaluate(async () => (await chrome.storage.local.get('presets')).presets), [{...created, urls: [second]}]);
    await pickTheme(popup, 'Theme for all websites');
    await popup.click(`${picker } .dropdown__selected`);
    await popup.click(`${picker } .theme-preset-picker__preset__remove-button`);
    await popup.click('.message-box__button-ok');
    await popup.waitForFunction(async () => {
        const {presets} = await chrome.storage.local.get('presets');
        return presets?.length === 0;
    }, {timeout: 5000});
});

test('the popup sends the canonical color before the worker persists it', {timeout: 15000}, async (t) => {
    const {openPopup} = await themeFixture(t);
    const popup = await openPopup('colors.example.org');
    await popup.click('.theme-group__more-button');
    const sent = await popup.evaluate(() => {
        const send = chrome.runtime.sendMessage.bind(chrome.runtime);
        const sent = [];
        chrome.runtime.sendMessage = (message, ...args) => {
            if (message.type === 'ui-bg-set-theme') {
                sent.push(message.data.darkSchemeBackgroundColor);
            }
            return send(message, ...args);
        };
        try {
            [...document.querySelectorAll('.theme-page .collapsible-panel__group__expand-button')]
                .find((node) => node.textContent === 'Colors').click();
            for (const color of ['#abc', 'color(srgb 0 0 1)', 'color(srgb 1 0 0 / 0.25)']) {
                const input = document.querySelector('.theme-page .color-picker__input');
                input.value = color;
                input.dispatchEvent(new KeyboardEvent('keypress', {key: 'Enter', bubbles: true}));
            }
            return sent;
        } finally {
            chrome.runtime.sendMessage = send;
        }
    });
    assert.deepEqual(sent, ['#aabbcc', '#0000ff', '#ff000040']);
    await popup.waitForFunction(async () => {
        const {theme} = await chrome.storage.local.get('theme');
        return theme?.darkSchemeBackgroundColor === '#ff000040';
    }, {timeout: 5000});
});
