import {m} from 'malevic';
import {getContext} from 'malevic/dom';

import type {ViewProps} from '../../../definitions';
import {Button, ControlGroup, MessageBox} from '../../controls';
import {openFile} from '../../utils';

import {readSettingsBackup} from './settings-backup';

export function ImportSettings(props: ViewProps): Malevic.Child {
    const context = getContext();

    function showDialog(caption: string) {
        context.store.caption = caption;
        context.store.isDialogVisible = true;
        context.refresh();
    }

    function hideDialog() {
        context.store.isDialogVisible = false;
        context.refresh();
    }

    const dialog = context && context.store.isDialogVisible ? (
        <MessageBox
            caption={context.store.caption}
            onOK={hideDialog}
            onCancel={hideDialog}
            hideCancel={true}
        />
    ) : null;

    function showWarningDialog() {
        context.store.isWarningDialogVisible = true;
        context.refresh();
    }

    function hideWarningDialog() {
        context.store.isWarningDialogVisible = false;
        context.refresh();
    }

    const warningDialog = context.store.isWarningDialogVisible ? (
        <MessageBox
            caption="Warning! Your current settings will be overwritten. Click OK to proceed."
            onOK={importSettings}
            onCancel={hideWarningDialog}
        />
    ) : null;

    function importSettings() {
        openFile({extensions: ['json']}, (result: string) => {
            const {settings, errors, warnings} = readSettingsBackup(result);
            if (errors.length) {
                console.error('Could not import settings', errors);
                showDialog(`Could not import settings. ${errors[0]}`);
                return;
            }
            props.actions.changeSettings(settings);
            showDialog(warnings?.length ? 'Settings imported. Invalid colors were reset to defaults.' : 'Settings imported');
        });
    }

    return (
        <ControlGroup>
            <ControlGroup.Control>
                <Button
                    onclick={showWarningDialog}
                    class="advanced__import-settings-button"
                >
                    Import Settings
                    {dialog}
                    {warningDialog}
                </Button>
            </ControlGroup.Control>
            <ControlGroup.Description>
                Open settings from a JSON file
            </ControlGroup.Description>
        </ControlGroup>
    );
}
