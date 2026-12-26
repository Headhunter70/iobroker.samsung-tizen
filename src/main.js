'use strict';

const utils = require('@iobroker/adapter-core');
const SamsungTizen = require('./samsung-tizen');

// Schlüssel = Datenpunkt unter apps.*
const APPS = {
    cinema: { id: 'TBKC000001.ToubkalCinema', name: 'Toubkal Cinema' },
    plex: { id: '3201512006963', name: 'Plex' },
    youtube: { id: '111299001912', name: 'YouTube' },
    netflix: { id: '3201907018807', name: 'Netflix' },
    prime: { id: '3201910019365', name: 'Prime Video' },
    disney: { id: '3202204027038', name: 'Disney+' },
    spotify: { id: '3201606009684', name: 'Spotify' }
};

const KEYS = [
    'KEY_UP', 'KEY_DOWN', 'KEY_LEFT', 'KEY_RIGHT', 'KEY_ENTER',
    'KEY_RETURN', 'KEY_HOME', 'KEY_MENU', 'KEY_SOURCE',
    'KEY_VOLUP', 'KEY_VOLDOWN', 'KEY_MUTE',
    'KEY_CHUP', 'KEY_CHDOWN',
    'KEY_PLAY', 'KEY_PAUSE', 'KEY_STOP', 'KEY_FF', 'KEY_REWIND',
    'KEY_RED', 'KEY_GREEN', 'KEY_YELLOW', 'KEY_BLUE',
    'KEY_0', 'KEY_1', 'KEY_2', 'KEY_3', 'KEY_4',
    'KEY_5', 'KEY_6', 'KEY_7', 'KEY_8', 'KEY_9'
];

class SamsungTizenAdapter extends utils.Adapter {
    constructor(options = {}) {
        super({ ...options, name: 'samsung-tizen' });
        this.tv = null;
        this.pollTimer = null;
        this.stopped = false;
        this.isOn = null;
        this.currentApp = null;

        this.on('ready', this.onReady.bind(this));
        this.on('stateChange', this.onStateChange.bind(this));
        this.on('unload', this.onUnload.bind(this));
    }

    async onReady() {
        await this.createStates();

        // Dieselben Namen wie im Einstellungsformular (admin/jsonConfig.json).
        const { host, macAddress, port, appName, token, pollInterval } = this.config;
        if (!host) {
            this.log.error('Keine IP-Adresse des TVs eingetragen');
            return;
        }

        this.tv = new SamsungTizen({
            ip: host,
            mac: macAddress,
            port: Number(port) || 8002,
            name: appName || 'ioBroker',
            token,
            logger: this.log,
            onToken: t => this.saveToken(t)
        });
        this.pollMs = Math.max(5, Number(pollInterval) || 10) * 1000;

        await this.subscribeStatesAsync('*');
        await this.poll();
    }

    // Startet die Instanz neu, das Token wird danach aus der Konfiguration gelesen.
    async saveToken(token) {
        try {
            await this.extendForeignObjectAsync(`system.adapter.${this.namespace}`, { native: { token } });
            this.log.info('Fernsteuerung am TV freigegeben, Token gespeichert');
        } catch (err) {
            this.log.error(`Token nicht gespeichert: ${err.message}`);
        }
    }

    async createStates() {
        const states = {
            power: { name: 'TV an/aus', type: 'boolean', role: 'switch.power', read: true, write: true },
            volume: { name: 'Lautstärke', type: 'number', role: 'level.volume', min: 0, max: 100, read: true, write: true },
            mute: { name: 'Stumm', type: 'boolean', role: 'media.mute', read: true, write: true },
            channel: { name: 'Kanal', type: 'number', role: 'media.channel', read: true, write: true },
            launchApp: { name: 'App starten (Name oder App-ID)', type: 'string', role: 'media.input', read: false, write: true },
            currentApp: { name: 'Sichtbare App', type: 'string', role: 'media.input', read: true, write: false },
            sendKey: { name: 'Taste senden (z.B. KEY_HOME)', type: 'string', role: 'text', read: false, write: true },
            'info.connected': { name: 'TV erreichbar', type: 'boolean', role: 'indicator.connected', read: true, write: false },
            'info.modelName': { name: 'Modell', type: 'string', role: 'info.name', read: true, write: false },
            'info.tvName': { name: 'TV-Name', type: 'string', role: 'info.name', read: true, write: false },
            'info.os': { name: 'Betriebssystem', type: 'string', role: 'info.hardware', read: true, write: false }
        };
        for (const [key, app] of Object.entries(APPS)) {
            states[`apps.${key}`] = { name: `${app.name} starten`, type: 'boolean', role: 'button', read: false, write: true };
        }
        for (const key of KEYS) {
            states[`keys.${key}`] = { name: key, type: 'boolean', role: 'button', read: false, write: true };
        }
        for (const [id, common] of Object.entries(states)) {
            await this.setObjectNotExistsAsync(id, { type: 'state', common, native: {} });
        }
    }

    async onStateChange(id, state) {
        if (!state || state.ack || !this.tv) return;
        const dp = id.slice(this.namespace.length + 1);
        // Tasten und Apps sind Taster, nur "gedrückt" zählt.
        if ((dp.startsWith('keys.') || dp.startsWith('apps.')) && !state.val) return;

        try {
            await this.execute(dp, state.val);
            // An/Aus bestätigt erst die nächste Abfrage, der TV braucht dafür einen Moment.
            if (dp !== 'power') await this.setStateAsync(id, state.val, true);
        } catch (err) {
            this.log.warn(`${dp}: ${err.message}`);
        }
    }

    async execute(dp, val) {
        if (dp === 'power') return this.setPower(!!val);
        if (dp === 'volume') return this.tv.setVolume(Number(val));
        if (dp === 'mute') return this.tv.setMute(!!val);
        if (dp === 'channel') return this.tv.setChannel(val);
        if (dp === 'sendKey') return this.tv.sendKey(String(val).trim());
        if (dp.startsWith('keys.')) return this.tv.sendKey(dp.slice('keys.'.length));
        if (dp.startsWith('apps.')) return this.tv.launchApp(APPS[dp.slice('apps.'.length)].id);
        if (dp === 'launchApp') {
            const wanted = String(val).trim();
            const known = Object.entries(APPS).find(
                ([key, app]) => [key, app.name.toLowerCase()].includes(wanted.toLowerCase())
            );
            return this.tv.launchApp(known ? known[1].id : wanted);
        }
        throw new Error('Datenpunkt ist nicht schaltbar');
    }

    async setPower(on) {
        if (!on) this.tv.cancelWake();
        const info = await this.tv.getDeviceInfo();
        const isOn = this.isPoweredOn(info);
        // KEY_POWER schaltet um, deshalb nur senden, wenn sich etwas ändern soll.
        if (on === isOn) return;
        if (on && !info) return this.tv.wake();
        await this.tv.sendKey('KEY_POWER');
    }

    // Im Standby antwortet der TV noch eine Weile, meldet dann aber "standby".
    isPoweredOn(info) {
        return !!info && (info.PowerState === undefined || info.PowerState === 'on');
    }

    async findVisibleApp() {
        const ids = Object.entries(APPS);
        // Zuletzt sichtbare App zuerst, meist reicht dann eine Abfrage.
        ids.sort((a, b) => Number(b[1].name === this.currentApp) - Number(a[1].name === this.currentApp));
        for (const [, app] of ids) {
            const status = await this.tv.getApp(app.id);
            if (status && status.visible) return app.name;
        }
        return '';
    }

    async poll() {
        try {
            const info = await this.tv.getDeviceInfo();
            const on = this.isPoweredOn(info);
            await this.setStateChangedAsync('info.connected', !!info, true);
            await this.setStateChangedAsync('power', on, true);
            if (this.isOn !== on) {
                this.isOn = on;
                this.log.info(on ? 'TV ist an' : 'TV ist aus');
            }
            if (info) {
                await this.setStateChangedAsync('info.modelName', info.modelName || '', true);
                await this.setStateChangedAsync('info.tvName', info.name || '', true);
                await this.setStateChangedAsync('info.os', info.OS || '', true);
            }
            if (on) {
                this.currentApp = await this.findVisibleApp();
                const volume = await this.tv.getVolume();
                const mute = await this.tv.getMute();
                if (volume !== null) await this.setStateChangedAsync('volume', volume, true);
                if (mute !== null) await this.setStateChangedAsync('mute', mute, true);
            } else {
                this.currentApp = '';
            }
            await this.setStateChangedAsync('currentApp', this.currentApp, true);
        } catch (err) {
            this.log.debug(`Abfrage unvollständig: ${err.message}`);
        }
        if (!this.stopped) this.pollTimer = this.setTimeout(() => this.poll(), this.pollMs);
    }

    onUnload(callback) {
        try {
            this.stopped = true;
            if (this.pollTimer) this.clearTimeout(this.pollTimer);
            if (this.tv) this.tv.disconnect();
        } finally {
            callback();
        }
    }
}

if (require.main !== module) {
    module.exports = options => new SamsungTizenAdapter(options);
} else {
    new SamsungTizenAdapter();
}
