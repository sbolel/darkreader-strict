import {isRestrictedSensitiveUrl} from '../utils/sensitive-url';
import {MessageTypeCStoBG} from '../utils/message';

// Check before starting observers, reading storage or loading the theme engine.
// Chrome's manifest patterns cannot express every IP literal or single-label host.
if (!isRestrictedSensitiveUrl(location.href) && !Array.from(location.ancestorOrigins).some(isRestrictedSensitiveUrl)) {
    chrome.runtime.sendMessage({type: MessageTypeCStoBG.REQUEST_INJECTION});
}
