import {DEFAULT_SETTINGS, DEFAULT_THEME} from '../defaults';
import type {UserSettings, Theme, ThemePreset, CustomSiteConfig} from '../definitions';

import {AutomationMode} from './automation';
import {normalizeThemeColor} from './color';

function isBoolean(x: any): x is boolean {
    return typeof x === 'boolean';
}

function isPlainObject(x: any): x is Record<string, unknown> {
    return typeof x === 'object' && x != null && !Array.isArray(x);
}

function isArray(x: any) {
    return Array.isArray(x);
}

function isString(x: any): x is string {
    return typeof x === 'string';
}

function isNonEmptyString(x: any): x is string {
    return x && isString(x);
}

function isArrayOfNonEmptyStrings(x: unknown): x is string[] {
    return Array.isArray(x) && x.every(isNonEmptyString);
}

function isRegExpMatch(regexp: RegExp) {
    return (x: any): x is string => {
        return isString(x) && x.match(regexp) != null;
    };
}

const isTime = isRegExpMatch(/^((0?[0-9])|(1[0-9])|(2[0-3])):([0-5][0-9])$/);
function isNumber(x: any): x is number {
    return typeof x === 'number' && Number.isFinite(x);
}

function isNumberBetween(min: number, max: number) {
    return (x: any): x is number => {
        return isNumber(x) && x >= min && x <= max;
    };
}

function isOneOf(...values: any[]) {
    return (x: any) => values.includes(x);
}

function pickProperties<T extends object>(obj: T, keys: Array<keyof T>): T {
    const selected: Partial<T> = {};
    for (const key of keys) {
        if (Object.prototype.hasOwnProperty.call(obj, key)) {
            selected[key] = obj[key];
        }
    }
    return selected as T;
}

function readGroup<T extends object>(input: T | undefined, defaults: T, rules: Record<keyof T, (value: any) => boolean>, errors: string[], field: string): T {
    if (isPlainObject(input)) {
        const keys = Object.keys(rules) as Array<keyof T>;
        const group = pickProperties(input, keys);
        if (keys.every((key) => !(key in group) || rules[key](group[key]))) {
            return group;
        }
    }
    errors.push(`Invalid value for "${field}"`);
    return {...defaults};
}

function createValidator() {
    const errors: string[] = [];

    function validateProperty<T extends object>(obj: T, key: keyof T, validator: (x: any) => boolean, fallback: T) {
        if (!Object.prototype.hasOwnProperty.call(obj, key) || validator(obj[key])) {
            return;
        }
        errors.push(`Invalid value for "${key as string}"`);
        obj[key] = fallback[key];
    }

    function validateArray<T extends Record<string, unknown>, V>(obj: T, key: keyof T, readItem: (value: V) => V | null) {
        if (!Object.prototype.hasOwnProperty.call(obj, key)) {
            return;
        }
        const items = obj[key] as V[];
        const valid = items.map(readItem).filter((item) => item !== null);
        if (valid.length !== items.length) {
            errors.push(`Invalid entry in "${key as string}"`);
        }
        obj[key] = valid as T[keyof T];
    }

    return {validateProperty, validateArray, errors};
}

interface SettingValidationResult {
    settings: Partial<UserSettings>;
    errors: string[];
    warnings?: string[];
}

export function validateSettings(input: Partial<UserSettings>): SettingValidationResult {
    if (!isPlainObject(input)) {
        return {errors: ['Settings are not a plain object'], settings: {}};
    }

    const settings = pickProperties(input, Object.keys(DEFAULT_SETTINGS) as Array<keyof UserSettings>);
    const {validateProperty, validateArray, errors} = createValidator();
    const warnings: string[] = [];

    validateProperty(settings, 'schemeVersion', isNumber, DEFAULT_SETTINGS);

    validateProperty(settings, 'enabled', isBoolean, DEFAULT_SETTINGS);
    validateProperty(settings, 'fetchNews', isBoolean, DEFAULT_SETTINGS);

    if ('theme' in settings) {
        const theme = validateTheme(settings.theme);
        settings.theme = theme.theme as Theme;
        errors.push(...theme.errors);
        warnings.push(...theme.warnings);
    }

    validateProperty(settings, 'presets', isArray, DEFAULT_SETTINGS);
    validateArray(settings, 'presets', (preset: ThemePreset) => {
        if (!isPlainObject(preset) || !isNonEmptyString(preset.id) || !isNonEmptyString(preset.name) || !isArrayOfNonEmptyStrings(preset.urls)) {
            return null;
        }
        const theme = validateTheme(preset.theme);
        warnings.push(...theme.warnings);
        return theme.errors.length ? null : {id: preset.id, name: preset.name, urls: [...preset.urls], theme: theme.theme as Theme};
    });

    validateProperty(settings, 'customThemes', isArray, DEFAULT_SETTINGS);
    validateArray(settings, 'customThemes', (custom: CustomSiteConfig) => {
        if (!isPlainObject(custom) || (!isArrayOfNonEmptyStrings(custom.url) || custom.url.length === 0) || ('builtIn' in custom && !isBoolean(custom.builtIn))) {
            return null;
        }
        const theme = validateTheme(custom.theme);
        warnings.push(...theme.warnings);
        return theme.errors.length ? null : {url: [...custom.url], theme: theme.theme as Theme, ...(custom.builtIn == null ? {} : {builtIn: custom.builtIn})};
    });

    validateProperty(settings, 'enabledFor', isArray, DEFAULT_SETTINGS);
    validateArray(settings, 'enabledFor', (value: string) => isNonEmptyString(value) ? value : null);
    validateProperty(settings, 'disabledFor', isArray, DEFAULT_SETTINGS);
    validateArray(settings, 'disabledFor', (value: string) => isNonEmptyString(value) ? value : null);

    validateProperty(settings, 'enabledByDefault', isBoolean, DEFAULT_SETTINGS);
    validateProperty(settings, 'changeBrowserTheme', isBoolean, DEFAULT_SETTINGS);
    validateProperty(settings, 'syncSettings', isBoolean, DEFAULT_SETTINGS);
    validateProperty(settings, 'syncSitesFixes', isBoolean, DEFAULT_SETTINGS);
    if ('automation' in settings) {
        settings.automation = readGroup(settings.automation, DEFAULT_SETTINGS.automation, {
            enabled: isBoolean,
            mode: isOneOf(AutomationMode.SYSTEM, AutomationMode.TIME, AutomationMode.LOCATION, AutomationMode.NONE),
            behavior: isOneOf('OnOff', 'Scheme'),
        }, errors, 'automation');
    }
    if ('time' in settings) {
        settings.time = readGroup(settings.time, DEFAULT_SETTINGS.time, {activation: isTime, deactivation: isTime}, errors, 'time');
    }
    if ('location' in settings) {
        const isCoordinate = (x: unknown) => x === null || isNumber(x);
        settings.location = readGroup(settings.location, DEFAULT_SETTINGS.location, {latitude: isCoordinate, longitude: isCoordinate}, errors, 'location');
    }

    validateProperty(settings, 'previewNewDesign', isBoolean, DEFAULT_SETTINGS);
    validateProperty(settings, 'previewNewestDesign', isBoolean, DEFAULT_SETTINGS);
    validateProperty(settings, 'enableForPDF', isBoolean, DEFAULT_SETTINGS);
    validateProperty(settings, 'enableForProtectedPages', isBoolean, DEFAULT_SETTINGS);
    validateProperty(settings, 'enableContextMenus', isBoolean, DEFAULT_SETTINGS);
    validateProperty(settings, 'detectDarkTheme', isBoolean, DEFAULT_SETTINGS);

    return {errors, settings, ...(warnings.length > 0 ? {warnings} : {})};
}

interface ThemeValidationResult {
    theme: Partial<Theme>;
    errors: string[];
    warnings: string[];
}

export function validateTheme(input: Partial<Theme> | null | undefined): ThemeValidationResult {
    if (!isPlainObject(input)) {
        return {errors: ['Theme is not a plain object'], warnings: [], theme: {...DEFAULT_THEME}};
    }

    const theme = pickProperties(input, Object.keys(DEFAULT_THEME) as Array<keyof Theme>);
    const {validateProperty, errors} = createValidator();
    validateProperty(theme, 'mode', isOneOf(0, 1), DEFAULT_THEME);
    validateProperty(theme, 'brightness', isNumberBetween(0, 200), DEFAULT_THEME);
    validateProperty(theme, 'contrast', isNumberBetween(0, 200), DEFAULT_THEME);
    validateProperty(theme, 'grayscale', isNumberBetween(0, 100), DEFAULT_THEME);
    validateProperty(theme, 'sepia', isNumberBetween(0, 100), DEFAULT_THEME);
    validateProperty(theme, 'useFont', isBoolean, DEFAULT_THEME);
    validateProperty(theme, 'fontFamily', isNonEmptyString, DEFAULT_THEME);
    validateProperty(theme, 'textStroke', isNumberBetween(0, 1), DEFAULT_THEME);
    validateProperty(theme, 'engine', isOneOf('dynamicTheme', 'staticTheme', 'cssFilter', 'svgFilter'), DEFAULT_THEME);
    validateProperty(theme, 'stylesheet', isString, DEFAULT_THEME);
    const warnings: string[] = [];
    const colors = [
        'darkSchemeBackgroundColor', 'darkSchemeTextColor', 'lightSchemeBackgroundColor', 'lightSchemeTextColor',
        'scrollbarColor', 'selectionColor',
    ] as const;
    for (const key of colors) {
        if (!Object.prototype.hasOwnProperty.call(theme, key)) {
            continue;
        }
        const raw = theme[key];
        const css = typeof raw === 'string' ? raw.trim().toLowerCase() : null;
        const optional = key === 'scrollbarColor' || key === 'selectionColor';
        const color = optional && (css === '' || css === 'auto') ? css : css && normalizeThemeColor(css);
        if (color == null || (!optional && color === '')) {
            theme[key] = DEFAULT_THEME[key];
            warnings.push(`Reset invalid color in "${ key }"`);
        } else {
            theme[key] = color;
        }
    }
    validateProperty(theme, 'styleSystemControls', isBoolean, DEFAULT_THEME);
    validateProperty(theme, 'lightColorScheme', isNonEmptyString, DEFAULT_THEME);
    validateProperty(theme, 'darkColorScheme', isNonEmptyString, DEFAULT_THEME);
    validateProperty(theme, 'immediateModify', isBoolean, DEFAULT_THEME);

    return {errors, theme, warnings};
}
