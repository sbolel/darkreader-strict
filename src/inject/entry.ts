import {MessageTypeCStoBG} from '../utils/message';
import {createDocumentPolicy} from './document-policy';
import {addFallbackStyle} from './fallback-style';

// Check before starting observers, reading storage or loading the theme engine.
// Chrome's manifest patterns cannot express every IP literal or single-label host.
const policy = createDocumentPolicy(window);
if (policy) {
    window.__darkreader__documentPolicy = policy;
    const removeFallback = addFallbackStyle();
    if (removeFallback) {
        const timeout = setTimeout(removeFallback, 3000);
        const discard = () => {
            clearTimeout(timeout);
            removeFallback();
        };
        policy.onRevoke(discard);
        chrome.runtime.sendMessage({type: MessageTypeCStoBG.REQUEST_INJECTION}).then((injected) => {
            if (!injected) {
                discard();
            }
        }, discard);
    } else {
        chrome.runtime.sendMessage({type: MessageTypeCStoBG.REQUEST_INJECTION}).catch(() => {});
    }
}
