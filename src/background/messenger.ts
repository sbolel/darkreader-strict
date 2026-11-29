import type {ExtensionData, Theme, TabInfo, MessageUItoBG, UserSettings, DevToolsData, MessageCStoBG, MessageBGtoUI, DevFixType} from '../definitions';
import {MessageTypeBGtoUI, MessageTypeUItoBG} from '../utils/message';
import {HOMEPAGE_URL} from '../utils/links';
import {isFirefox} from '../utils/platform';

import {makeFirefoxHappy} from './make-firefox-happy';
import {ASSERT} from './utils/log';

declare const __CHROMIUM_MV3__: boolean;
declare const __PLUS__: boolean;

function isDevFixType(value: unknown): value is DevFixType {
    return value === 'detector' || value === 'dynamic' || value === 'filter' || value === 'static';
}

export interface ExtensionAdapter {
    collect: () => Promise<ExtensionData>;
    collectDevToolsData: () => Promise<DevToolsData>;
    changeSettings: (settings: Partial<UserSettings>) => void;
    setTheme: (theme: Partial<Theme>) => void;
    markNewsAsRead: (ids: string[]) => Promise<void>;
    markNewsAsDisplayed: (ids: string[]) => Promise<void>;
    toggleActiveTab: () => void;
    loadConfig: (options: {local: boolean}) => Promise<void>;
    applyDevFixes: (type: DevFixType, text: string) => Error | null;
    resetDevFixes: (type: DevFixType) => void;
    startActivation: (email: string, key: string) => Promise<void>;
    resetActivation: () => Promise<void>;
    hideHighlights: (ids: string[]) => Promise<void>;
    waitUntilReady: () => Promise<void>;
}

export default class Messenger {
    private static adapter: ExtensionAdapter;
    private static changeListenerCount: number;

    static init(adapter: ExtensionAdapter): void {
        Messenger.adapter = adapter;
        Messenger.changeListenerCount = 0;

        chrome.runtime.onMessage.addListener(Messenger.messageListener);

        // This is a work-around for Firefox bug which does not permit responding to onMessage handler above.
        if (isFirefox) {
            chrome.runtime.onConnect.addListener(Messenger.firefoxPortListener);
        }
    }

    private static isUISender(sender?: chrome.runtime.MessageSender): boolean {
        return Boolean(sender && sender.id === chrome.runtime.id && [
            '/ui/popup/index.html',
            '/ui/devtools/index.html',
            '/ui/options/index.html',
            '/ui/stylesheet-editor/index.html',
        ].some((path) => sender.url === chrome.runtime.getURL(path)));
    }

    private static messageListener(message: MessageUItoBG | MessageCStoBG, sender: chrome.runtime.MessageSender, sendResponse: (response: {data?: ExtensionData | DevToolsData | TabInfo; error?: string} | 'unsupportedSender') => void) {
        if (isFirefox && makeFirefoxHappy(message, sender, sendResponse)) {
            return;
        }
        if (
            Messenger.isUISender(sender) || (
                !__CHROMIUM_MV3__ && message.type === MessageTypeUItoBG.CHANGE_SETTINGS && (
                    sender.url?.startsWith(`${HOMEPAGE_URL}/activate/`) ||
                    (__PLUS__ && sender.url?.startsWith(`${HOMEPAGE_URL}/plus/activate/`))
                )
            )
        ) {
            Messenger.adapter
                .waitUntilReady()
                .then(() => Messenger.onUIMessage(message as MessageUItoBG, sendResponse));
            return ([
                MessageTypeUItoBG.GET_DATA,
                MessageTypeUItoBG.GET_DEVTOOLS_DATA,
            ].includes(message.type as MessageTypeUItoBG));
        }
    }

    private static firefoxPortListener(port: chrome.runtime.Port) {
        ASSERT('Messenger.firefoxPortListener() is used only on Firefox', isFirefox);

        if (!isFirefox || !Messenger.isUISender(port.sender)) {
            port.disconnect();
            return;
        }

        let connected = true;
        port.onDisconnect.addListener(() => connected = false);
        const respond = async (operation: () => Promise<ExtensionData | DevToolsData> | null) => {
            try {
                await Messenger.adapter.waitUntilReady();
                if (connected) {
                    const data = await operation();
                    if (connected) {
                        port.postMessage({data});
                    }
                }
            } catch (error) {
                if (connected) {
                    port.postMessage({error: error instanceof Error ? error.message : 'Could not complete the request'});
                }
            }
        };
        switch (port.name) {
            case MessageTypeUItoBG.GET_DATA:
                respond(() => Messenger.adapter.collect());
                break;
            case MessageTypeUItoBG.GET_DEVTOOLS_DATA:
                respond(() => Messenger.adapter.collectDevToolsData());
                break;
            case MessageTypeUItoBG.APPLY_DEV_FIXES: {
                const apply = (message: {data?: {type?: DevFixType; text?: string}} | null) => {
                    port.onMessage.removeListener(apply);
                    const data = message?.data;
                    if (!message || Object.keys(message).length !== 1 || !data || Object.keys(data).length !== 2 ||
                        !isDevFixType(data.type) || typeof data.text !== 'string') {
                        port.disconnect();
                        return;
                    }
                    const {type, text} = data;
                    respond(() => {
                        const error = Messenger.adapter.applyDevFixes(type, text);
                        if (error) {
                            throw error;
                        }
                        return null;
                    });
                };
                port.onMessage.addListener(apply);
                break;
            }
            default:
                port.disconnect();
        }
    }

    private static onUIMessage({type, data}: MessageUItoBG, sendResponse: (response: {data?: ExtensionData | DevToolsData | TabInfo; error?: string}) => void) {
        switch (type) {
            case MessageTypeUItoBG.GET_DATA:
                Messenger.adapter.collect().then((data) => sendResponse({data}));
                break;
            case MessageTypeUItoBG.GET_DEVTOOLS_DATA:
                Messenger.adapter.collectDevToolsData().then((data) => sendResponse({data}));
                break;
            case MessageTypeUItoBG.SUBSCRIBE_TO_CHANGES:
                Messenger.changeListenerCount++;
                break;
            case MessageTypeUItoBG.UNSUBSCRIBE_FROM_CHANGES:
                Messenger.changeListenerCount--;
                break;
            case MessageTypeUItoBG.CHANGE_SETTINGS:
                Messenger.adapter.changeSettings(data);
                break;
            case MessageTypeUItoBG.SET_THEME:
                Messenger.adapter.setTheme(data);
                break;
            case MessageTypeUItoBG.TOGGLE_ACTIVE_TAB:
                Messenger.adapter.toggleActiveTab();
                break;
            case MessageTypeUItoBG.MARK_NEWS_AS_READ:
                Messenger.adapter.markNewsAsRead(data);
                break;
            case MessageTypeUItoBG.MARK_NEWS_AS_DISPLAYED:
                Messenger.adapter.markNewsAsDisplayed(data);
                break;
            case MessageTypeUItoBG.LOAD_CONFIG:
                Messenger.adapter.loadConfig(data);
                break;
            case MessageTypeUItoBG.APPLY_DEV_FIXES: {
                const error = Messenger.adapter.applyDevFixes(data.type, data.text);
                sendResponse({error: (error ? error.message : undefined)});
                break;
            }
            case MessageTypeUItoBG.RESET_DEV_FIXES:
                Messenger.adapter.resetDevFixes(data.type);
                break;
            case MessageTypeUItoBG.START_ACTIVATION:
                Messenger.adapter.startActivation(data.email, data.key);
                break;
            case MessageTypeUItoBG.RESET_ACTIVATION:
                Messenger.adapter.resetActivation();
                break;
            case MessageTypeUItoBG.HIDE_HIGHLIGHTS:
                Messenger.adapter.hideHighlights(data);
                break;
            default:
                break;
        }
    }

    static reportChanges(data: ExtensionData): void {
        if (Messenger.changeListenerCount > 0) {
            chrome.runtime.sendMessage<MessageBGtoUI>({
                type: MessageTypeBGtoUI.CHANGES,
                data,
            });
        }
    }
}
