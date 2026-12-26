import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';

import {parse, walk} from 'css-tree';

import {getStrictSiteFixes} from '../../tasks/strict-site-fixes.js';

import {loadChromeMV3Release} from './chrome-mv3-release.js';

test('the Strict fix compiler separates dependency-bearing CSS from selectors and local colors', () => {
    const selector = '[href="https://labels.invalid/link"]';
    const config = [
        'example.org', 'CSS', '@import "other.css";', '@font-face {font-family: fixture; src: url(/fixture.woff)}',
        '@media screen {', `${selector } {`,
        'background: center / cover url(../picture.png), red;',
        'list-style: url(//assets.invalid/list.svg) outside;',
        '--icon: image-set("icon.png" 1x);',
        'mask-image: var(--mask, url(/fallback.svg));',
        'color: ${#abcdef};', '}}', 'INVERT', selector,
    ].join('\n');
    const result = getStrictSiteFixes(config);
    assert.ok(result.includes(`${selector }{color:\${#abcdef}}`));
    assert.ok(result.endsWith(`INVERT\n${ selector}`));
    assert.doesNotMatch(result, /other\.css|fixture\.woff|picture\.png|list\.svg|icon\.png|fallback\.svg/);
});

test('every shipped CSS block has local declarations and zero imports', async () => {
    for (const name of ['dynamic-theme-fixes', 'inversion-fixes']) {
        const config = await readFile(new URL(`../../build/release/chrome-mv3/config/${name}.config`, import.meta.url), 'utf8');
        assert.equal(getStrictSiteFixes(config), config);
        const sections = config.split(/^([A-Z]+(?:[ \t]+[A-Z]+){0,2}|={2,})\r?$/m);
        let count = 0;
        for (let i = 1; i < sections.length; i += 2) {
            if (sections[i] !== 'CSS') {
                continue;
            }
            const css = sections[i + 1].replace(/\$\{(.+?)\}/g, '$1');
            walk(parse(css, {parseRulePrelude: false, parseCustomProperty: true}), (node) => {
                if (node.type === 'Atrule') {
                    assert.doesNotMatch(node.name, /^(?:import|font-face|namespace)$/i);
                }
                if (node.type === 'Declaration') {
                    count++;
                    walk(node.value, (value) => {
                        assert.notEqual(value.type, 'Url');
                        if (value.type === 'Function') {
                            assert.doesNotMatch(value.name, /^(?:url|src|(?:-webkit-)?image-set|image|paint)$/i);
                        }
                    });
                }
            });
        }
        assert.ok(count > 100);
    }
});

test('a neighboring color fix from the release still applies on an offline fixture', async (t) => {
    const {browser, workerTarget} = await loadChromeMV3Release(t);
    const config = await readFile(new URL('../../build/release/chrome-mv3/config/dynamic-theme-fixes.config', import.meta.url), 'utf8');
    const blocks = config.trim().split(/^={2,}$/m);
    const reviewed = blocks.find((block) => block.trimStart().startsWith('boardgamearena.com\n'));
    assert.ok(reviewed);
    // Bind the real packaged rules to a reserved fixture hostname in this disposable profile.
    const fixture = `${blocks[0] }================================${ reviewed.replace('boardgamearena.com', 'fixes.example.org')}`;
    const worker = await workerTarget.worker();
    const options = await browser.newPage();
    await options.goto(await worker.evaluate(() => chrome.runtime.getURL('/ui/options/index.html')));
    await options.waitForSelector('.settings-tab-panel');
    await options.evaluate((text) => chrome.runtime.sendMessage({type: 'ui-bg-apply-dev-fixes', data: {type: 'dynamic', text}}), fixture);
    const page = await browser.newPage();
    const assets = [];
    await page.setRequestInterception(true);
    page.on('request', (request) => {
        if (request.resourceType() === 'document') {
            return request.respond({contentType: 'text/html', body: '<body class="bgagame-legendraiders bgagame-kingoftokyo"><div id="bag"></div><div class="kot-evolution"><p class="description-wrapper">Fixture</p></div>'});
        }
        if (request.url() !== 'https://fixes.example.org/favicon.ico') {
            assets.push(request.url());
        }
        return request.respond({status: 404});
    });
    await page.goto('https://fixes.example.org/');
    await page.waitForFunction(() => document.querySelector('.darkreader--override')?.textContent.includes('.kot-evolution .description-wrapper'));
    assert.equal(await page.$eval('.description-wrapper', (el) => getComputedStyle(el).color), 'rgb(0, 0, 0)');
    assert.equal(await page.$eval('#bag', (el) => getComputedStyle(el).backgroundImage), 'none');
    assert.deepEqual(assets, []);
});

async function packagedFix(host) {
    const config = await readFile(new URL('../../build/release/chrome-mv3/config/dynamic-theme-fixes.config', import.meta.url), 'utf8');
    const block = config.split(/^={2,}$/m).find((part) => part.trim().split('\n\n')[0].split('\n').includes(host));
    assert.ok(block, host);
    return block;
}

test('packaged Strict corrections for dim.*', async () => {
    const block = await packagedFix('dim.*');
    assert.doesNotMatch(block, /(?:^|[;{])background:(?:var\(|\$\{)/);
    assert.ok(block.includes('background-color:var(--darkreader-background-6e2029,var(--darkreader-neutral-background))'));
    assert.ok(block.includes('background-image:none'));
});

test('packaged Strict corrections for edu.tbank-online.com', async () => {
    const block = await packagedFix('edu.tbank-online.com');
    assert.doesNotMatch(block, /(?:^|[;{])background:(?:var\(|\$\{)/);
    assert.ok(block.includes('edu.tbank.ru'));
    assert.ok(block.includes('.t-root-content{background-color:${white};background-image:none}'));
});

test('packaged Strict corrections for ipko.pl', async () => {
    const block = await packagedFix('ipko.pl');
    assert.ok(block.includes('linear-gradient(${#e6e6e6},${#f5f5f5},${#ffffff})'));
});

test('packaged Strict corrections for kiwi.com', async () => {
    const block = await packagedFix('kiwi.com');
    assert.doesNotMatch(block, /(?:^|[;{])background:(?:var\(|\$\{)/);
    assert.ok(block.includes('background-color:${#efefef}!important;background-image:none'));
    assert.ok(block.includes('background-color:${#afafaf}!important;background-image:none'));
});

test('packaged Strict corrections for ebay.*', async () => {
    const block = await packagedFix('ebay.*');
    assert.doesNotMatch(block, /(?:^|[;{])background:(?:var\(|\$\{)/);
    assert.ok(block.includes('color-mix(in srgb,'));
    assert.ok(block.includes('background-color:var(--darkreader-bg--color-background-secondary,var(--darkreader-neutral-background))!important;background-image:none'));
});

test('packaged Strict corrections for homedepot.com', async () => {
    const block = await packagedFix('homedepot.com');
    assert.ok(block.includes('.sui-bg-inverse{background-color:var(--darkreader-neutral-background)'));
    assert.ok(block.includes('background-color:yellow!important;color:black!important'));
    assert.ok(block.includes('static-image-grid-tint'));
});

test('packaged Strict corrections for onet.pl', async () => {
    const block = await packagedFix('onet.pl');
    assert.ok(block.includes('IGNORE INLINE STYLE\nsvg[class*="Logotype_logotype"]\n'));
});
