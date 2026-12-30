'use strict';

const {
    CanvasTexture, DataTexture, LinearFilter, Mesh, NearestFilter, OrthographicCamera,
    PlaneGeometry, Scene, ShaderMaterial, WebGLRenderer
} = PixelBloomThree;

const $ = (selector) => document.querySelector(selector);
const board = $('#board');
const canvas = $('canvas');

function showError(error) {
    const status = $('#status');
    status.textContent = error.message || String(error);
    status.hidden = false;
}

const nativeBridge = window.webkit?.messageHandlers?.pixelBloom;
const browserGame = nativeBridge ? null : makeBrowserGame();
if (browserGame) {
    $('#brand').textContent = 'Pixel Bloom';
    if (matchMedia('(pointer: fine)').matches) {
        $('#instructions').textContent = 'Drag to paint · Scroll to zoom · Right-drag or Space + drag to move';
    }
} else {
    $('[data-action="generate"]').hidden = false;
    $('[data-action="library"]').hidden = false;
}

function request(type, values = {}) {
    return nativeBridge ? nativeBridge.postMessage({ type, ...values }) : browserGame(type, values);
}

function send(type, values) {
    request(type, values).catch(showError);
}

for (const button of document.querySelectorAll('[data-action]')) {
    button.addEventListener('click', () => send(button.dataset.action));
}

function makeNumberAtlas() {
    const labels = document.createElement('canvas');
    const tileSize = 64;
    labels.width = tileSize * 8;
    labels.height = tileSize * 5;
    const context = labels.getContext('2d');
    context.font = '600 32px system-ui';
    context.textAlign = 'center';
    context.textBaseline = 'middle';
    context.fillStyle = 'white';
    for (let number = 1; number < 40; number++) {
        context.fillText(number, (number % 8 + 0.5) * tileSize, (Math.floor(number / 8) + 0.5) * tileSize);
    }
    const texture = new CanvasTexture(labels);
    texture.flipY = false;
    texture.minFilter = LinearFilter;
    texture.generateMipmaps = false;
    return texture;
}

const vertexShader = `
    varying vec2 boardUV;
    void main() {
        boardUV = vec2(uv.x, 1.0 - uv.y);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
`;

// One quad draws the whole board. Zoom changes the projection, and painting
// updates the small cell texture. Numbers are sampled from a reusable atlas.
const fragmentShader = `
    varying vec2 boardUV;
    uniform vec2 gridSize;
    uniform sampler2D cells;
    uniform sampler2D labels;
    uniform float selected;
    uniform float cellSize;
    void main() {
        vec2 position = boardUV * gridSize;
        vec2 local = fract(position);
        vec4 cell = texture2D(cells, (floor(position) + 0.5) / gridSize);
        float code = floor(cell.a * 255.0 + 0.5);
        if (code == 0.0) discard;
        if (code >= 128.0) {
            gl_FragColor = vec4(cell.rgb, 1.0);
            return;
        }

        bool matching = code == selected;
        vec3 paper = matching ? vec3(0.87, 0.92, 0.86) : vec3(0.98, 0.975, 0.94);
        vec2 edge = min(local, 1.0 - local);
        float border = 1.0 - smoothstep(0.0, 0.65, min(edge.x, edge.y) * cellSize);
        paper = mix(paper, vec3(0.80, 0.81, 0.76), border * smoothstep(3.0, 9.0, cellSize));
        vec2 labelTile = vec2(mod(code, 8.0), floor(code / 8.0));
        float label = texture2D(labels, (labelTile + local) / vec2(8.0, 5.0)).a;
        vec3 ink = matching ? vec3(0.19, 0.32, 0.23) : vec3(0.37, 0.40, 0.35);
        gl_FragColor = vec4(mix(paper, ink, label * smoothstep(8.0, 15.0, cellSize)), 1.0);
    }
`;

function mount(data) {
    const { width, height, cells, palette } = data;
    const filled = new Set(data.filled);
    const remaining = new Map(palette.map(({ id }) => [id, 0]));
    const colors = new Map(palette.map(({ id, hex }) => [id, hex]));
    const paintable = cells.reduce((count, cell) => count + (cell > 0), 0);
    // Start with a color the player can reach at the initial zoom.
    let selected = palette[0].id;
    let nearest = Infinity;
    for (const [index, color] of cells.entries()) {
        if (color === 0 || filled.has(index)) continue;
        const dx = index % width + 0.5 - width / 2;
        const dy = Math.floor(index / width) + 0.5 - height / 2;
        const distance = dx * dx + dy * dy;
        if (distance < nearest) {
            selected = color;
            nearest = distance;
        }
    }

    $('#title').textContent = data.title;
    $('[data-action="garden"]').hidden = !nativeBridge || data.isGarden;
    const swatches = new Map();
    for (const { id, name, hex } of palette) {
        const button = document.createElement('button');
        button.className = 'swatch';
        button.style.setProperty('--swatch', '#' + hex.toString(16).padStart(6, '0'));
        const brightness = 0.299 * (hex >> 16) + 0.587 * ((hex >> 8) & 255) + 0.114 * (hex & 255);
        button.style.setProperty('--label', brightness > 145 ? '#18291e' : '#fff');
        button.addEventListener('click', () => {
            if (selected === id) return;
            flushPaint();
            send('color', { previous: selected, next: id });
            selected = id;
            scheduleFrame();
        });
        swatches.set(id, { button, name });
        $('#palette').append(button);
    }

    let sound = data.sound;
    const soundButton = $('#sound');
    function updateSound() {
        soundButton.textContent = sound ? 'Sound on' : 'Sound off';
        soundButton.setAttribute('aria-pressed', sound);
    }
    soundButton.addEventListener('click', () => {
        flushPaint();
        sound = !sound;
        send('sound', { enabled: sound });
        updateSound();
    });
    updateSound();

    const renderer = new WebGLRenderer({ canvas, antialias: false, alpha: false, depth: false });
    renderer.setClearColor(0xedece3);
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    const camera = new OrthographicCamera(-1, 1, 1, -1, 0.1, 10);
    camera.position.z = 2;
    const scene = new Scene();
    const bytes = new Uint8Array(width * height * 4);
    const texture = new DataTexture(bytes, width, height);
    texture.minFilter = NearestFilter;
    texture.magFilter = NearestFilter;
    const material = new ShaderMaterial({
        vertexShader, fragmentShader,
        uniforms: {
            gridSize: { value: [width, height] },
            cells: { value: texture },
            labels: { value: makeNumberAtlas() },
            selected: { value: selected },
            cellSize: { value: 1 }
        }
    });
    scene.add(new Mesh(new PlaneGeometry(width, height), material));

    function markCell(index) {
        const id = cells[index];
        const hex = colors.get(id) || 0;
        bytes.set([hex >> 16, (hex >> 8) & 255, hex & 255, id + (filled.has(index) ? 128 : 0)], index * 4);
    }

    for (const [index, id] of cells.entries()) {
        markCell(index);
        if (id > 0 && !filled.has(index)) remaining.set(id, remaining.get(id) + 1);
    }
    texture.needsUpdate = true;

    let viewportWidth = 1;
    let viewportHeight = 1;
    let fit = 1;
    let zoom = width > 16 ? 3 : 1;
    let x = 0;
    let y = 0;
    let frame = null;
    let paletteDirty = true;
    let zoomDirty = true;
    const paintBatch = new Set();
    let paintIsDrag = false;
    const zoomOut = $('#zoom-out');
    const zoomIn = $('#zoom-in');
    const overview = $('#overview');

    function scheduleFrame() {
        if (frame === null) frame = requestAnimationFrame(render);
    }

    function flushPaint() {
        if (paintBatch.size === 0) return;
        send('paint', { color: selected, cells: Array.from(paintBatch), drag: paintIsDrag });
        paintBatch.clear();
        paintIsDrag = false;
    }

    function updatePalette() {
        material.uniforms.selected.value = selected;
        $('#progress').textContent = `${filled.size.toLocaleString()} / ${paintable.toLocaleString()} colored`;
        $('#selection').textContent = `Color ${selected} · ${swatches.get(selected).name} · ${remaining.get(selected)} left`;
        for (const [id, { button, name }] of swatches) {
            const count = remaining.get(id);
            button.textContent = count ? id : '✓';
            button.setAttribute('aria-label', `Color ${id}, ${name}, ${count} left`);
            button.setAttribute('aria-pressed', selected === id);
        }
    }

    function render() {
        frame = null;
        flushPaint();
        if (paletteDirty || material.uniforms.selected.value !== selected) {
            updatePalette();
            paletteDirty = false;
        }
        if (zoomDirty) {
            overview.textContent = Math.round(zoom * 100) + '%';
            zoomOut.disabled = zoom <= 1;
            zoomIn.disabled = zoom >= 10;
            zoomDirty = false;
        }
        const scale = fit * zoom;
        camera.position.set(-x / scale, y / scale, 2);
        camera.zoom = scale;
        camera.updateProjectionMatrix();
        material.uniforms.cellSize.value = scale;
        renderer.render(scene, camera);
    }

    function constrainPan() {
        const scale = fit * zoom;
        const limitX = Math.max(0, (width * scale - viewportWidth) / 2 + 12);
        const limitY = Math.max(0, (height * scale - viewportHeight) / 2 + 12);
        x = Math.max(-limitX, Math.min(limitX, x));
        y = Math.max(-limitY, Math.min(limitY, y));
    }

    function resize() {
        const nextWidth = Math.max(1, board.clientWidth);
        const nextHeight = Math.max(1, board.clientHeight);
        const nextFit = Math.max(0.01, Math.min((nextWidth - 24) / width, (nextHeight - 24) / height));
        x *= nextFit / fit;
        y *= nextFit / fit;
        fit = nextFit;
        viewportWidth = nextWidth;
        viewportHeight = nextHeight;
        camera.left = -viewportWidth / 2;
        camera.right = viewportWidth / 2;
        camera.top = viewportHeight / 2;
        camera.bottom = -viewportHeight / 2;
        renderer.setSize(viewportWidth, viewportHeight, false);
        constrainPan();
        scheduleFrame();
    }
    new ResizeObserver(resize).observe(board);
    resize();

    function setZoom(value, anchorX = 0, anchorY = 0) {
        const next = Math.max(1, Math.min(10, value));
        const ratio = next / zoom;
        x = anchorX - (anchorX - x) * ratio;
        y = anchorY - (anchorY - y) * ratio;
        zoom = next;
        constrainPan();
        zoomDirty = true;
        scheduleFrame();
    }
    zoomOut.addEventListener('click', () => setZoom(zoom / 1.25));
    zoomIn.addEventListener('click', () => setZoom(zoom * 1.25));
    overview.addEventListener('click', () => setZoom(1));

    function localPoint(event) {
        const rect = canvas.getBoundingClientRect();
        return {
            x: event.clientX - rect.left - viewportWidth / 2,
            y: event.clientY - rect.top - viewportHeight / 2
        };
    }

    function paintSegment(from, to, drag) {
        const scale = fit * zoom;
        const steps = Math.max(1, Math.ceil(Math.hypot(to.x - from.x, to.y - from.y) / (scale * 0.5)));
        for (let step = 0; step <= steps; step++) {
            const t = step / steps;
            const column = Math.floor((from.x + (to.x - from.x) * t - x) / scale + width / 2);
            const row = Math.floor((from.y + (to.y - from.y) * t - y) / scale + height / 2);
            if (column < 0 || column >= width || row < 0 || row >= height) continue;
            const index = row * width + column;
            if (cells[index] !== selected || filled.has(index)) continue;
            filled.add(index);
            remaining.set(selected, remaining.get(selected) - 1);
            paintBatch.add(index);
            markCell(index);
        }
        if (paintBatch.size > 0) {
            paintIsDrag ||= drag;
            paletteDirty = true;
            texture.needsUpdate = true;
            scheduleFrame();
        }
    }

    const pointers = new Map();
    let usedMultiplePointers = false;
    let dragging = false;
    let pinch = null;
    let mousePan = null;
    let spaceHeld = false;
    if (browserGame) {
        window.addEventListener('keydown', (event) => {
            if (event.code !== 'Space' || event.target !== document.body) return;
            event.preventDefault();
            spaceHeld = true;
        });
        window.addEventListener('keyup', (event) => {
            if (event.code === 'Space') spaceHeld = false;
        });
        window.addEventListener('blur', () => { spaceHeld = false; });
        canvas.addEventListener('contextmenu', (event) => event.preventDefault());
        canvas.addEventListener('wheel', (event) => {
            event.preventDefault();
            const point = localPoint(event);
            const multiplier = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? viewportHeight : 1;
            setZoom(zoom * Math.exp(-event.deltaY * multiplier / 500), point.x, point.y);
        }, { passive: false });
    }

    function gesture() {
        const points = Array.from(pointers.values()).slice(0, 3).map(({ current }) => current);
        const center = points.reduce((sum, point) => ({
            x: sum.x + point.x / points.length,
            y: sum.y + point.y / points.length
        }), { x: 0, y: 0 });
        const span = points.length === 2
            ? Math.hypot(points[0].x - points[1].x, points[0].y - points[1].y) : 0;
        return { center, span };
    }

    function startPinch() {
        pinch = pointers.size === 2 ? { ...gesture(), zoom, x, y } : null;
    }

    canvas.addEventListener('pointerdown', (event) => {
        const point = localPoint(event);
        if (browserGame && event.pointerType === 'mouse'
            && (event.button === 2 || (event.button === 0 && spaceHeld))) {
            canvas.setPointerCapture(event.pointerId);
            mousePan = { id: event.pointerId, point };
            canvas.classList.add('is-panning');
            return;
        }
        if (event.button !== 0) return;
        canvas.setPointerCapture(event.pointerId);
        pointers.set(event.pointerId, { start: point, current: point });
        if (pointers.size > 1) usedMultiplePointers = true;
        startPinch();
    });
    canvas.addEventListener('pointermove', (event) => {
        if (mousePan?.id === event.pointerId) {
            const point = localPoint(event);
            x += point.x - mousePan.point.x;
            y += point.y - mousePan.point.y;
            mousePan.point = point;
            constrainPan();
            scheduleFrame();
            return;
        }
        const pointer = pointers.get(event.pointerId);
        if (!pointer) return;
        const previous = pointer.current;
        const before = gesture();
        const point = localPoint(event);
        pointer.current = point;
        if (pinch && pinch.span > 2) {
            zoom = pinch.zoom;
            x = pinch.x;
            y = pinch.y;
            setZoom(pinch.zoom * gesture().span / pinch.span, pinch.center.x, pinch.center.y);
        } else if (pointers.size >= 3) {
            const after = gesture();
            x += after.center.x - before.center.x;
            y += after.center.y - before.center.y;
            constrainPan();
            scheduleFrame();
        } else if (!usedMultiplePointers) {
            const distance = Math.hypot(point.x - pointer.start.x, point.y - pointer.start.y);
            if (dragging || distance >= 3) {
                paintSegment(dragging ? previous : pointer.start, point, true);
                dragging = true;
            }
        }
    });

    function endPointer(event) {
        if (mousePan?.id === event.pointerId) {
            mousePan = null;
            canvas.classList.remove('is-panning');
            return;
        }
        const pointer = pointers.get(event.pointerId);
        if (!pointer) return;
        if (event.type === 'pointerup' && !usedMultiplePointers) {
            const end = localPoint(event);
            paintSegment(dragging ? pointer.current : end, end, dragging);
            flushPaint();
        }
        pointers.delete(event.pointerId);
        startPinch();
        if (pointers.size === 0) {
            usedMultiplePointers = false;
            dragging = false;
        }
    }
    for (const name of ['pointerup', 'pointercancel', 'lostpointercapture']) {
        canvas.addEventListener(name, endPointer);
    }
    canvas.addEventListener('webglcontextlost', (event) => event.preventDefault());
    canvas.addEventListener('webglcontextrestored', scheduleFrame);
    window.addEventListener('pagehide', flushPaint, { capture: true });
    document.addEventListener('visibilitychange', () => {
        if (document.hidden) flushPaint();
    }, { capture: true });
}

Promise.resolve().then(() => request('ready')).then(mount).catch(showError);
