'use strict';

// The shared renderer normally sends messages to Swift. On the website,
// this adapter provides the scene catalog, local saves, and sound feedback.
function makeBrowserGame() {
    const groups = ['Detailed scenes', 'Pusheen', 'Sanrio characters', 'Little pictures'];
    const defaultScene = 'garden-64-v1';
    const url = new URL(window.location.href);
    const select = document.querySelector('#scene-picker');
    let scene;
    let cells;
    let filled;
    let remaining;
    let saveTimer;
    let sound = true;
    let audio;
    let lastPaint = -Infinity;
    let quietUntil = -Infinity;

    function read(key, fallback) {
        try {
            return JSON.parse(localStorage.getItem(key)) ?? fallback;
        } catch {
            return fallback;
        }
    }

    function save(key, value) {
        try {
            localStorage.setItem(key, JSON.stringify(value));
        } catch {
            const status = document.querySelector('#status');
            status.textContent = 'Browser storage is unavailable. Progress may be lost when you close this page.';
            status.hidden = false;
        }
    }

    function saveProgress() {
        if (saveTimer === undefined) return;
        clearTimeout(saveTimer);
        saveTimer = undefined;
        save('pixelbloom.web.progress.' + scene.id, [...filled]);
    }

    // Audio must be started by a browser gesture, before the first stroke.
    function unlockAudio() {
        if (!sound) return;
        if (!audio && window.AudioContext) audio = new AudioContext();
        if (audio?.state === 'suspended') audio.resume().catch(() => {});
    }

    function tone(frequency, length, volume, delay = 0, endFrequency = frequency) {
        if (!sound || audio?.state !== 'running') return;
        const start = audio.currentTime + delay;
        const oscillator = audio.createOscillator();
        const gain = audio.createGain();
        oscillator.frequency.setValueAtTime(frequency, start);
        oscillator.frequency.linearRampToValueAtTime(endFrequency, start + length);
        gain.gain.setValueAtTime(0.001, start);
        gain.gain.linearRampToValueAtTime(volume, start + 0.003);
        gain.gain.exponentialRampToValueAtTime(0.001, start + length);
        oscillator.connect(gain).connect(audio.destination);
        oscillator.start(start);
        oscillator.stop(start + length);
    }

    async function openScene() {
        const response = await fetch('scenes.json');
        if (!response.ok) throw new Error('Could not load the scene library. Please reload to try again.');
        const catalog = await response.json();
        scene = catalog.find(item => item.id === url.searchParams.get('scene'))
            ?? catalog.find(item => item.id === defaultScene);

        for (const group of groups) {
            const options = document.createElement('optgroup');
            options.label = group;
            for (const item of catalog.filter(item => item.group === group)) {
                options.append(new Option(item.title, item.id));
            }
            select.append(options);
        }
        select.value = scene.id;
        select.hidden = false;
        select.addEventListener('change', () => {
            saveProgress();
            url.searchParams.set('scene', select.value);
            window.location.assign(url);
        });

        cells = scene.rows.flatMap(row => Array.from(row, cell => cell === '.' ? 0 : parseInt(cell, 36)));
        const saved = read('pixelbloom.web.progress.' + scene.id, []);
        filled = new Set(Array.isArray(saved)
            ? saved.filter(index => Number.isInteger(index) && cells[index] > 0)
            : []);
        remaining = new Map(scene.palette.map(color => [color.id, 0]));
        cells.forEach((color, index) => {
            if (color > 0 && !filled.has(index)) remaining.set(color, remaining.get(color) + 1);
        });
        sound = read('pixelbloom.web.sound', true) !== false;
        window.addEventListener('pointerdown', unlockAudio, { capture: true });
        window.addEventListener('keydown', unlockAudio, { capture: true });
        window.addEventListener('pagehide', saveProgress);
        document.addEventListener('visibilitychange', () => {
            if (document.hidden) saveProgress();
        });

        return {
            title: scene.title, width: scene.rows[0].length, height: scene.rows.length,
            cells, palette: scene.palette, filled: [...filled], sound
        };
    }

    function paint({ color, cells: stroke, drag }) {
        let added = 0;
        for (const index of stroke) {
            if (cells[index] !== color || filled.has(index)) continue;
            filled.add(index);
            added++;
        }
        if (added === 0) return;
        const count = remaining.get(color) - added;
        remaining.set(color, count);
        if (saveTimer === undefined) saveTimer = setTimeout(saveProgress, 250);

        const now = performance.now();
        if (count === 0) {
            quietUntil = now + 350;
            [660, 830.61, 987.77].forEach((frequency, index) => tone(frequency, 0.3, 0.1, index * 0.09));
        } else if (now >= quietUntil && now - lastPaint >= (drag ? 65 : 35)) {
            lastPaint = now;
            tone(drag ? 460 : 720, drag ? 0.085 : 0.065, drag ? 0.11 : 0.16);
        }
    }

    return async (type, values) => {
        switch (type) {
        case 'ready': return openScene();
        case 'paint': paint(values); break;
        case 'color': tone(880, 0.13, 0.12, 0, 1030); break;
        case 'sound':
            sound = values.enabled;
            save('pixelbloom.web.sound', sound);
            if (sound) unlockAudio();
            break;
        }
        return true;
    };
}
