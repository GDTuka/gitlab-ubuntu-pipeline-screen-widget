// GitLab Pipeline Widget — GNOME Shell extension entry point.
import Meta from 'gi://Meta';
import GLib from 'gi://GLib';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';

import {Poller} from './lib/poller.js';
import {PipelineWidget} from './lib/widget.js';

export default class GitLabPipelineWidgetExtension extends Extension {
    enable() {
        this._settings = this.getSettings();
        this._widget = new PipelineWidget(this);
        global.window_group.add_child(this._widget);
        this._place();

        this._poller = new Poller(this._settings, state => {
            this._widget?.setState(state);
            this._widget?.refreshBackgroundIfNeeded?.();
        });
        this._widget.connect('refresh-requested', () => this._poller?.restart(true));

        this._restackId = global.display.connect('restacked', () => this._restack());
        this._monitorsId = Main.layoutManager.connect('monitors-changed', () => {
            this._place();
            this._widget?.refreshBackground();
        });
        this._startupId = 0;
        if (Main.layoutManager._startingUp) {
            this._startupId = Main.layoutManager.connect('startup-complete', () => {
                this._widget?.refreshBackground();
                this._restack();
            });
        }
        this._posIds = ['pos-x', 'pos-y'].map(k =>
            this._settings.connect(`changed::${k}`, () => this._place()));

        // Background actors are replaced when the wallpaper changes; resync.
        this._bgTimer = GLib.timeout_add_seconds(GLib.PRIORITY_LOW, 5, () => {
            this._widget?.refreshBackgroundIfNeeded();
            return GLib.SOURCE_CONTINUE;
        });

        this._restack();
        this._poller.start();
    }

    disable() {
        if (this._bgTimer)
            GLib.source_remove(this._bgTimer);
        this._bgTimer = 0;
        if (this._restackId)
            global.display.disconnect(this._restackId);
        if (this._monitorsId)
            Main.layoutManager.disconnect(this._monitorsId);
        if (this._startupId)
            Main.layoutManager.disconnect(this._startupId);
        this._restackId = this._monitorsId = this._startupId = 0;
        for (const id of this._posIds ?? [])
            this._settings.disconnect(id);
        this._posIds = [];
        this._poller?.destroy();
        this._poller = null;
        this._widget?.destroy();
        this._widget = null;
        this._settings = null;
    }

    /** Keep the widget above wallpaper / desktop-icon windows, below apps. */
    _restack() {
        const w = this._widget;
        if (!w || w.get_parent() !== global.window_group)
            return;
        const desktops = global.get_window_actors().filter(a =>
            a.meta_window?.get_window_type() === Meta.WindowType.DESKTOP);
        const sibling = desktops.length
            ? desktops[desktops.length - 1]
            : Main.layoutManager._backgroundGroup;
        if (sibling?.get_parent() === global.window_group)
            global.window_group.set_child_above_sibling(w, sibling);
        else
            global.window_group.set_child_below_sibling(w, null);
    }

    _place() {
        const w = this._widget;
        if (!w)
            return;
        let x = this._settings.get_int('pos-x');
        let y = this._settings.get_int('pos-y');
        const wa = Main.layoutManager.getWorkAreaForMonitor(Main.layoutManager.primaryIndex);
        const [width] = w.get_preferred_width(-1);
        const ww = Math.max(width, w.width);
        if (x < 0 || y < 0) {
            x = wa.x + wa.width - ww - 48;
            y = wa.y + 48;
        }
        // Keep it reachable if monitors changed.
        const inside = Main.layoutManager.monitors.some(m =>
            x + 40 > m.x && x < m.x + m.width - 40 && y >= m.y - 10 && y < m.y + m.height - 40);
        if (!inside) {
            x = wa.x + wa.width - ww - 48;
            y = wa.y + 48;
        }
        w.set_position(Math.round(x), Math.round(y));
    }
}
