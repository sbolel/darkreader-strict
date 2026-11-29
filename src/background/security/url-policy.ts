import {isRestrictedSensitiveUrl} from '../../utils/sensitive-url';

export {isRestrictedSensitiveUrl};

export function isAllowedContentSender(sender: chrome.runtime.MessageSender): boolean {
    return sender.id === chrome.runtime.id && Number.isInteger(sender.tab?.id) && sender.tab!.id! >= 0 &&
        !isRestrictedSensitiveUrl(sender.url) && !isRestrictedSensitiveUrl(sender.tab?.url) &&
        (sender.origin == null || sender.origin === new URL(sender.url!).origin);
}
