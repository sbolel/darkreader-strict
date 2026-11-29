import {MessageTypeCStoBG} from '../utils/message';
import {createDocumentPolicy} from './document-policy';

// Check before starting observers, reading storage or loading the theme engine.
// Chrome's manifest patterns cannot express every IP literal or single-label host.
const policy = createDocumentPolicy(window);
if (policy) {
    window.__darkreader__documentPolicy = policy;
    chrome.runtime.sendMessage({type: MessageTypeCStoBG.REQUEST_INJECTION});
}
