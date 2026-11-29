export function prepareCSPMV3(): chrome.runtime.ManifestV3['content_security_policy'] {
    const directives = [
        "default-src 'none'", "script-src 'self'", "style-src 'self'", "font-src 'self'", "img-src 'self' data:",
        "connect-src 'none'", "object-src 'none'", "frame-src 'none'", "worker-src 'none'",
        "base-uri 'none'", "form-action 'none'", "frame-ancestors 'none'",
    ];
    return {extension_pages: `${directives.join('; ')};`};
}
