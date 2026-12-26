import {execFileSync, spawnSync} from 'node:child_process';
import {existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import ts from 'typescript';

import {prepareCSPMV3} from '../../../src/utils/csp';
import {rootDir, rootPath} from '../../support/test-utils';

const releaseDir = 'build/release/chrome-mv3';
const readArtifact = (path: string) => readFileSync(rootPath(releaseDir, path), 'utf8');
let manifest: chrome.runtime.ManifestV3;

beforeAll(() => {
    // Always inspect a fresh release, including on a clean checkout.
    execFileSync(process.execPath, ['tasks/cli.js', 'build', '--release', '--chrome-mv3'], {cwd: rootDir, timeout: 180000});
    manifest = JSON.parse(readArtifact('manifest.json'));
}, 190000);

test('the release build command propagates a failure to write the artifact', () => {
    const cwd = mkdtempSync(join(tmpdir(), 'darkreader-build-'));
    try {
        // A file in place of the output directory makes the child build fail on any platform.
        writeFileSync(join(cwd, 'build'), '');
        const build = spawnSync(process.execPath, [rootPath('tasks/cli.js'), 'build', '--release', '--chrome-mv3'], {cwd, timeout: 30000});
        expect(build.status).toBe(13);
    } finally {
        rmSync(cwd, {recursive: true, force: true});
    }
});

test('manifest confines scripts to the isolated world on permitted sites', () => {
    expect(manifest.name).toBe('Dark Reader Strict');
    expect(manifest.manifest_version).toBe(3);
    expect(manifest.permissions?.sort()).toEqual(['alarms', 'scripting', 'storage']);
    expect(manifest.content_scripts?.length).toBeGreaterThan(0);
    for (const script of manifest.content_scripts!) {
        expect(script.world).toBe('ISOLATED');
        expect(script.match_about_blank).toBe(false);
        expect(script.exclude_matches).toEqual(expect.arrayContaining([
            '*://*.localhost/*', '*://*.local/*', '*://*.internal/*', '*://*.lan/*', '*://*.home.arpa/*',
            '*://*.1password.com/*', '*://*.bitwarden.com/*', '*://*.bitwarden.eu/*', '*://*.proton.me/pass/*',
            '*://*.dashlane.com/*', '*://accounts.google.com/*', '*://login.microsoftonline.com/*', '*://*.okta.com/*', '*://*.duosecurity.com/*',
        ]));
        expect(script.exclude_globs).toEqual(['*://[*']);
        expect(script.js).toEqual(['inject/entry.js']);
    }
    expect(existsSync(rootPath(releaseDir, 'inject/proxy.js'))).toBe(false);
});

test('the release CSP permits only the UI resources the extension needs', () => {
    expect(manifest.content_security_policy).toEqual(prepareCSPMV3());
});

test('only debug watch, logging, and test modes allow their respective loopback WebSockets', () => {
    const result = execFileSync(process.execPath, ['--input-type=module', '-e', `
        import {patchManifest} from './tasks/bundle-manifest.js';
        const builds = [
            [false, true, true, 'info'], [true, false, false, 'info'],
            [true, true, false], [true, false, true], [true, true, true],
            ...['info', 'warn', 'assert'].map((level) => [true, true, false, level]),
            [true, true, true, 'info'],
        ];
        const directives = await Promise.all(builds.map(async (args) => {
            const {content_security_policy} = await patchManifest('chrome-mv3', ...args);
            return content_security_policy.extension_pages.split('; ').find((directive) => directive.startsWith('connect-src '));
        }));
        console.log(JSON.stringify(directives));
    `], {cwd: rootDir, encoding: 'utf8'});
    expect(JSON.parse(result)).toEqual([
        "connect-src 'none'",
        "connect-src 'none'",
        'connect-src ws://localhost:8890',
        'connect-src ws://127.0.0.1:8894',
        'connect-src ws://localhost:8890 ws://127.0.0.1:8894',
        'connect-src ws://localhost:8890 ws://localhost:9000',
        'connect-src ws://localhost:8890 ws://localhost:9000',
        'connect-src ws://localhost:8890 ws://localhost:9000',
        'connect-src ws://localhost:8890 ws://127.0.0.1:8894 ws://localhost:9000',
    ]);
});

test('the release worker contains no network transport or DNS lookup', () => {
    const worker = readArtifact(manifest.background!.service_worker!);
    // Check references as well as calls, so binding fetch to a local alias is covered.
    // URLs in bundled site-fix data are ordinary strings.
    const file = ts.createSourceFile('worker.js', worker, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
    const networkAPIs = new Set(['fetch', 'XMLHttpRequest', 'WebSocket', 'WebTransport', 'EventSource', 'sendBeacon', 'dns']);
    const references: string[] = [];
    function visit(node: ts.Node) {
        if ((ts.isIdentifier(node) || ts.isStringLiteral(node)) && networkAPIs.has(node.text)) {
            references.push(node.text);
        }
        ts.forEachChild(node, visit);
    }
    visit(file);
    expect(references).toEqual([]);
    expect(worker).not.toMatch(/setUninstallURL|fontSettings|world:\s*["']MAIN["']/);
    expect(worker).not.toMatch(/darkreader\.org\/blog\/posts\.json|raw\.githubusercontent\.com\/darkreader\/darkreader\/main\/src\/config/);
});

test('the worker embeds the same site fixes as the two packaged CSS configurations', () => {
    const configs = new Set(['dynamic-theme-fixes', 'inversion-fixes'].map((name) => readArtifact(`config/${name}.config`)));
    const file = ts.createSourceFile('worker.js', readArtifact(manifest.background!.service_worker!), ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
    function visit(node: ts.Node) {
        if (ts.isStringLiteralLike(node)) {
            configs.delete(node.text);
        }
        ts.forEachChild(node, visit);
    }
    visit(file);
    expect(configs.size).toBe(0);
});

test('the release content script omits the stylesheet fetch bridge and its cache', () => {
    const script = readArtifact('inject/index.js');
    expect(script).not.toMatch(/MessageTypeCStoBG\.FETCH\b|MessageTypeBGtoCS\.FETCH_RESPONSE\b|__darkreader__cssFetch_/);
    expect(script).not.toMatch(/opaqueredirect|hasTooManyFailures|countRequestFailure/);
});

test('the Strict renderer omits whole-DOM SVG logo serialization and inversion', () => {
    const script = readArtifact('inject/index.js');
    expect(script).not.toMatch(/\bouterHTML\b|data-darkreader-inline-invert/);
});

test('release bundles omit the browser test transport', () => {
    for (const file of ['background/index.js', 'inject/index.js', 'ui/popup/index.js', 'ui/devtools/index.js']) {
        expect(readArtifact(file)).not.toContain('ws://127.0.0.1:8894');
    }
});

test('content and UI bundles omit page-world bridges and OS font queries', () => {
    const script = readArtifact('inject/index.js');
    expect(script).not.toMatch(/__darkreader__(?:inlineScriptsAllowed|updateSheet|stylesheetProxy__arg|blobURLCheckResponse|isDefined|shadowDomAttaching|adoptedStyleSheetsChange)|__darkreader_activate__|window\.postMessage\(/);
    for (const path of ['ui/options/index.js', 'ui/popup/index.js']) {
        expect(readArtifact(path)).not.toContain('fontSettings');
    }
});
