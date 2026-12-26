'use strict';

const WebSocket = require('ws');
const http = require('http');
const dgram = require('dgram');

const REST_PORT = 8001;
const UPNP_PORT = 9197;
const RENDERING_CONTROL = 'urn:schemas-upnp-org:service:RenderingControl:1';

function sleep(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
}

/**
 * Samsung Tizen TV Controller.
 *
 * Drei Wege zum TV:
 *  - REST (8001): Geräteinfo, App-Status, App starten. Ohne Kopplung.
 *  - UPnP (9197): Lautstärke und Stumm. Ohne Kopplung.
 *  - WebSocket (8002, TLS): Tasten. Beim ersten Mal muss am TV "Zulassen"
 *    gedrückt werden, danach gilt das gespeicherte Token.
 */
class SamsungTizen {
    constructor(opts) {
        this.ip = opts.ip;
        this.mac = opts.mac || null;
        this.port = opts.port || 8002;
        this.restPort = opts.restPort || REST_PORT;
        this.upnpPort = opts.upnpPort || UPNP_PORT;
        this.name = opts.name || 'ioBroker';
        this.token = opts.token || null;
        this.log = opts.logger || console;
        this.onToken = opts.onToken || null;
        this.wakeTimeout = opts.wakeTimeout || 30000;
        this.wakeInterval = opts.wakeInterval || 500;

        this.ws = null;
        this.connecting = null;
        this.wakeRun = null;
    }

    // ── HTTP ─────────────────────────────────────

    request(port, method, path, { headers = {}, body, timeout = 4000 } = {}) {
        return new Promise((resolve, reject) => {
            const req = http.request(
                {
                    host: this.ip,
                    port,
                    method,
                    path,
                    timeout,
                    agent: false,
                    headers: { ...headers, 'Content-Length': body ? Buffer.byteLength(body) : 0 }
                },
                res => {
                    let data = '';
                    res.setEncoding('utf8');
                    res.on('data', chunk => (data += chunk));
                    res.on('error', reject);
                    res.on('end', () => resolve({ status: res.statusCode, body: data }));
                }
            );
            req.on('timeout', () => req.destroy(new Error('Zeitüberschreitung')));
            req.on('error', reject);
            req.end(body);
        });
    }

    /** Geräteinfo, oder null wenn der TV nicht antwortet. */
    async getDeviceInfo(timeout = 4000) {
        try {
            const res = await this.request(this.restPort, 'GET', '/api/v2/', { timeout });
            return res.status === 200 ? JSON.parse(res.body).device || null : null;
        } catch {
            return null;
        }
    }

    // ── Apps ─────────────────────────────────────

    /** { name, running, visible, version }, oder null wenn nicht installiert. */
    async getApp(appId) {
        const res = await this.request(this.restPort, 'GET', `/api/v2/applications/${encodeURIComponent(appId)}`);
        return res.status === 200 ? JSON.parse(res.body) : null;
    }

    async launchApp(appId) {
        const res = await this.request(this.restPort, 'POST', `/api/v2/applications/${encodeURIComponent(appId)}`);
        if (res.status === 404) throw new Error(`App ${appId} ist auf dem TV nicht installiert`);
        if (res.status !== 200) throw new Error(`App ${appId} nicht gestartet, TV antwortet ${res.status}`);
    }

    // ── Lautstärke ───────────────────────────────

    async rendering(action, args = '') {
        const body =
            '<?xml version="1.0"?><s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" ' +
            's:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/"><s:Body>' +
            `<u:${action} xmlns:u="${RENDERING_CONTROL}"><InstanceID>0</InstanceID><Channel>Master</Channel>${args}</u:${action}>` +
            '</s:Body></s:Envelope>';
        const res = await this.request(this.upnpPort, 'POST', '/upnp/control/RenderingControl1', {
            headers: { 'Content-Type': 'text/xml; charset="utf-8"', SOAPAction: `"${RENDERING_CONTROL}#${action}"` },
            body
        });
        if (res.status !== 200) throw new Error(`${action} fehlgeschlagen, TV antwortet ${res.status}`);
        return res.body;
    }

    async getVolume() {
        const m = (await this.rendering('GetVolume')).match(/<CurrentVolume>(\d+)</);
        return m ? Number(m[1]) : null;
    }

    async getMute() {
        const m = (await this.rendering('GetMute')).match(/<CurrentMute>(\w+)</);
        return m ? m[1] === '1' || m[1].toLowerCase() === 'true' : null;
    }

    async setVolume(volume) {
        if (!Number.isFinite(volume)) throw new Error('Lautstärke ist keine Zahl');
        const v = Math.max(0, Math.min(100, Math.round(volume)));
        await this.rendering('SetVolume', `<DesiredVolume>${v}</DesiredVolume>`);
    }

    async setMute(mute) {
        await this.rendering('SetMute', `<DesiredMute>${mute ? 1 : 0}</DesiredMute>`);
    }

    // ── Tasten ───────────────────────────────────

    connect() {
        if (this.ws && this.ws.readyState === WebSocket.OPEN && !this.connecting) return Promise.resolve();
        if (!this.connecting) {
            this.connecting = this.openSocket().finally(() => (this.connecting = null));
        }
        return this.connecting;
    }

    openSocket() {
        // Ohne Token wartet der TV auf "Zulassen", das dauert.
        const timeout = this.token ? 10000 : 45000;
        const scheme = this.port === 8001 ? 'ws' : 'wss';
        const name = encodeURIComponent(Buffer.from(this.name).toString('base64'));
        const token = this.token ? `&token=${encodeURIComponent(this.token)}` : '';
        const url = `${scheme}://${this.ip}:${this.port}/api/v2/channels/samsung.remote.control?name=${name}${token}`;

        return new Promise((resolve, reject) => {
            // Der TV hat ein selbst signiertes Zertifikat.
            const ws = new WebSocket(url, { rejectUnauthorized: false, handshakeTimeout: 10000 });
            this.ws = ws;
            const fail = err => {
                clearTimeout(timer);
                if (this.ws === ws) this.ws = null;
                ws.terminate();
                reject(err);
            };
            const timer = setTimeout(
                () => fail(new Error(this.token ? 'TV antwortet nicht' : 'Am TV wurde nicht "Zulassen" gedrückt')),
                timeout
            );
            ws.on('message', data => {
                let msg;
                try {
                    msg = JSON.parse(data);
                } catch {
                    return;
                }
                if (msg.event === 'ms.channel.connect') {
                    clearTimeout(timer);
                    const newToken = msg.data && msg.data.token;
                    if (newToken && String(newToken) !== this.token) {
                        this.token = String(newToken);
                        if (this.onToken) this.onToken(this.token);
                    }
                    resolve();
                } else if (msg.event === 'ms.channel.unauthorized') {
                    fail(new Error('TV hat die Fernsteuerung abgelehnt'));
                } else if (msg.event === 'ms.channel.timeOut') {
                    fail(new Error('Am TV wurde nicht "Zulassen" gedrückt'));
                }
            });
            ws.on('error', fail);
            ws.on('close', () => {
                if (this.ws === ws) this.ws = null;
                fail(new Error('TV hat die Verbindung geschlossen'));
            });
        });
    }

    disconnect() {
        this.cancelWake();
        if (this.ws) this.ws.terminate();
        this.ws = null;
    }

    async sendKey(key) {
        if (!/^KEY_[A-Z0-9_]+$/.test(key)) throw new Error(`Ungültige Taste: ${key}`);
        await this.connect();
        const payload = {
            method: 'ms.remote.control',
            params: { Cmd: 'Click', DataOfCmd: key, Option: 'false', TypeOfRemote: 'SendRemoteKey' }
        };
        await new Promise((resolve, reject) =>
            this.ws.send(JSON.stringify(payload), err => (err ? reject(err) : resolve()))
        );
        await sleep(100);
    }

    async setChannel(channel) {
        if (!/^\d+$/.test(String(channel))) throw new Error('Kanal ist keine Zahl');
        for (const digit of String(channel)) {
            await this.sendKey(`KEY_${digit}`);
            await sleep(300);
        }
        await this.sendKey('KEY_ENTER');
    }

    // ── Einschalten ──────────────────────────────

    /**
     * Weckt den TV und wartet, bis er an ist. Ein einzelnes Paket geht im WLAN
     * leicht verloren, wenn der TV schläft, deshalb wird es laufend wiederholt.
     */
    async wake() {
        const hex = String(this.mac || '').replace(/[^0-9a-f]/gi, '');
        if (hex.length !== 12) throw new Error('Keine gültige MAC-Adresse eingetragen');
        const packet = Buffer.concat([Buffer.alloc(6, 0xff), ...Array(16).fill(Buffer.from(hex, 'hex'))]);

        const run = (this.wakeRun = {});
        const end = Date.now() + this.wakeTimeout;
        while (Date.now() < end) {
            await this.sendWakePacket(packet);
            await sleep(this.wakeInterval);
            const info = await this.getDeviceInfo(1500);
            // Abgebrochen durch Ausschalten, Beenden oder einen neueren Aufruf.
            if (this.wakeRun !== run) return;
            if (info && (info.PowerState === undefined || info.PowerState === 'on')) return;
        }
        throw new Error('TV reagiert nicht auf das Einschalten. Ist am TV "Einschalten mit Mobilgerät" aktiv?');
    }

    cancelWake() {
        this.wakeRun = null;
    }

    async sendWakePacket(packet) {
        const broadcast = this.ip.replace(/\.\d+$/, '.255');
        const socket = dgram.createSocket('udp4');
        try {
            await new Promise((resolve, reject) => {
                socket.once('error', reject);
                socket.bind(() => {
                    socket.setBroadcast(true);
                    socket.send(packet, 9, broadcast, err => (err ? reject(err) : resolve()));
                });
            });
        } finally {
            socket.close();
        }
    }
}

module.exports = SamsungTizen;
