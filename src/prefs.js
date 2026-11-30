import Adw from 'gi://Adw';
import Gdk from 'gi://Gdk';
import Gio from 'gi://Gio';
import Gtk from 'gi://Gtk';

import {ExtensionPreferences} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

import {listGlabHosts} from './lib/glab.js';

const PRESETS = {
    'GitLab': {
        'brand-a': '#E24329', 'brand-b': '#FC6D26', 'brand-c': '#FCA326',
        'fail-color': '#ff5c7a', 'ok-color': '#5eead4', 'text-color': '#f4f6ff',
        'tint-color': '#ffffff', 'tint-opacity': 0.12,
    },
    'GitLab Purple': {
        'brand-a': '#5B36C4', 'brand-b': '#7759C2', 'brand-c': '#A989F5',
        'fail-color': '#ff6b81', 'ok-color': '#6ee7b7', 'text-color': '#f4f2ff',
        'tint-color': '#d9ccff', 'tint-opacity': 0.12,
    },
    'Nord': {
        'brand-a': '#5E81AC', 'brand-b': '#81A1C1', 'brand-c': '#88C0D0',
        'fail-color': '#BF616A', 'ok-color': '#A3BE8C', 'text-color': '#ECEFF4',
        'tint-color': '#2E3440', 'tint-opacity': 0.35,
    },
    'Catppuccin Mocha': {
        'brand-a': '#f38ba8', 'brand-b': '#fab387', 'brand-c': '#f9e2af',
        'fail-color': '#f38ba8', 'ok-color': '#a6e3a1', 'text-color': '#cdd6f4',
        'tint-color': '#1e1e2e', 'tint-opacity': 0.4,
    },
    'Neon': {
        'brand-a': '#0891b2', 'brand-b': '#22d3ee', 'brand-c': '#a5f3fc',
        'fail-color': '#ff3d71', 'ok-color': '#a3e635', 'text-color': '#eef2ff',
        'tint-color': '#0a0d1c', 'tint-opacity': 0.5,
    },
};

function hexToRgba(hex) {
    const c = new Gdk.RGBA();
    if (!c.parse(hex))
        c.parse('#ffffff');
    return c;
}

function rgbaToHex(c) {
    const h = v => Math.round(v * 255).toString(16).padStart(2, '0');
    return `#${h(c.red)}${h(c.green)}${h(c.blue)}`;
}

export default class GitLabPipelineWidgetPrefs extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        const settings = this.getSettings();
        window._settings = settings;
        window.set_default_size(640, 760);

        window.add(this._appearancePage(settings));
        window.add(this._dataPage(settings));
        window.add(this._placementPage(settings));
    }

    // ------------------------------------------------------------ helpers

    _colorRow(settings, key, title, subtitle = '') {
        const row = new Adw.ActionRow({title, subtitle});
        const btn = new Gtk.ColorDialogButton({
            dialog: new Gtk.ColorDialog({with_alpha: false}),
            valign: Gtk.Align.CENTER,
            rgba: hexToRgba(settings.get_string(key)),
        });
        let lock = false;
        btn.connect('notify::rgba', () => {
            if (lock)
                return;
            settings.set_string(key, rgbaToHex(btn.rgba));
        });
        settings.connect(`changed::${key}`, () => {
            lock = true;
            btn.rgba = hexToRgba(settings.get_string(key));
            lock = false;
        });
        row.add_suffix(btn);
        row.activatable_widget = btn;
        return row;
    }

    _spinRow(settings, key, title, min, max, step, {subtitle = '', digits = 0, isDouble = false} = {}) {
        const row = Adw.SpinRow.new_with_range(min, max, step);
        row.set({title, subtitle, digits});
        const get = () => (isDouble ? settings.get_double(key) : settings.get_int(key));
        row.value = get();
        row.connect('notify::value', () => {
            if (isDouble)
                settings.set_double(key, row.value);
            else
                settings.set_int(key, Math.round(row.value));
        });
        settings.connect(`changed::${key}`, () => {
            if (row.value !== get())
                row.value = get();
        });
        return row;
    }

    _switchRow(settings, key, title, subtitle = '') {
        const row = new Adw.SwitchRow({title, subtitle});
        settings.bind(key, row, 'active', Gio.SettingsBindFlags.DEFAULT);
        return row;
    }

    _entryRow(settings, key, title) {
        const row = new Adw.EntryRow({title, show_apply_button: true});
        row.text = settings.get_string(key);
        row.connect('apply', () => settings.set_string(key, row.text.trim()));
        return row;
    }

    // ------------------------------------------------------------ pages

    _appearancePage(settings) {
        const page = new Adw.PreferencesPage({title: 'Внешний вид', icon_name: 'applications-graphics-symbolic'});

        const presets = new Adw.PreferencesGroup({title: 'Готовые темы', description: 'Применяет набор цветов; дальше любой цвет можно поменять вручную'});
        const box = new Gtk.FlowBox({selection_mode: Gtk.SelectionMode.NONE, max_children_per_line: 5, column_spacing: 6, row_spacing: 6});
        for (const [name, values] of Object.entries(PRESETS)) {
            const b = new Gtk.Button({label: name});
            b.add_css_class('pill');
            b.connect('clicked', () => {
                for (const [k, v] of Object.entries(values)) {
                    if (typeof v === 'number')
                        settings.set_double(k, v);
                    else
                        settings.set_string(k, v);
                }
            });
            box.append(b);
        }
        presets.add(box);
        page.add(presets);

        const brand = new Adw.PreferencesGroup({title: 'Цвета этапов', description: 'Кружки этапов и соединительные линии (по умолчанию — фирменные цвета GitLab)'});
        brand.add(this._colorRow(settings, 'brand-a', 'Тёмный оттенок', 'Начало градиента пройденного этапа'));
        brand.add(this._colorRow(settings, 'brand-b', 'Основной', 'Свечение, линия, прогресс'));
        brand.add(this._colorRow(settings, 'brand-c', 'Светлый', 'Конец градиента, идущий этап'));
        page.add(brand);

        const status = new Adw.PreferencesGroup({title: 'Статусы и текст'});
        status.add(this._colorRow(settings, 'fail-color', 'Ошибка (failed)'));
        status.add(this._colorRow(settings, 'ok-color', 'Успех (passed)'));
        status.add(this._colorRow(settings, 'text-color', 'Текст'));
        page.add(status);

        const glass = new Adw.PreferencesGroup({title: 'Стекло'});
        glass.add(this._colorRow(settings, 'tint-color', 'Оттенок стекла'));
        glass.add(this._spinRow(settings, 'tint-opacity', 'Плотность стекла', 0, 1, 0.01, {digits: 2, isDouble: true}));
        glass.add(this._spinRow(settings, 'card-opacity', 'Плотность карточек', 0, 1, 0.01, {digits: 2, isDouble: true}));
        glass.add(this._spinRow(settings, 'blur-radius', 'Размытие фона', 0, 100, 1, {subtitle: '0 — без размытия'}));
        glass.add(this._spinRow(settings, 'blur-brightness', 'Яркость размытого фона', 0.3, 1, 0.01, {digits: 2, isDouble: true}));
        glass.add(this._spinRow(settings, 'corner-radius', 'Скругление углов', 0, 48, 1));
        glass.add(this._spinRow(settings, 'widget-width', 'Ширина виджета', 360, 900, 10));
        page.add(glass);

        const anim = new Adw.PreferencesGroup({title: 'Этапы и анимация'});
        anim.add(this._spinRow(settings, 'visible-stages', 'Видимых этапов', 3, 9, 1, {subtitle: 'Если этапов больше — включается карусель, идущий этап по центру'}));
        anim.add(this._switchRow(settings, 'animations', 'Анимации', 'Линии, вращение, пульсация (без эффектов затухания)'));
        page.add(anim);
        return page;
    }

    _dataPage(settings) {
        const page = new Adw.PreferencesPage({title: 'Данные', icon_name: 'network-server-symbolic'});

        const hosts = new Adw.PreferencesGroup({title: 'Профили glab', description: 'Берутся из ~/.config/glab-cli/config.yml. Токены читает только glab.'});
        const list = listGlabHosts();
        if (list.length === 0)
            hosts.add(new Adw.ActionRow({title: 'Профили не найдены', subtitle: 'Выполните glab auth login'}));
        for (const host of list) {
            const row = new Adw.SwitchRow({title: host});
            row.active = !settings.get_strv('excluded-hosts').includes(host);
            row.connect('notify::active', () => {
                const set = new Set(settings.get_strv('excluded-hosts'));
                if (row.active)
                    set.delete(host);
                else
                    set.add(host);
                settings.set_strv('excluded-hosts', [...set]);
            });
            hosts.add(row);
        }
        page.add(hosts);

        const what = new Adw.PreferencesGroup({title: 'Какие пайплайны показывать'});
        what.add(this._switchRow(settings, 'only-mine', 'Только мои', 'Пайплайны, запущенные текущим пользователем glab'));
        what.add(this._spinRow(settings, 'max-pipelines', 'Максимум на виджете', 1, 12, 1));
        what.add(this._spinRow(settings, 'finished-ttl', 'Показывать завершённые, минут', 0, 1440, 1, {subtitle: '0 — только идущие'}));
        what.add(this._spinRow(settings, 'max-projects', 'Проектов на профиль', 1, 100, 1, {subtitle: 'Самые активные проекты, в которых вы участник'}));
        what.add(this._entryRow(settings, 'project-filter', 'Фильтр проектов (regex по пути)'));
        page.add(what);

        const timing = new Adw.PreferencesGroup({title: 'Обновление'});
        timing.add(this._spinRow(settings, 'refresh-interval', 'Обновление идущих, сек', 5, 600, 1));
        timing.add(this._spinRow(settings, 'discovery-interval', 'Поиск новых пайплайнов, сек', 15, 3600, 5));
        timing.add(this._entryRow(settings, 'glab-path', 'Путь к glab'));
        page.add(timing);
        return page;
    }

    _placementPage(settings) {
        const page = new Adw.PreferencesPage({title: 'Положение', icon_name: 'view-pin-symbolic'});
        const group = new Adw.PreferencesGroup({title: 'Положение на рабочем столе', description: 'Перетаскивайте виджет за шапку'});
        group.add(this._switchRow(settings, 'lock-position', 'Закрепить', 'Запретить перетаскивание'));
        const reset = new Adw.ActionRow({title: 'Сбросить положение', subtitle: 'Вернуть в правый верхний угол'});
        const btn = new Gtk.Button({label: 'Сбросить', valign: Gtk.Align.CENTER});
        btn.connect('clicked', () => {
            settings.set_int('pos-x', -1);
            settings.set_int('pos-y', -1);
        });
        reset.add_suffix(btn);
        group.add(reset);
        page.add(group);
        return page;
    }
}
