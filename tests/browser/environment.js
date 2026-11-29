import {TestEnvironment} from 'jest-environment-node';
import {launch} from 'puppeteer-core';
import {WebSocket, WebSocketServer} from 'ws';

import {generateHTMLCoverageReports} from './coverage.js';
import {getChromePath, getFirefoxPath, chromeMV3ExtensionDebugDir, chromeMV3PlusExtensionDebugDir, firefoxExtensionDebugDir, getEdgePath} from './paths.js';
import {createTestServer, generateRandomId} from './server.js';

const TEST_SERVER_PORT = 8891;
const CORS_SERVER_PORT = 8892;
const FIREFOX_DEVTOOLS_PORT = 8893;
const POPUP_TEST_PORT = 8894;
const TEST_HOST = 'page.example.org';
const CORS_HOST = 'styles.example.org';
const EVENT_TIMEOUT_MS = 4000;

export default class CustomJestEnvironment extends TestEnvironment {
    pageEventListeners = new Map();
    pageSocket = null;

    /** @type {Browser} */
    browser;
    /** @type {WebSocketServer} */
    messageServer;

    async setup() {
        await super.setup();
        try {
            this.messageServer = await this.createMessageServer();
            this.testServer = await createTestServer(TEST_SERVER_PORT, TEST_HOST);
            this.corsServer = await createTestServer(CORS_SERVER_PORT, CORS_HOST);
            await this.launchBrowser();
            this.page = await this.createTestPage();
            this.assignTestGlobals(this.global, this.testServer, this.corsServer, this.page);
        } catch (error) {
            await this.closeResources();
            throw error;
        }
    }

    /**
     * @returns {Promise<void>}
     */
    async waitForStartup() {
        if (!this.extensionOrigin) {
            await this.awaitForEvent('background-ready');
        }
    }

    /**
     * @returns {Promise<Browser>}
     */
    async launchBrowser() {
        let browser;
        if (this.global.product === 'edge') {
            browser = await this.launchEdge();
        } else if (this.global.product === 'chrome-mv3') {
            browser = await this.launchChrome();
        } else if (this.global.product === 'firefox') {
            browser = await this.launchFirefox();
        }
        this.browser = browser;
        // Wait for the extension to start
        await this.waitForStartup();
        return browser;
    }

    /**
     * @returns {Promise<Browser>}
     */
    async launchChrome() {
        const extensionDir = chromeMV3ExtensionDebugDir;
        let executablePath;
        try {
            executablePath = await getChromePath();
        } catch (e) {
            console.error(e);
        }
        // Explanation of these options:
        // https://pptr.dev/guides/chrome-extensions
        return await launch({
            args: [
                '--show-component-extension-options',
                '--enable-unsafe-extension-debugging',
                `--host-resolver-rules=MAP ${TEST_HOST} 127.0.0.1, MAP ${CORS_HOST} 127.0.0.1`,
                '--no-proxy-server',
            ],
            enableExtensions: [extensionDir],
            executablePath,
            dumpio: process.env.CI === 'true',
            headless: true,
            pipe: true,
        });
    }

    /**
     * @returns {Promise<Browser>}
     */
    async launchEdge() {
        const extensionDir = chromeMV3PlusExtensionDebugDir;
        let executablePath;
        try {
            executablePath = await getEdgePath();
        } catch (e) {
            console.error(e);
        }
        return await launch({
            args: [
                '--show-component-extension-options',
                '--enable-unsafe-extension-debugging',
                `--host-resolver-rules=MAP ${TEST_HOST} 127.0.0.1, MAP ${CORS_HOST} 127.0.0.1`,
                '--no-proxy-server',
            ],
            enableExtensions: [extensionDir],
            executablePath,
            headless: true,
            pipe: true,
        });
    }

    /**
     * @returns {Promise<Browser>}
     */
    async launchFirefox() {
        // We need to manually launch Firefox via cmd.run() to install extension
        // because Firefox does not support installing via CLI arguments
        process.setMaxListeners(process.getMaxListeners() + 1);
        const firefox = await getFirefoxPath();
        const browser = await launch({
            browser: 'firefox',
            executablePath: firefox,
            protocol: 'webDriverBiDi',
            headless: true,
            args: [`--remote-debugging-port=${FIREFOX_DEVTOOLS_PORT}`],
            extraPrefsFirefox: {
                'network.dns.localDomains': `${TEST_HOST},${CORS_HOST}`,
                'network.proxy.type': 0,
            },
        });
        this.browser = browser;
        await browser.installExtension(firefoxExtensionDebugDir);
        return browser;
    }

    async createTestPage() {
        const page = await this.browser.newPage();
        page.on('pageerror', (err) => process.emit('uncaughtException', err));
        if (this.global.product !== 'firefox') {
            await page.coverage.startJSCoverage();
        }
        return page;
    }

    async getURL(path) {
        // By this point browser should be loaded and extension should be started, but
        // let's wait anuway
        await this.waitForStartup();
        const url = new URL(path, this.extensionOrigin);
        return url.href;
    }

    async getChromiumMV2BackgroundPage() {
        const targets = this.browser.targets();
        const backgroundTarget = targets.find((t) => t.type() === 'background_page');
        return await backgroundTarget.page();
    }

    async awaitForEvent(uuid, url = this.page?.url() ?? 'extension startup') {
        return new Promise((resolve, reject) => {
            const listeners = this.pageEventListeners.get(uuid) ?? new Set();
            const ready = () => {
                clearTimeout(timer);
                resolve();
            };
            const timer = setTimeout(() => {
                listeners.delete(ready);
                if (listeners.size === 0) {
                    this.pageEventListeners.delete(uuid);
                }
                reject(new Error(`${this.global.product}: timed out waiting for ${uuid} on ${url}`));
            }, EVENT_TIMEOUT_MS);
            listeners.add(ready);
            this.pageEventListeners.set(uuid, listeners);
        });
    }

    /**
     * @param {Page} page
     * @param {string} url
     * @param {WaitForOptions} gotoOptions
     * @returns Promise which resolves when page loads
     */
    async pageGoto(url, gotoOptions) {
        // A Firefox document can keep its socket open while it is in the back-forward cache.
        this.pageSocket = null;
        // Normalize URL
        const pathname = new URL(url).pathname;
        // Depending on external circumstances, page may connect to server before page.goto() reolves
        await Promise.all([this.awaitForEvent(`ready-${pathname}`, url), this.page.goto(url, gotoOptions)]);
    }

    async openTestPage(url, gotoOptions) {
        await this.page.bringToFront();
        await this.pageGoto(url, gotoOptions);
    }

    onPageEventResponse(eventUUID) {
        const resolves = this.pageEventListeners.get(eventUUID);
        this.pageEventListeners.delete(eventUUID);
        resolves && resolves.forEach((r) => r());
    }

    /**
     * This function is evaluated within browser's page context
     * after being passed to page.evaluate()
     * It can use methods which will be defined in the page context,
     * but can not use variables defined in this file besides those passed into it.
     */
    async checkPageStylesInBrowserContext(expectations) {
        const checkOne = (expectation) => {
            const [selector, cssAttributeName, expectedValue] = expectation;
            const selector_ = Array.isArray(selector) ? selector : [selector];
            let element = document;
            for (const part of selector_) {
                if (element instanceof HTMLIFrameElement) {
                    element = element.contentDocument;
                }
                if (element.shadowRoot instanceof ShadowRoot) {
                    element = element.shadowRoot;
                }
                if (part === 'document') {
                    element = element.documentElement;
                } else {
                    element = element.querySelector(part);
                }
                if (!element) {
                    return `Could not find element ${part}`;
                }
            }
            const style = getComputedStyle(element);
            if (style[cssAttributeName] !== expectedValue) {
                return `Expected ${selector_.join(' ')} '${cssAttributeName}' to be '${expectedValue}', but got '${style[cssAttributeName]}'`;
            }
        };

        const checkAll = () => {
            /** @type{Array<[number, string]>} */
            const errors = [];
            for (let i = 0; i < expectations.length; i++) {
                const error = checkOne(expectations[i]);
                if (error) {
                    errors.push(error);
                }
            }
            return errors;
        };

        let timeout = 10;
        let errors = checkAll();
        for (let i = 0; (errors.length !== 0) && (i < 10); i++) {
            timeout *= 2;
            await new Promise((r) => requestIdleCallback(r, {timeout}));
            errors = checkAll();
        }
        return errors;
    }

    assignTestGlobals(global, testServer, corsServer, page) {
        let chromiumColorSchemeOverride = null;
        async function setChromiumColorSchemeOverride(value) {
            await page.emulateMediaFeatures(value === null ? [] : [{name: 'prefers-color-scheme', value}]);
            chromiumColorSchemeOverride = value;
        }

        if (global.product !== 'firefox') {
            global.snapshotColorScheme = async () => {
                const override = chromiumColorSchemeOverride;
                return {override, restore: () => setChromiumColorSchemeOverride(override)};
            };
        }

        global.getColorScheme = async () => {
            if (global.product === 'firefox') {
                return await global.backgroundUtils.getColorScheme();
            }
            const isDark = await page.evaluate(() => matchMedia('(prefers-color-scheme: dark)').matches);
            return isDark ? 'dark' : 'light';
        };

        global.pageUtils.evaluateScript = async (script, ...args) => await page.evaluate(script, ...args);

        global.expectPageStyles = async (expect, expectations) => {
            if (!Array.isArray(expectations[0])) {
                expectations = [expectations];
            }
            const errors = await page.evaluate(this.checkPageStylesInBrowserContext, expectations);
            expect(errors.join('\n')).toBe('');
        };

        global.emulateColorScheme = async (colorScheme) => {
            if (global.product === 'firefox') {
                await global.pageUtils.emulateColorScheme(colorScheme);
                await global.backgroundUtils.emulateColorScheme(colorScheme);
                const newPageColorScheme = await global.pageUtils.getColorScheme();
                const newBGColorScheme = await global.backgroundUtils.getColorScheme();
                if (newPageColorScheme !== colorScheme || newBGColorScheme !== colorScheme) {
                    throw new Error('Failed to apply new color scheme');
                }
                return;
            }
            await setChromiumColorSchemeOverride(colorScheme);
        };

        global.loadTestPage = async (paths, gotoOptions) => {
            const {cors, ...testPaths} = paths;
            testServer.setPaths(testPaths);
            cors && corsServer.setPaths(cors);
            await this.openTestPage(testServer.url, gotoOptions);
        };

        global.fixtureURL = testServer.url;
        global.corsURL = corsServer.url;
        global.loadExcludedPage = async () => {
            this.pageSocket = null;
            await page.goto(`http://localhost:${TEST_SERVER_PORT}/`);
        };
    }

    /**
     * Starts the test WebSocket server before the browser is launched.
     * @returns {Promise<WebSocketServer>} server
     */
    async createMessageServer() {
        const awaitForEvent = this.awaitForEvent.bind(this);

        return new Promise((resolve, reject) => {
            const wsServer = new WebSocketServer({host: '127.0.0.1', port: POPUP_TEST_PORT});
            wsServer.once('error', reject);
            wsServer.once('listening', () => {
                wsServer.removeListener('error', reject);
                resolve(wsServer);
            });
            let backgroundSocket = null;
            let devToolsSocket = null;
            let popupSocket = null;
            const requests = new Map();

            let onDownloadCallback = null;

            wsServer.on('connection', async (ws) => {
                ws.on('message', (data) => {
                    const message = JSON.parse(data);
                    if (message.id === null && message.data && message.data.type === 'background' && message.data.extensionOrigin) {
                        // This is the initial message which contains extension's URL origin
                        // and signals that extenstion is ready
                        this.extensionOrigin = message.data.extensionOrigin;
                        backgroundSocket = ws;
                        this.onPageEventResponse('background-ready');
                    } else if (message.id === null && message.data && message.data.type === 'devtools') {
                        devToolsSocket = ws;
                        this.onPageEventResponse(message.data.uuid);
                    } else if (message.id === null && message.data && message.data.type === 'popup') {
                        popupSocket = ws;
                        this.onPageEventResponse(message.data.uuid);
                    } else if (message.id === null && message.data && message.data.type === 'page') {
                        if (message.data.message === 'page-ready' && message.data.uuid === 'ready-/') {
                            this.pageSocket = ws;
                        }
                        this.onPageEventResponse(message.data.uuid);
                    } else if (message.id === null && message.data && message.data.type === 'download') {
                        if (onDownloadCallback) {
                            onDownloadCallback(message.data);
                        }
                    } else {
                        const request = requests.get(message.id);
                        if (request?.socket === ws) {
                            requests.delete(message.id);
                            clearTimeout(request.timer);
                            if (message.error) {
                                request.reject(new Error(message.error));
                            } else {
                                request.resolve(message.data);
                            }
                        }
                    }
                });
            });

            function sendToContext(socket, type, data) {
                if (socket?.readyState !== WebSocket.OPEN) {
                    return Promise.reject(new Error(`No connected browser test context for ${type}`));
                }
                return new Promise((resolve, reject) => {
                    const id = generateRandomId();
                    const timer = setTimeout(() => {
                        requests.delete(id);
                        reject(new Error(`Browser test command ${type} did not respond`));
                    }, EVENT_TIMEOUT_MS);
                    requests.set(id, {socket, resolve, reject, timer});
                    socket.send(JSON.stringify({type, data, id}));
                });
            }

            async function sendToPopup(type, data) {
                if (popupSocket?.readyState !== WebSocket.OPEN) {
                    await awaitForEvent('ready-/ui/popup/index.html');
                }
                return sendToContext(popupSocket, type, data);
            }

            async function sendToDevTools(type, data) {
                if (devToolsSocket?.readyState !== WebSocket.OPEN) {
                    await awaitForEvent('ready-/ui/devtools/index.html');
                }
                return sendToContext(devToolsSocket, type, data);
            }

            function sendToBackground(type, data) {
                return sendToContext(backgroundSocket, type, data);
            }

            const sendToPage = (type, data) => sendToContext(this.pageSocket, type, data);

            async function applyDevtoolsConfig(type, fixes) {
                const promise = awaitForEvent('darkreader-dynamic-theme-ready');
                await Promise.all([
                    sendToDevTools(type, fixes),
                    promise,
                ]);
            }

            this.global.popupUtils = {
                saveFile: async (name, content) => sendToPopup('popup-saveFile', {name, content}),
                click: async (selector) => await sendToPopup('popup-click', selector),
                exists: async (selector) => await sendToPopup('popup-exists', selector),
                hasElement: async (selector) => await sendToPopup('popup-has-element', selector),
            };

            this.global.devtoolsUtils = {
                click: async (selector) => await sendToDevTools('devtools-click', selector),
                exists: async (selector) => await sendToDevTools('devtools-exists', selector),
                paste: async (fixes) => await applyDevtoolsConfig('devtools-paste', fixes),
                reset: async () => await applyDevtoolsConfig('devtools-reset'),
            };

            this.global.backgroundUtils = {
                changeSettings: async (settings) => await sendToBackground('changeSettings', settings),
                collectData: async () => await sendToBackground('collectData'),
                changeChromeStorage: async (region, data) => await sendToBackground('changeChromeStorage', {region, data}),
                getChromeStorage: async (region, keys) => await sendToBackground('getChromeStorage', {region, keys}),
                getManifest: async () => await sendToBackground('getManifest'),
                getColorScheme: async () => {
                    return await sendToBackground('firefox-getColorScheme');
                },
                emulateColorScheme: async (colorScheme) => {
                    await sendToBackground('firefox-emulateColorScheme', colorScheme);
                },
                onDownload: (callback) => onDownloadCallback = callback,
            };

            this.global.pageUtils = {
                emulateColorScheme: async (colorScheme) => await sendToPage('firefox-emulateColorScheme', colorScheme),
                getColorScheme: async () => {
                    return await sendToPage('firefox-getColorScheme');
                },
            };

            if (this.global.product === 'firefox') {
                this.global.snapshotColorScheme = async () => {
                    const savedPage = this.pageSocket?.readyState === WebSocket.OPEN ? this.pageSocket : null;
                    const [override, pageOverride] = await Promise.all([
                        sendToBackground('firefox-getColorSchemeOverride'),
                        savedPage ? sendToContext(savedPage, 'firefox-getColorSchemeOverride') : undefined,
                    ]);
                    return {
                        override,
                        pageOverride,
                        restore: async () => {
                            const currentPage = this.pageSocket;
                            try {
                                if (currentPage?.readyState === WebSocket.OPEN) {
                                    // Firefox emulates a document, so a replacement document starts without an override.
                                    await sendToContext(currentPage, 'firefox-emulateColorScheme', currentPage === savedPage ? pageOverride : null);
                                }
                            } catch (error) {
                                if (currentPage?.readyState === WebSocket.OPEN) {
                                    throw error;
                                }
                            } finally {
                                await sendToBackground('firefox-emulateColorScheme', override);
                            }
                        },
                    };
                };
            }

            this.global.awaitForEvent = awaitForEvent;
        });
    }

    /**
     * @returns {Promise<void>}
     */
    async teardown() {
        await super.teardown();

        const promises = [];
        if (this.global.product !== 'firefox' && this.page?.coverage) {
            const coverage = await this.page.coverage.stopJSCoverage();
            const dir = './tests/browser/coverage/';
            const promise = generateHTMLCoverageReports(dir, coverage);
            promise.then(() => console.info('Coverage reports generated in', dir));
            promises.push(promise);
        }

        promises.push(this.closeResources());
        await Promise.all(promises);
    }

    async closeResources() {
        const messageServer = this.messageServer;
        messageServer?.clients.forEach((socket) => socket.terminate());
        await Promise.all([
            this.testServer?.close(),
            this.corsServer?.close(),
            messageServer && new Promise((resolve) => messageServer.close(resolve)),
            this.browser?.close(),
        ]);
    }
}
