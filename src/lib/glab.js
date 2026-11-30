// Thin wrapper around the `glab` CLI. No GNOME Shell imports here, so this
// module can be exercised from plain `gjs -m` for testing.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

Gio._promisify(Gio.Subprocess.prototype, 'communicate_utf8_async');

export class GlabError extends Error {
    constructor(message, {status = 0, auth = false} = {}) {
        super(message);
        this.name = 'GlabError';
        this.status = status;
        this.auth = auth;
    }
}

/** Directory holding glab's config.yml (honours GLAB_CONFIG_DIR / XDG). */
export function glabConfigDir() {
    const env = GLib.getenv('GLAB_CONFIG_DIR');
    if (env)
        return env;
    return GLib.build_filenamev([GLib.get_user_config_dir(), 'glab-cli']);
}

/**
 * Parse the `hosts:` block of glab's config.yml and return the host names.
 * Only host names (map keys) are read; tokens are never touched.
 *
 * @returns {string[]}
 */
export function listGlabHosts() {
    const path = GLib.build_filenamev([glabConfigDir(), 'config.yml']);
    let text;
    try {
        const [ok, bytes] = GLib.file_get_contents(path);
        if (!ok)
            return [];
        text = new TextDecoder().decode(bytes);
    } catch {
        return [];
    }
    return parseHosts(text);
}

export function parseHosts(text) {
    const hosts = [];
    const lines = text.split('\n');
    let inHosts = false;
    let hostsIndent = -1;
    let keyIndent = -1;
    for (const raw of lines) {
        if (/^\s*(#.*)?$/.test(raw))
            continue;
        const indent = raw.match(/^ */)[0].length;
        const line = raw.trim();
        if (!inHosts) {
            if (line === 'hosts:') {
                inHosts = true;
                hostsIndent = indent;
            }
            continue;
        }
        if (indent <= hostsIndent)
            break;
        if (keyIndent < 0)
            keyIndent = indent;
        if (indent === keyIndent) {
            const m = line.match(/^["']?([^"':]+)["']?:\s*$/);
            if (m)
                hosts.push(m[1]);
        }
    }
    return hosts;
}

/** Small FIFO limiter so we never spawn dozens of glab processes at once. */
class Limiter {
    constructor(max) {
        this._max = max;
        this._active = 0;
        this._queue = [];
    }

    run(fn) {
        return new Promise((resolve, reject) => {
            this._queue.push({fn, resolve, reject});
            this._next();
        });
    }

    _next() {
        if (this._active >= this._max || this._queue.length === 0)
            return;
        const {fn, resolve, reject} = this._queue.shift();
        this._active++;
        fn().then(resolve, reject).finally(() => {
            this._active--;
            this._next();
        });
    }
}

const limiter = new Limiter(4);

/**
 * Call `glab api --hostname <host> <endpoint>` and parse JSON.
 *
 * @param {string} glabPath
 * @param {string} host
 * @param {string} endpoint REST path relative to /api/v4, e.g. `projects?...`
 * @param {Gio.Cancellable} [cancellable]
 */
export function glabApi(glabPath, host, endpoint, cancellable = null) {
    return limiter.run(async () => {
        const launcher = new Gio.SubprocessLauncher({
            flags: Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_PIPE,
        });
        launcher.setenv('NO_COLOR', '1', true);
        launcher.setenv('GLAB_CHECK_UPDATE', 'false', true);
        launcher.setenv('GLAB_SEND_TELEMETRY', 'false', true);
        let proc;
        try {
            proc = launcher.spawnv([glabPath || 'glab', 'api', '--hostname', host, endpoint]);
        } catch (e) {
            throw new GlabError(`Не удалось запустить glab: ${e.message}`);
        }
        const [stdout, stderr] = await proc.communicate_utf8_async(null, cancellable);
        const out = (stdout || '').trim();
        if (!proc.get_successful()) {
            const err = (stderr || '').trim();
            const m = `${err} ${out}`.match(/HTTP (\d{3})/) || `${err} ${out}`.match(/(\d{3}) [A-Z][a-z]+/);
            const status = m ? Number(m[1]) : 0;
            const auth = status === 401 || /unauthori[sz]ed|token/i.test(err);
            throw new GlabError(firstLine(err) || firstLine(out) || `glab завершился с ошибкой`, {status, auth});
        }
        try {
            return JSON.parse(out);
        } catch {
            throw new GlabError(`Некорректный ответ API: ${firstLine(out)}`);
        }
    });
}

function firstLine(s) {
    return (s || '').split('\n').map(l => l.trim()).filter(Boolean)[0] ?? '';
}
