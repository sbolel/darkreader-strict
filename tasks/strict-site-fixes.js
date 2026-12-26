import {basename} from 'node:path';

import {generate, ident, parse, walk} from 'css-tree';

// Only functions with local value semantics belong in packaged declarations.
// This also rejects image-set() string sources, nested URL fallbacks and future image functions.
const valueFunctions = new Set([
    'brightness', 'calc', 'clamp', 'color', 'color-mix', 'contrast', 'drop-shadow', 'grayscale',
    'hsl', 'hsla', 'hue-rotate', 'invert', 'lab', 'lch', 'light-dark', 'linear-gradient',
    'max', 'min', 'oklab', 'oklch', 'opacity', 'radial-gradient', 'rect', 'repeating-linear-gradient',
    'repeating-radial-gradient', 'rgb', 'rgba', 'saturate', 'sepia', 'translate', 'translatex', 'translatey', 'var',
]);
const groupingRules = new Set(['container', 'keyframes', '-webkit-keyframes', 'layer', 'media', 'supports']);
const selectorCommands = new Set(['INVERT', 'IGNORE INLINE STYLE', 'TARGET', 'MATCH']);
const colorTemplate = /^\s*(?:#[a-f\d]{3,8}|[a-z]+|(?:rgba?|hsla?|oklab|oklch)\([\d\s.%/,+-]+\))\s*$/i;

function isOfflineDeclaration(node) {
    const property = ident.decode(node.property).toLowerCase();
    let allowed = true;
    walk(node.value, (value) => {
        if (value.type === 'Url' || value.type === 'Raw' ||
            (value.type === 'Function' && !valueFunctions.has(ident.decode(value.name).toLowerCase())) ||
            (value.type === 'String' && !['content', 'font', 'font-family'].includes(property))) {
            allowed = false;
        }
    });
    return allowed;
}

function filterBlock(block) {
    block.children.forEach((node, item, list) => {
        if (node.type === 'Rule' || (node.type === 'Atrule' && node.block && groupingRules.has(ident.decode(node.name).toLowerCase()))) {
            filterBlock(node.block);
            if (!node.block.children.isEmpty) {
                return;
            }
        } else if (node.type === 'Declaration' && isOfflineDeclaration(node)) {
            return;
        }
        list.remove(item);
    });
}

function filterCSS(css) {
    // Protect Dark Reader's color placeholders while the CSS parser handles the surrounding grammar.
    // Keep the marker private to this transformation, even when a fix contains similar text.
    let prefix = '--dr-fix-color-';
    while (css.includes(prefix)) {
        prefix += 'x';
    }
    const colors = [];
    const masked = css.replace(/\$\{(.+?)\}/g, (template, color) => {
        if (!colorTemplate.test(color)) {
            return 'transparent';
        }
        colors.push(template);
        return `var(${prefix}${colors.length - 1})`;
    });
    const sheet = parse(masked, {parseRulePrelude: false, parseCustomProperty: true});
    filterBlock(sheet);
    const marker = new RegExp(`var\\(${ prefix }(\\d+)\\)`, 'g');
    return generate(sheet).replace(marker, (_, i) => colors[i]);
}

export function getStrictSiteFixes(source) {
    // Site-fix files contain URL patterns and selector lists as well as CSS commands.
    const sections = source.split(/^([A-Z]+(?:[ \t]+[A-Z]+){0,2}|={2,})\r?$/m);
    let line = sections[0].split('\n').length;
    for (let i = 1; i < sections.length; i += 2) {
        const lines = sections[i + 1].split('\n');
        if (selectorCommands.has(sections[i])) {
            for (const [offset, text] of lines.entries()) {
                const selector = text.trim();
                if (!selector) {
                    continue;
                }
                try {
                    parse(selector, {context: 'selectorList'});
                } catch (error) {
                    throw new Error(`Invalid ${sections[i]} selector on line ${line + offset}: ${selector} (${error.message})`, {cause: error});
                }
            }
        }
        line += lines.length - 1;
        if (sections[i] === 'CSS') {
            sections[i + 1] = `\n${filterCSS(sections[i + 1])}\n\n`;
        }
    }
    return sections.join('');
}

export function isSiteFixesFile(path) {
    return ['dynamic-theme-fixes.config', 'inversion-fixes.config', 'detector-hints.config'].includes(basename(path));
}
