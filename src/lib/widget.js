// Desktop widget UI: glass panel with GitLab pipeline cards.
// Design: "Frost Cards" — brand-colored stage chain, connector lines that
// travel left→right, carousel for long pipelines. No fade/opacity animations.
import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import Gio from 'gi://Gio';
import GObject from 'gi://GObject';
import Graphene from 'gi://Graphene';
import Pango from 'gi://Pango';
import Shell from 'gi://Shell';
import St from 'gi://St';
import Cairo from 'cairo';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {RoundedMaskEffect} from './effects.js';

const LINE_MS = 1200;
const SCROLL_MS = 700;
const VISIBLE_PIPELINES = 5;
const STAGE_TOP = 16;

// ---------------------------------------------------------------- helpers

function parseHex(hex, fallback = [1, 1, 1]) {
    let h = String(hex || '').trim().replace('#', '');
    if (h.length === 3)
        h = h.split('').map(c => c + c).join('');
    if (!/^[0-9a-fA-F]{6}$/.test(h))
        return fallback;
    const n = parseInt(h, 16);
    return [(n >> 16 & 255) / 255, (n >> 8 & 255) / 255, (n & 255) / 255];
}

function rgba(hex, a) {
    const [r, g, b] = parseHex(hex);
    return `rgba(${Math.round(r * 255)},${Math.round(g * 255)},${Math.round(b * 255)},${a})`;
}

function fmtDuration(sec) {
    sec = Math.max(0, Math.floor(sec));
    const h = Math.floor(sec / 3600);
    const m = Math.floor(sec % 3600 / 60);
    const s = String(sec % 60).padStart(2, '0');
    return h ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`;
}

const STATUS_LABEL = {
    running: 'running', pending: 'pending', created: 'created',
    waiting_for_resource: 'waiting', preparing: 'preparing', scheduled: 'scheduled',
    success: 'passed', failed: 'failed', canceled: 'canceled', skipped: 'skipped',
    manual: 'manual', canceling: 'canceling',
};

/** Read every visual setting into one plain object. */
export function readTheme(settings) {
    const sf = St.ThemeContext.get_for_stage(global.stage).scale_factor;
    return {
        sf,
        a: settings.get_string('brand-a'),
        b: settings.get_string('brand-b'),
        c: settings.get_string('brand-c'),
        fail: settings.get_string('fail-color'),
        ok: settings.get_string('ok-color'),
        text: settings.get_string('text-color'),
        tint: settings.get_string('tint-color'),
        tintOpacity: settings.get_double('tint-opacity'),
        cardOpacity: settings.get_double('card-opacity'),
        blur: settings.get_int('blur-radius'),
        brightness: settings.get_double('blur-brightness'),
        radius: settings.get_int('corner-radius'),
        width: settings.get_int('widget-width'),
        visible: settings.get_int('visible-stages'),
        anim: settings.get_boolean('animations'),
    };
}

function stopLoop(actor) {
    actor.remove_all_transitions();
    actor.set({scale_x: 1, scale_y: 1, rotation_angle_z: 0});
}

// ---------------------------------------------------------------- stage node

const StageNode = GObject.registerClass(
class StageNode extends St.Widget {
    _init(theme) {
        const S = 24 * theme.sf;
        super._init({width: S, height: S, layout_manager: new Clutter.FixedLayout()});
        this._S = S;
        this._theme = theme;
        this._status = 'pending';
        this._progress = 0;
        this._shown = 0;
        this._animId = 0;

        this._glow = new St.Widget({width: S, height: S, visible: false});
        this._halo = new St.Widget({width: S, height: S, visible: false, pivot_point: new Graphene.Point({x: 0.5, y: 0.5})});
        this._ring = new St.DrawingArea({width: S, height: S});
        this._ring.connect('repaint', a => this._drawRing(a));
        this._spinner = new St.DrawingArea({width: S, height: S, visible: false, pivot_point: new Graphene.Point({x: 0.5, y: 0.5})});
        this._spinner.connect('repaint', a => this._drawSpinner(a));
        const D = 6 * theme.sf;
        this._dot = new St.Widget({width: D, height: D, x: (S - D) / 2, y: (S - D) / 2, visible: false, pivot_point: new Graphene.Point({x: 0.5, y: 0.5})});
        for (const c of [this._glow, this._halo, this._ring, this._spinner, this._dot])
            this.add_child(c);
        this.setTheme(theme);
        this.connect('destroy', () => this._stopProgressAnim());
    }

    setTheme(theme) {
        this._theme = theme;
        this._glow.style = `border-radius: 12px; background-color: ${rgba(theme.b, 0.35)}; box-shadow: 0 0 14px ${rgba(theme.b, 0.9)};`;
        this._halo.style = `border-radius: 12px; border: 1.5px solid ${rgba(theme.c, 0.85)};`;
        this._dot.style = `border-radius: 3px; background-color: ${theme.c};`;
        this._ring.queue_repaint();
        this._spinner.queue_repaint();
        this._syncLoops();
    }

    setState(status, progress, animate) {
        const changed = status !== this._status;
        this._status = status;
        this._progress = progress;
        if (!animate || !this._theme.anim) {
            this._stopProgressAnim();
            this._shown = progress;
        } else {
            this._startProgressAnim();
        }
        if (changed)
            this._syncLoops();
        this._ring.queue_repaint();
    }

    _startProgressAnim() {
        if (this._animId)
            return;
        const from = this._shown;
        const t0 = GLib.get_monotonic_time();
        this._animId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 16, () => {
            const k = Math.min(1, (GLib.get_monotonic_time() - t0) / 500000);
            const e = 1 - Math.pow(1 - k, 3);
            this._shown = from + (this._progress - from) * e;
            this._ring.queue_repaint();
            if (k >= 1) {
                this._animId = 0;
                return GLib.SOURCE_REMOVE;
            }
            return GLib.SOURCE_CONTINUE;
        });
    }

    _stopProgressAnim() {
        if (this._animId)
            GLib.source_remove(this._animId);
        this._animId = 0;
    }

    _syncLoops() {
        const run = this._status === 'running';
        for (const a of [this._glow, this._halo, this._spinner, this._dot]) {
            stopLoop(a);
            a.visible = run;
        }
        if (!run || !this._theme.anim)
            return;
        // Only scale / rotation — no opacity fades anywhere.
        this._halo.ease({
            scale_x: 1.45, scale_y: 1.45, duration: 900,
            mode: Clutter.AnimationMode.EASE_IN_OUT_SINE, repeatCount: -1, autoReverse: true,
        });
        this._dot.ease({
            scale_x: 1.6, scale_y: 1.6, duration: 800,
            mode: Clutter.AnimationMode.EASE_IN_OUT_SINE, repeatCount: -1, autoReverse: true,
        });
        this._spinner.ease({
            rotation_angle_z: 360, duration: 1200,
            mode: Clutter.AnimationMode.LINEAR, repeatCount: -1,
        });
    }

    _drawRing(area) {
        const cr = area.get_context();
        const [w, h] = area.get_surface_size();
        const t = this._theme;
        const r = w / 2;
        const inner = r * 0.75;
        const [ar, ag, ab] = parseHex(t.a);
        const [br, bg, bb] = parseHex(t.b);
        const [cr_, cg, cb] = parseHex(t.c);
        const [fr, fg, fb] = parseHex(t.fail);
        const dark = () => {
            cr.setSourceRGBA(0.106, 0.122, 0.227, 1);
            cr.arc(r, r, inner, 0, 2 * Math.PI);
            cr.fill();
        };
        cr.setLineCap(Cairo.LineCap.ROUND);
        cr.setLineJoin(Cairo.LineJoin.ROUND);

        switch (this._status) {
        case 'success': {
            const g = new Cairo.LinearGradient(0, 0, w, h);
            g.addColorStopRGBA(0, ar, ag, ab, 1);
            g.addColorStopRGBA(0.55, br, bg, bb, 1);
            g.addColorStopRGBA(1, cr_, cg, cb, 1);
            cr.setSource(g);
            cr.arc(r, r, r, 0, 2 * Math.PI);
            cr.fill();
            cr.setSourceRGBA(1, 1, 1, 1);
            cr.setLineWidth(w * 0.11);
            cr.moveTo(w * 0.3, h * 0.52);
            cr.lineTo(w * 0.44, h * 0.66);
            cr.lineTo(w * 0.71, h * 0.37);
            cr.stroke();
            break;
        }
        case 'failed':
            cr.setSourceRGBA(fr, fg, fb, 1);
            cr.arc(r, r, r, 0, 2 * Math.PI);
            cr.fill();
            dark();
            cr.setSourceRGBA(fr, fg, fb, 1);
            cr.setLineWidth(w * 0.1);
            cr.moveTo(w * 0.38, h * 0.38);
            cr.lineTo(w * 0.62, h * 0.62);
            cr.moveTo(w * 0.62, h * 0.38);
            cr.lineTo(w * 0.38, h * 0.62);
            cr.stroke();
            break;
        case 'running': {
            cr.setSourceRGBA(1, 1, 1, 0.16);
            cr.arc(r, r, r, 0, 2 * Math.PI);
            cr.fill();
            const p = Math.max(0.04, Math.min(1, this._shown));
            const g = new Cairo.LinearGradient(0, 0, w, h);
            g.addColorStopRGBA(0, br, bg, bb, 1);
            g.addColorStopRGBA(1, cr_, cg, cb, 1);
            cr.setSource(g);
            cr.moveTo(r, r);
            cr.arc(r, r, r, -Math.PI / 2, -Math.PI / 2 + 2 * Math.PI * p);
            cr.closePath();
            cr.fill();
            dark();
            break;
        }
        case 'canceled':
            cr.setSourceRGBA(1, 1, 1, 0.3);
            cr.arc(r, r, r, 0, 2 * Math.PI);
            cr.fill();
            dark();
            cr.setSourceRGBA(1, 1, 1, 0.55);
            cr.setLineWidth(w * 0.09);
            cr.moveTo(w * 0.36, h * 0.64);
            cr.lineTo(w * 0.64, h * 0.36);
            cr.stroke();
            break;
        case 'manual':
            cr.setSourceRGBA(1, 1, 1, 0.22);
            cr.arc(r, r, r, 0, 2 * Math.PI);
            cr.fill();
            dark();
            cr.setSourceRGBA(1, 1, 1, 0.6);
            cr.moveTo(w * 0.42, h * 0.36);
            cr.lineTo(w * 0.64, h * 0.5);
            cr.lineTo(w * 0.42, h * 0.64);
            cr.closePath();
            cr.fill();
            break;
        default: // pending / created / skipped
            cr.setSourceRGBA(1, 1, 1, this._status === 'skipped' ? 0.1 : 0.18);
            cr.arc(r, r, r, 0, 2 * Math.PI);
            cr.fill();
            dark();
        }
        cr.$dispose();
    }

    _drawSpinner(area) {
        const cr = area.get_context();
        const [w] = area.get_surface_size();
        const [cr_, cg, cb] = parseHex(this._theme.c);
        const r = w / 2;
        cr.setLineCap(Cairo.LineCap.ROUND);
        cr.setLineWidth(w * 0.08);
        cr.setSourceRGBA(cr_, cg, cb, 1);
        cr.arc(r, r, r - w * 0.04, -Math.PI / 2, -Math.PI / 2 + Math.PI / 2.6);
        cr.stroke();
        cr.$dispose();
    }
});

// ---------------------------------------------------------------- connector

const Connector = GObject.registerClass(
class Connector extends St.Widget {
    _init(theme, width) {
        const H = Math.max(2, Math.round(3 * theme.sf));
        super._init({width, height: H, layout_manager: new Clutter.FixedLayout()});
        this._W = width;
        this._H = H;
        this._value = 0;
        this._track = new St.Widget({width, height: H});
        this._fill = new St.Widget({width: 0, height: H, visible: false});
        const SP = Math.round(5 * theme.sf);
        this._spark = new St.Widget({width: SP, height: SP, y: (H - SP) / 2, visible: false});
        this._SP = SP;
        this.add_child(this._track);
        this.add_child(this._fill);
        this.add_child(this._spark);
        this._fill.connect('notify::width', () => {
            this._spark.x = Math.max(0, this._fill.width - SP / 2 - 1);
        });
        this.setTheme(theme);
    }

    setTheme(theme) {
        const R = 1.5;
        this._track.style = `border-radius: ${R}px; background-color: rgba(255,255,255,0.16);`;
        this._fill.style = `border-radius: ${R}px; background-gradient-direction: horizontal; background-gradient-start: ${theme.b}; background-gradient-end: ${theme.c};`;
        this._spark.style = `border-radius: 2.5px; background-color: #fff3e0; box-shadow: 0 0 8px 2px ${theme.c};`;
    }

    setFilled(filled, animate) {
        const v = filled ? 1 : 0;
        if (v === this._value && !this._fill.get_transition('width'))
            return;
        this._value = v;
        const target = Math.round(this._W * v);
        this._fill.remove_all_transitions();
        if (!animate) {
            this._fill.width = target;
            this._fill.visible = target > 0;
            this._spark.visible = false;
            return;
        }
        this._fill.visible = true;
        this._spark.visible = v === 1;
        this._fill.ease({
            width: target,
            duration: LINE_MS,
            mode: Clutter.AnimationMode.EASE_IN_OUT_CUBIC,
            onStopped: () => {
                this._spark.visible = false;
                this._fill.visible = this._fill.width > 0;
            },
        });
    }
});

// ---------------------------------------------------------------- stage chain

const StageChain = GObject.registerClass(
class StageChain extends St.BoxLayout {
    _init(theme, innerWidth) {
        super._init({style_class: 'gpw-chain', x_expand: true});
        this._theme = theme;
        this._innerWidth = innerWidth;
        this._names = '';
        this._slots = [];
        this._statuses = [];
        this._cur = -1;
        this._first = 0;
        this._pending = new Map();

        const mkBtn = (icon, label, dir) => {
            const b = new St.Button({
                style_class: 'gpw-nav',
                accessible_name: label,
                child: new St.Icon({icon_name: icon, icon_size: 14}),
                y_align: Clutter.ActorAlign.START,
                visible: false,
            });
            b.connect('clicked', () => this._nudge(dir));
            return b;
        };
        this._prev = mkBtn('go-previous-symbolic', 'Предыдущие этапы', -1);
        this._next = mkBtn('go-next-symbolic', 'Следующие этапы', 1);
        this._viewport = new St.Widget({
            clip_to_allocation: true,
            reactive: true,
            layout_manager: new Clutter.FixedLayout(),
        });
        this._track = new St.Widget({layout_manager: new Clutter.FixedLayout()});
        this._viewport.add_child(this._track);
        this.add_child(this._prev);
        this.add_child(this._viewport);
        this.add_child(this._next);

        const discrete = new Clutter.ScrollController({
            flags: Clutter.ScrollControllerFlags.DISCRETE |
                Clutter.ScrollControllerFlags.SCROLL_HORIZONTAL,
        });
        discrete.connect('scroll', (_c, _sp, _src, dx) => {
            if (!this._scroll || !dx)
                return Clutter.EVENT_PROPAGATE;
            this._nudge(dx > 0 ? 1 : -1);
            return Clutter.EVENT_STOP;
        });
        this._viewport.add_action(discrete);
        this._acc = 0;
        const smooth = new Clutter.ScrollController({
            flags: Clutter.ScrollControllerFlags.SCROLL_HORIZONTAL |
                Clutter.ScrollControllerFlags.PHYSICAL_DIRECTION,
        });
        smooth.connect('scroll', (_c, _sp, _src, dx) => {
            if (!this._scroll || !dx)
                return Clutter.EVENT_PROPAGATE;
            this._acc += dx;
            if (Math.abs(this._acc) >= 1) {
                this._nudge(this._acc > 0 ? 1 : -1);
                this._acc = 0;
            }
            return Clutter.EVENT_STOP;
        });
        this._viewport.add_action(smooth);

        this.connect('destroy', () => this._clearPending());
    }

    get _scroll() {
        return this._slots.length > this._theme.visible;
    }

    _geometry() {
        const sf = this._theme.sf;
        const n = Math.max(1, this._slots.length || 1);
        const nav = this._prev.get_preferred_width(-1)[1] + this.get_theme_node().get_length('spacing');
        const viewW = this._scroll ? this._innerWidth - 2 * nav : this._innerWidth;
        const slotW = this._scroll ? viewW / this._theme.visible : viewW / n;
        return {viewW, slotW, H: (48 + STAGE_TOP) * sf};
    }

    setTheme(theme, innerWidth) {
        this._theme = theme;
        this._innerWidth = innerWidth;
        this._names = ''; // force rebuild with new geometry/colors
    }

    _clearPending() {
        for (const id of this._pending.values())
            GLib.source_remove(id);
        this._pending.clear();
    }

    _rebuild(stages) {
        this._clearPending();
        this._track.destroy_all_children();
        this._slots = stages.map(() => null);
        const {viewW, slotW, H} = this._geometry();
        const sf = this._theme.sf;
        this._viewport.set_size(viewW, H);
        this._prev.visible = this._next.visible = this._scroll;
        this._track.set_size(slotW * stages.length, H);
        this._track.x = 0;

        this._slots = stages.map((st, i) => {
            const slot = new St.Widget({x: i * slotW, y: 0, width: slotW, height: H, layout_manager: new Clutter.FixedLayout()});
            let connector = null;
            const cw = slotW - 30 * sf;
            if (i < stages.length - 1 && cw > 0) {
                connector = new Connector(this._theme, cw);
                connector.set_position(slotW / 2 + 15 * sf, (11 + STAGE_TOP) * sf);
                slot.add_child(connector);
            }
            const node = new StageNode(this._theme);
            node.set_position(slotW / 2 - 12 * sf, STAGE_TOP * sf);
            slot.add_child(node);
            const label = new St.Label({
                style_class: 'gpw-stage-label',
                text: st.name,
                x_align: Clutter.ActorAlign.CENTER,
            });
            label.clutter_text.ellipsize = Pango.EllipsizeMode.END;
            slot.add_child(new St.Bin({
                x: 2 * sf,
                y: (30 + STAGE_TOP) * sf,
                width: slotW - 4 * sf,
                child: label,
            }));
            this._track.add_child(slot);
            return {slot, node, label, connector};
        });
        this._statuses = stages.map(() => null);
        this._names = stages.map(s => s.name).join('\u0001');
    }

    _applyStage(i, st, animate) {
        const s = this._slots[i];
        if (!s)
            return;
        s.node.setState(st.status, st.status === 'success' ? 1 : st.progress, animate);
        const t = this._theme;
        const color = st.status === 'running' ? t.c
            : ['pending', 'created', 'skipped', 'manual'].includes(st.status) ? rgba(t.text, 0.6) : t.text;
        s.label.style = `color: ${color}; font-weight: ${st.status === 'running' ? 'bold' : 'normal'};`;
    }

    update(stages, animate) {
        const names = stages.map(s => s.name).join('\u0001');
        const rebuilt = names !== this._names;
        if (rebuilt)
            this._rebuild(stages);
        const anim = animate && !rebuilt && this._theme.anim;

        // Stage whose connector just completed -> the next node lights up only
        // after the line has travelled to it.
        const delayed = new Set();
        stages.forEach((st, i) => {
            const prev = this._statuses[i];
            const nowDone = st.status === 'success';
            if (this._slots[i].connector) {
                const justDone = anim && nowDone && prev !== null && prev !== 'success';
                this._slots[i].connector.setFilled(nowDone, justDone);
                if (justDone)
                    delayed.add(i + 1);
            }
        });
        stages.forEach((st, i) => {
            if (this._pending.has(i)) {
                GLib.source_remove(this._pending.get(i));
                this._pending.delete(i);
            }
            if (delayed.has(i) && this._statuses[i] !== st.status) {
                const id = GLib.timeout_add(GLib.PRIORITY_DEFAULT, LINE_MS, () => {
                    this._pending.delete(i);
                    this._applyStage(i, st, true);
                    return GLib.SOURCE_REMOVE;
                });
                this._pending.set(i, id);
            } else {
                this._applyStage(i, st, anim);
            }
            this._statuses[i] = st.status;
        });

        let cur = stages.findIndex(s => s.status !== 'success' && s.status !== 'skipped');
        if (cur < 0)
            cur = stages.length - 1;
        if (rebuilt || cur !== this._cur) {
            this._cur = cur;
            this._scrollTo(cur - Math.floor(this._theme.visible / 2), anim, delayed.size > 0);
        }
    }

    _nudge(dir) {
        if (!this._scroll)
            return;
        this._scrollTo(this._first + dir, this._theme.anim, false);
    }

    _scrollTo(first, animate, afterLine) {
        const last = Math.max(0, this._slots.length - this._theme.visible);
        this._first = Math.max(0, Math.min(first, last));
        this._prev.reactive = this._prev.can_focus = this._first > 0;
        this._next.reactive = this._next.can_focus = this._first < last;
        this._prev.opacity = this._prev.reactive ? 255 : 100;
        this._next.opacity = this._next.reactive ? 255 : 100;

        const {slotW} = this._geometry();
        const x = -this._first * slotW;
        if (!animate) {
            this._track.remove_all_transitions();
            this._track.x = x;
            return;
        }
        this._track.ease({
            x,
            delay: afterLine ? LINE_MS * 0.5 : 0,
            duration: SCROLL_MS,
            mode: Clutter.AnimationMode.EASE_IN_OUT_CUBIC,
        });
    }
});

// ---------------------------------------------------------------- card

const PipelineCard = GObject.registerClass(
class PipelineCard extends St.BoxLayout {
    _init(theme, innerWidth, iconsDir) {
        super._init({style_class: 'gpw-card', orientation: Clutter.Orientation.VERTICAL, x_expand: true});
        this._theme = theme;
        this._pl = null;

        this._head = new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL, reactive: true, track_hover: true, style_class: 'gpw-card-head'});
        const click = new Clutter.ClickGesture();
        click.connect('recognize', () => this._open());
        this._head.add_action(click);

        const row1 = new St.BoxLayout({style_class: 'gpw-row'});
        this._title = new St.Label({style_class: 'gpw-title', x_expand: true, y_align: Clutter.ActorAlign.CENTER});
        this._title.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        this._host = new St.Label({style_class: 'gpw-chip', y_align: Clutter.ActorAlign.CENTER});
        this._status = new St.Label({style_class: 'gpw-chip gpw-status', y_align: Clutter.ActorAlign.CENTER});
        row1.add_child(this._title);
        row1.add_child(this._host);
        row1.add_child(this._status);

        const row2 = new St.BoxLayout({style_class: 'gpw-row gpw-meta'});
        const branchIcon = new St.Icon({
            gicon: Gio.FileIcon.new(iconsDir.get_child('branch-symbolic.svg')),
            icon_size: 13,
            style_class: 'gpw-meta-icon',
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._ref = new St.Label({style_class: 'gpw-meta-text', y_align: Clutter.ActorAlign.CENTER});
        this._ref.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        this._sha = new St.Label({style_class: 'gpw-meta-text gpw-mono', y_align: Clutter.ActorAlign.CENTER});
        const spacer = new St.Widget({x_expand: true});
        this._time = new St.Label({style_class: 'gpw-meta-text gpw-mono', y_align: Clutter.ActorAlign.CENTER});
        row2.add_child(branchIcon);
        row2.add_child(this._ref);
        row2.add_child(this._sha);
        row2.add_child(spacer);
        row2.add_child(this._time);

        this._head.add_child(row1);
        this._head.add_child(row2);
        this.add_child(this._head);

        this._chain = new StageChain(theme, innerWidth);
        this.add_child(this._chain);
        this.setTheme(theme, innerWidth);
    }

    setTheme(theme, innerWidth) {
        this._theme = theme;
        this.style = `background-color: ${rgba(theme.tint, theme.cardOpacity)}; color: ${theme.text};`;
        this._chain.setTheme(theme, innerWidth);
        if (this._pl)
            this.update(this._pl, false);
    }

    _open() {
        if (!this._pl?.webUrl)
            return;
        try {
            Gio.AppInfo.launch_default_for_uri(this._pl.webUrl, global.create_app_launch_context(0, -1));
        } catch (e) {
            console.error(`[gitlab-pipeline-widget] cannot open ${this._pl.webUrl}: ${e}`);
        }
    }

    update(pl, animate) {
        this._pl = pl;
        const t = this._theme;
        this._title.text = pl.project;
        this._host.text = pl.hostLabel;
        const label = STATUS_LABEL[pl.status] ?? pl.status;
        const col = pl.status === 'success' ? t.ok
            : pl.status === 'failed' ? t.fail
                : pl.status === 'running' ? t.c : rgba(t.text, 0.8);
        this._status.text = label;
        this._status.style = `color: ${col}; background-color: ${rgba(col.startsWith('rgba') ? t.text : col, 0.2)};`;
        this._ref.text = pl.ref;
        this._sha.text = pl.sha;
        this._chain.update(pl.stages, animate);
        this.tick();
    }

    tick() {
        const pl = this._pl;
        if (!pl)
            return;
        const n = pl.stages.length;
        let cur = pl.stages.findIndex(s => s.status !== 'success' && s.status !== 'skipped');
        if (cur < 0)
            cur = n - 1;
        let secs = 0;
        if (pl.startedAt)
            secs = (Date.now() - pl.startedAt) / 1000;
        this._time.text = `${Math.min(cur + 1, n)}/${n} · ${fmtDuration(secs)}`;
    }
});

// ---------------------------------------------------------------- widget

const PipelineScrollView = GObject.registerClass(
class PipelineScrollView extends St.ScrollView {
    vfunc_get_preferred_height(forWidth) {
        const [min, natural] = super.vfunc_get_preferred_height(forWidth);
        const list = this.get_child();
        if (!list || list.get_n_children() <= VISIBLE_PIPELINES)
            return [min, natural];

        const theme = this.get_theme_node();
        const listTheme = list.get_theme_node();
        const cardWidth = listTheme.adjust_for_width(theme.adjust_for_width(forWidth));
        let height = (VISIBLE_PIPELINES - 1) * listTheme.get_length('spacing');
        for (const card of list.get_children().slice(0, VISIBLE_PIPELINES))
            height += card.get_preferred_height(cardWidth)[1];
        [, height] = listTheme.adjust_preferred_height(height, height);
        [, height] = theme.adjust_preferred_height(height, height);
        return [Math.min(min, height), height];
    }
});

export const PipelineWidget = GObject.registerClass({
    Signals: {'refresh-requested': {}},
}, class PipelineWidget extends St.Widget {
    _init(extension) {
        super._init({
            style_class: 'gpw-root',
            layout_manager: new Clutter.BinLayout(),
            reactive: true,
        });
        this._ext = extension;
        this._settings = extension.getSettings();
        this._iconsDir = extension.dir.get_child('icons');
        this._cards = new Map();
        this._state = null;
        this._theme = readTheme(this._settings);

        // Layer 1: blurred wallpaper clipped to rounded rect.
        // Zero preferred size: the wallpaper clone inside is monitor-sized and
        // must not inflate the widget; BinLayout still stretches it (FILL).
        this._glass = new St.Widget({
            clip_to_allocation: true, x_expand: true, y_expand: true,
            min_width: 0, min_height: 0, natural_width: 0, natural_height: 0,
            layout_manager: new Clutter.FixedLayout(),
        });
        this.add_child(this._glass);
        this._clone = null;
        this._blur = null;
        this._mask = null;
        try {
            this._blur = new Shell.BlurEffect({mode: Shell.BlurMode.ACTOR});
            this._glass.add_effect_with_name('gpw-blur', this._blur);
        } catch (e) {
            console.warn(`[gitlab-pipeline-widget] blur unavailable: ${e}`);
        }
        try {
            this._mask = new RoundedMaskEffect();
            this._glass.add_effect_with_name('gpw-mask', this._mask);
        } catch (e) {
            console.warn(`[gitlab-pipeline-widget] rounded mask unavailable: ${e}`);
        }

        // Layer 2: tint + border + shadow.
        this._tint = new St.Widget({x_expand: true, y_expand: true, natural_width: 0, natural_height: 0});
        this.add_child(this._tint);

        // Layer 3: content.
        this._content = new St.BoxLayout({style_class: 'gpw-content', orientation: Clutter.Orientation.VERTICAL, x_expand: true});
        this.add_child(this._content);

        this._header = new St.BoxLayout({style_class: 'gpw-header', reactive: true});
        const logoBin = new St.Bin({
            style_class: 'gpw-logo',
            child: new St.Icon({gicon: Gio.FileIcon.new(this._iconsDir.get_child('gitlab.svg')), icon_size: 22}),
            y_align: Clutter.ActorAlign.CENTER,
        });
        const titles = new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL, x_expand: true, y_align: Clutter.ActorAlign.CENTER});
        this._headTitle = new St.Label({style_class: 'gpw-head-title', text: 'GitLab Pipelines'});
        this._headSub = new St.Label({style_class: 'gpw-head-sub', text: 'загрузка…'});
        titles.add_child(this._headTitle);
        titles.add_child(this._headSub);
        this._live = new St.Widget({style_class: 'gpw-live', y_align: Clutter.ActorAlign.CENTER});
        this._refreshBtn = new St.Button({
            style_class: 'gpw-icon-btn',
            accessible_name: 'Обновить',
            child: new St.Icon({icon_name: 'view-refresh-symbolic', icon_size: 14}),
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._refreshBtn.connect('clicked', () => this.emit('refresh-requested'));
        this._prefsBtn = new St.Button({
            style_class: 'gpw-icon-btn',
            accessible_name: 'Настройки',
            child: new St.Icon({icon_name: 'emblem-system-symbolic', icon_size: 14}),
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._prefsBtn.connect('clicked', () => this._ext.openPreferences());
        this._header.add_child(logoBin);
        this._header.add_child(titles);
        this._header.add_child(this._live);
        this._header.add_child(this._refreshBtn);
        this._header.add_child(this._prefsBtn);
        this._content.add_child(this._header);

        this._list = new St.BoxLayout({style_class: 'gpw-list', orientation: Clutter.Orientation.VERTICAL, x_expand: true});
        this._scroll = new PipelineScrollView({
            style_class: 'gpw-scroll',
            x_expand: true,
            min_height: 0,
            visible: false,
            overlay_scrollbars: true,
            hscrollbar_policy: St.PolicyType.NEVER,
            vscrollbar_policy: St.PolicyType.AUTOMATIC,
        });
        this._scroll.set_child(this._list);
        this._content.add_child(this._scroll);
        this._footer = new St.Label({style_class: 'gpw-footer', visible: false});
        this._footer.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        this._content.add_child(this._footer);

        // Drag by header.
        this._pan = new Clutter.PanGesture();
        this._pan.connect('recognize', () => {
            if (this._settings.get_boolean('lock-position')) {
                this._pan.cancel();
                return;
            }
            this._dragFrom = [this.x, this.y];
        });
        this._pan.connect('pan-update', () => {
            if (!this._dragFrom)
                return;
            const b = this._pan.get_begin_centroid_abs();
            const c = this._pan.get_centroid_abs();
            this.set_position(Math.round(this._dragFrom[0] + c.x - b.x), Math.round(this._dragFrom[1] + c.y - b.y));
        });
        this._pan.connect('end', () => {
            if (!this._dragFrom)
                return;
            this._dragFrom = null;
            const settings = extension.getSettings();
            settings.delay();
            settings.set_int('pos-x', Math.round(this.x));
            settings.set_int('pos-y', Math.round(this.y));
            settings.apply();
        });
        this._pan.connect('cancel', () => {
            if (!this._dragFrom)
                return;
            const [x, y] = this._dragFrom;
            this._dragFrom = null;
            this.set_position(x, y);
        });
        this._header.add_action(this._pan);

        this.connect('notify::allocation', () => this._syncGlass());
        this.connect('notify::x', () => this._syncGlass());
        this.connect('notify::y', () => this._syncGlass());

        this._settingsId = this._settings.connect('changed', (_s, key) => {
            if (['pos-x', 'pos-y', 'lock-position', 'refresh-interval', 'discovery-interval',
                'max-projects', 'only-mine', 'excluded-hosts',
                'project-filter', 'glab-path', 'max-pipelines'].includes(key))
                return;
            this._applyTheme();
        });

        this._tickId = GLib.timeout_add_seconds(GLib.PRIORITY_LOW, 1, () => {
            for (const c of this._cards.values())
                c.tick();
            return GLib.SOURCE_CONTINUE;
        });

        this.connect('destroy', () => this._onDestroy());
        this._applyTheme();
    }

    _onDestroy() {
        if (this._tickId)
            GLib.source_remove(this._tickId);
        this._tickId = 0;
        if (this._settingsId)
            this._settings.disconnect(this._settingsId);
        this._settingsId = 0;
    }

    get _innerWidth() {
        const t = this._theme;
        // widget width - content padding (2*20) - card padding (2*16) - borders
        return (t.width - 40 - 32 - 2) * t.sf;
    }

    _applyTheme() {
        const t = this._theme = readTheme(this._settings);
        this.width = t.width * t.sf;
        const R = t.radius;
        this._tint.style = `border-radius: ${R}px; background-color: ${rgba(t.tint, t.tintOpacity)}; ` +
            `border: 1px solid rgba(255,255,255,0.22); box-shadow: 0 20px 50px rgba(5,8,30,0.45);`;
        this._content.style = `color: ${t.text};`;
        this._live.style = `background-color: ${t.b};`;
        if (this._blur) {
            this._blur.radius = t.blur * t.sf;
            this._blur.brightness = t.brightness;
            this._blur.enabled = t.blur > 0;
        }
        for (const c of this._cards.values())
            c.setTheme(t, this._innerWidth);
        this._syncGlass();
        if (this._state)
            this.setState(this._state, false);
    }

    /** Find the wallpaper actor of the monitor the widget is on. */
    _backgroundActor() {
        const lm = Main.layoutManager;
        const [cx, cy] = [this.x + this.width / 2, this.y + 20];
        let idx = lm.primaryIndex;
        lm.monitors.forEach((m, i) => {
            if (cx >= m.x && cx < m.x + m.width && cy >= m.y && cy < m.y + m.height)
                idx = i;
        });
        const mgr = lm._bgManagers?.[idx];
        return {actor: mgr?.backgroundActor ?? null, monitor: lm.monitors[idx]};
    }

    _syncGlass() {
        const {actor, monitor} = this._backgroundActor();
        if (actor && (!this._clone || this._clone.source !== actor)) {
            this._clone?.destroy();
            this._clone = new Clutter.Clone({source: actor});
            this._glass.add_child(this._clone);
        }
        if (this._clone && monitor)
            this._clone.set_position(monitor.x - this.x, monitor.y - this.y);
        const [w, h] = this.get_size();
        this._mask?.setGeometry(w, h, this._theme.radius * this._theme.sf);
    }

    /** Re-sync the wallpaper clone (background replaced, monitors changed). */
    refreshBackground() {
        this._clone?.destroy();
        this._clone = null;
        this._syncGlass();
    }

    /** Cheap check: recreate the clone only if the wallpaper actor changed. */
    refreshBackgroundIfNeeded() {
        this._syncGlass();
    }

    setState(state, animate = true) {
        this._state = state;
        const t = this._theme;
        const live = state.running > 0;
        this._live.style = `background-color: ${live ? t.b : rgba(t.text, 0.35)};`;
        this._headSub.text = `${state.running} в работе · ${state.hosts} ${plural(state.hosts, 'профиль', 'профиля', 'профилей')} glab`;

        const keys = new Set(state.pipelines.map(p => p.key));
        for (const [key, card] of this._cards) {
            if (!keys.has(key)) {
                card.destroy();
                this._cards.delete(key);
            }
        }
        state.pipelines.forEach((pl, i) => {
            let card = this._cards.get(pl.key);
            const isNew = !card;
            if (isNew) {
                card = new PipelineCard(t, this._innerWidth, this._iconsDir);
                this._cards.set(pl.key, card);
                this._list.insert_child_at_index(card, i);
            } else if (this._list.get_child_at_index(i) !== card) {
                this._list.set_child_at_index(card, i);
            }
            card.update(pl, animate && !isNew);
        });
        this._scroll.visible = this._cards.size > 0;

        const lines = [];
        if (state.pipelines.length === 0)
            lines.push('Нет активных пайплайнов');
        for (const e of state.errors)
            lines.push(`${e.host}: ${e.message}`);
        this._footer.text = lines.join(' · ');
        this._footer.visible = lines.length > 0;
    }
});

function plural(n, one, few, many) {
    const m10 = n % 10, m100 = n % 100;
    if (m10 === 1 && m100 !== 11)
        return one;
    if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14))
        return few;
    return many;
}
