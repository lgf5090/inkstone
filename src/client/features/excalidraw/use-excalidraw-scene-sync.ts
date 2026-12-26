import { useEffect } from 'react'
import type { ExcalidrawSettingsState } from '../../store/excalidraw-settings-store'

/** Keeps an Excalidraw scene in step with the per-user drawing settings and the document theme. */
export function useExcalidrawSceneSync(api: any, excalidrawSettings: ExcalidrawSettingsState, setTheme: (theme: 'light' | 'dark') => void): void {
    useEffect(() => {
        if (!excalidrawSettings.matchTheme) return;
        const syncCurrentTheme = () => {
            const currentTheme = (document.documentElement.dataset.theme as 'light' | 'dark') ?? 'dark';
            setTheme(currentTheme);
            if (api) {
                api.updateScene({ appState: { theme: currentTheme } });
            }
        };
        syncCurrentTheme();
        const observer = new MutationObserver(syncCurrentTheme);
        observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
        return () => observer.disconnect();
    }, [api, excalidrawSettings.matchTheme]);

    useEffect(() => {
        if (!api) return;
        api.updateScene({
            appState: {
                gridSize: excalidrawSettings.gridModeEnabled ? excalidrawSettings.gridSize : null,
            },
        });
    }, [api, excalidrawSettings.gridModeEnabled, excalidrawSettings.gridSize]);

    useEffect(() => {
        if (!api) return;
        api.updateScene({
            appState: {
                zenModeEnabled: excalidrawSettings.zenModeEnabled || excalidrawSettings.defaultMode === 'zen',
            },
        });
    }, [api, excalidrawSettings.zenModeEnabled, excalidrawSettings.defaultMode]);

    useEffect(() => {
        if (!api) return;
        api.updateScene({
            appState: {
                viewModeEnabled: excalidrawSettings.viewModeEnabled || excalidrawSettings.defaultMode === 'view',
            },
        });
    }, [api, excalidrawSettings.viewModeEnabled, excalidrawSettings.defaultMode]);

    useEffect(() => {
        if (!api) return;
        api.updateScene({
            appState: {
                linkOpacity: excalidrawSettings.linkIndicatorOpacity,
            },
        });
    }, [api, excalidrawSettings.linkIndicatorOpacity]);

    useEffect(() => {
        if (!api) return;
        api.updateScene({
            appState: {
                currentItemFontFamily: excalidrawSettings.defaultFontFamily,
                currentItemFontSize: excalidrawSettings.defaultFontSize,
                currentItemStrokeWidth: excalidrawSettings.defaultStrokeWidth,
                currentItemFillStyle: excalidrawSettings.defaultFillStyle,
                currentItemRoughness: excalidrawSettings.defaultRoughness,
            },
        });
    }, [
        api,
        excalidrawSettings.defaultFontFamily,
        excalidrawSettings.defaultFontSize,
        excalidrawSettings.defaultStrokeWidth,
        excalidrawSettings.defaultFillStyle,
        excalidrawSettings.defaultRoughness,
    ]);
}
