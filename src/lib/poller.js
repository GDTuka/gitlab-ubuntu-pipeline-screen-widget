// Polls every glab host for running / recently finished pipelines and builds
// a normalized model for the widget. Pure Gio/GLib — testable with `gjs -m`.
import GLib from 'gi://GLib';
import Gio from 'gi://Gio';

import {glabApi, listGlabHosts} from './glab.js';

const ACTIVE = new Set([
    'created', 'waiting_for_resource', 'preparing', 'pending', 'running',
    'scheduled', 'waiting_for_callback',
]);
const QUEUED_JOB = new Set([
    'created', 'waiting_for_resource', 'preparing', 'pending', 'scheduled',
    'waiting_for_callback',
]);
const FINISHED_JOB = new Set(['success', 'failed', 'canceled', 'skipped', 'manual']);

const USER_RECHECK_MS = 10 * 60 * 1000;
const ERROR_RETRY_MS = 5 * 60 * 1000;
const LOOKBACK_MS = 6 * 3600 * 1000;

export function isActive(status) {
    return ACTIVE.has(status);
}

/** Derive one stage status from its jobs (the same way GitLab's UI does, roughly). */
export function stageStatus(jobs) {
    const st = jobs.map(j => j.status);
    if (st.includes('running'))
        return 'running';
    if (jobs.some(j => j.status === 'failed' && !j.allow_failure))
        return 'failed';
    if (st.some(s => QUEUED_JOB.has(s)))
        return st.some(s => s === 'success' || s === 'failed') ? 'running' : 'pending';
    if (st.includes('canceled') || st.includes('canceling'))
        return 'canceled';
    if (st.every(s => s === 'skipped'))
        return 'skipped';
    if (st.every(s => s === 'manual' || s === 'skipped'))
        return 'manual';
    return 'success';
}

/** Group jobs into ordered stages. Stage order = order of the first job id. */
export function buildStages(jobs) {
    const map = new Map();
    for (const j of jobs) {
        if (!map.has(j.stage))
            map.set(j.stage, {name: j.stage, jobs: [], minId: j.id});
        const s = map.get(j.stage);
        s.jobs.push(j);
        s.minId = Math.min(s.minId, j.id);
    }
    return [...map.values()]
        .sort((a, b) => a.minId - b.minId)
        .map(s => {
            const total = s.jobs.length;
            const done = s.jobs.filter(j => FINISHED_JOB.has(j.status)).length;
            return {
                name: s.name,
                status: stageStatus(s.jobs),
                total,
                done,
                progress: total ? done / total : 0,
            };
        });
}

function shortHost(host) {
    return host.replace(/^(gitlab|git)\./, '');
}

export class Poller {
    /**
     * @param {Gio.Settings} settings
     * @param {(state: object) => void} onUpdate
     */
    constructor(settings, onUpdate) {
        this._settings = settings;
        this._onUpdate = onUpdate;
        this._hosts = new Map();
        this._cancellable = new Gio.Cancellable();
        this._timerId = 0;
        this._busy = false;
        this._destroyed = false;
        this._settingsIds = [
            'refresh-interval', 'only-mine', 'excluded-hosts', 'project-filter',
            'max-projects', 'finished-ttl', 'glab-path',
        ].map(k => settings.connect(`changed::${k}`, () => this.restart(true)));
    }

    start() {
        this.refresh();
        this._schedule();
    }

    restart(rediscover = false) {
        if (rediscover) {
            for (const h of this._hosts.values())
                h.projectsAt = 0;
        }
        this._schedule();
        this.refresh();
    }

    _schedule() {
        if (this._timerId)
            GLib.source_remove(this._timerId);
        const sec = Math.max(5, this._settings.get_int('refresh-interval'));
        this._timerId = GLib.timeout_add_seconds(GLib.PRIORITY_LOW, sec, () => {
            this.refresh();
            return GLib.SOURCE_CONTINUE;
        });
    }

    destroy() {
        this._destroyed = true;
        this._cancellable.cancel();
        if (this._timerId)
            GLib.source_remove(this._timerId);
        this._timerId = 0;
        for (const id of this._settingsIds)
            this._settings.disconnect(id);
        this._settingsIds = [];
    }

    _hostState(name) {
        if (!this._hosts.has(name)) {
            this._hosts.set(name, {
                name, label: shortHost(name), username: null, userAt: 0,
                error: null, errorAt: 0, projects: [], projectsAt: 0,
                pipelines: new Map(),
            });
        }
        return this._hosts.get(name);
    }

    async refresh() {
        if (this._busy || this._destroyed)
            return;
        this._busy = true;
        try {
            const excluded = new Set(this._settings.get_strv('excluded-hosts'));
            const names = listGlabHosts().filter(h => !excluded.has(h));
            for (const k of [...this._hosts.keys()]) {
                if (!names.includes(k))
                    this._hosts.delete(k);
            }
            await Promise.all(names.map(n => this._refreshHost(this._hostState(n))));
            if (!this._destroyed)
                this._emit(names.length);
        } catch (e) {
            if (!this._destroyed && !e.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                console.error(`[gitlab-pipeline-widget] refresh failed: ${e}`);
        } finally {
            this._busy = false;
        }
    }

    async _refreshHost(h) {
        const glab = this._settings.get_string('glab-path') || 'glab';
        const now = Date.now();
        const api = ep => glabApi(glab, h.name, ep, this._cancellable);

        if (h.error && now - h.errorAt < ERROR_RETRY_MS)
            return;

        try {
            if (!h.username || now - h.userAt > USER_RECHECK_MS) {
                const me = await api('user');
                h.username = me.username;
                h.userAt = now;
            }
            h.error = null;

            const discoverMs = Math.max(15, this._settings.get_int('discovery-interval')) * 1000;
            if (now - h.projectsAt > discoverMs)
                await this._discover(h, api);

            await this._updatePipelines(h, api);
        } catch (e) {
            if (e.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                throw e;
            h.error = e.auth ? 'нет авторизации в glab' : (e.message || String(e));
            h.errorAt = now;
        }
    }

    async _discover(h, api) {
        const maxProjects = this._settings.get_int('max-projects');
        let filter = null;
        const f = this._settings.get_string('project-filter').trim();
        if (f) {
            try {
                filter = new RegExp(f, 'i');
            } catch {
                filter = null;
            }
        }
        const projects = await api(`projects?membership=true&archived=false&order_by=last_activity_at&sort=desc&simple=true&per_page=${Math.min(100, maxProjects * (filter ? 3 : 1))}`);
        h.projects = projects
            .filter(p => !filter || filter.test(p.path_with_namespace))
            .slice(0, maxProjects)
            .map(p => ({id: p.id, path: p.path_with_namespace, name: p.name, url: p.web_url}));
        h.projectsAt = Date.now();

        const since = new Date(Date.now() - LOOKBACK_MS).toISOString();
        const mine = this._settings.get_boolean('only-mine') && h.username
            ? `&username=${encodeURIComponent(h.username)}` : '';
        const lists = await Promise.all(h.projects.map(p =>
            api(`projects/${p.id}/pipelines?per_page=3&updated_after=${encodeURIComponent(since)}${mine}`)
                .then(list => list.map(pl => ({pl, p})))
                .catch(() => [])));

        const ttlMs = this._settings.get_int('finished-ttl') * 60 * 1000;
        for (const {pl, p} of lists.flat()) {
            const key = `${h.name}#${pl.id}`;
            const fresh = isActive(pl.status) ||
                Date.now() - Date.parse(pl.updated_at) < ttlMs;
            if (!fresh || h.pipelines.has(key))
                continue;
            h.pipelines.set(key, {
                key, host: h.name, hostLabel: h.label, projectId: p.id,
                project: p.name, projectPath: p.path, id: pl.id, iid: pl.iid,
                ref: pl.ref, sha: (pl.sha || '').slice(0, 8), status: pl.status,
                webUrl: pl.web_url, updatedAt: Date.parse(pl.updated_at),
                startedAt: null, finishedAt: null, stages: [], fetched: false,
            });
        }
    }

    async _updatePipelines(h, api) {
        const ttlMs = this._settings.get_int('finished-ttl') * 60 * 1000;
        const tasks = [];
        for (const pl of h.pipelines.values()) {
            if (!isActive(pl.status) && pl.fetched)
                continue;
            tasks.push((async () => {
                const base = `projects/${pl.projectId}/pipelines/${pl.id}`;
                const [detail, jobs, bridges] = await Promise.all([
                    api(base),
                    api(`${base}/jobs?per_page=100`),
                    api(`${base}/bridges?per_page=100`).catch(() => []),
                ]);
                pl.status = detail.status;
                pl.startedAt = detail.started_at ? Date.parse(detail.started_at) : null;
                pl.finishedAt = detail.finished_at ? Date.parse(detail.finished_at) : null;
                pl.updatedAt = Date.parse(detail.updated_at) || pl.updatedAt;
                pl.user = detail.user?.username ?? null;
                pl.stages = buildStages([...jobs, ...bridges]);
                pl.fetched = true;
            })().catch(e => {
                if (e.status === 404)
                    h.pipelines.delete(pl.key);
            }));
        }
        await Promise.all(tasks);

        const now = Date.now();
        for (const [key, pl] of h.pipelines) {
            const end = pl.finishedAt ?? pl.updatedAt;
            if (!isActive(pl.status) && now - end > ttlMs)
                h.pipelines.delete(key);
        }
    }

    _emit(hostCount) {
        const all = [];
        const errors = [];
        for (const h of this._hosts.values()) {
            if (h.error)
                errors.push({host: h.name, message: h.error});
            for (const pl of h.pipelines.values()) {
                if (pl.fetched && pl.stages.length)
                    all.push(pl);
            }
        }
        const rank = s => (s === 'running' ? 0 : isActive(s) ? 1 : 2);
        all.sort((a, b) => rank(a.status) - rank(b.status) || b.updatedAt - a.updatedAt);
        this._onUpdate({
            pipelines: all.slice(0, this._settings.get_int('max-pipelines')),
            running: all.filter(p => isActive(p.status)).length,
            hosts: hostCount,
            errors,
            checkedAt: Date.now(),
        });
    }
}
