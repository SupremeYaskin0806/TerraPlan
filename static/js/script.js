let activeFarmContext = {
    crop: null,
    location: null,
    soil_type: 'Black Cotton Soil / Regur',
    land_size: null,
    land_unit: 'Acres',
    market_price: null,
    lat: null,
    lon: null,
    soil_n: 0,
    soil_p: 0,
    soil_k: 0,
    used_soil_fallback: false
};

let landChartInstance = null;
const chatHistory = [];

function escapeHtml(value) {
    return String(value ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function refreshIcons() {
    if (window.lucide && typeof window.lucide.createIcons === 'function') {
        window.lucide.createIcons();
    }
}

function setButtonLabel(button, label, iconName) {
    if (!button) return;
    if (iconName) {
        button.innerHTML = `<span>${escapeHtml(label)}</span><i data-lucide="${iconName}" aria-hidden="true"></i>`;
        refreshIcons();
    } else {
        button.textContent = label;
    }
}

function cleanMarkdown(text) {
    if (!text) return '';
    let html = escapeHtml(text).replace(/\r/g, '');

    html = html.replace(/\|[^\n]+\|/g, (match) => {
        const items = match.split('|').map((s) => s.trim()).filter(Boolean);
        return items.length ? `- ${items.join(' | ')}` : '';
    });
    html = html.replace(/^[-|: ]+$/gm, '');

    html = html.replace(/^### (.*$)/gm, '<div class="md-h3">$1</div>');
    html = html.replace(/^## (.*$)/gm, '<div class="md-h2">$1</div>');
    html = html.replace(/\*\*(.*?)\*\*/g, '<strong>$1</strong>');
    html = html.replace(/^\s*[\*\-•]\s+(.*$)/gm, '<div class="md-bullet">$1</div>');
    html = html.replace(/\n\n+/g, '<div class="md-spacer"></div>');
    html = html.replace(/\n/g, '<br>');
    return html;
}

function showInlineError(el, message) {
    if (!el) return;
    el.textContent = message;
    el.style.display = 'block';
}

function clearInlineError(el) {
    if (!el) return;
    el.textContent = '';
    el.style.display = 'none';
}

function loadAnalyticsIfConfigured() {
    const body = document.body;
    if (!body) return;
    const gaId = (body.dataset.gaId || '').trim();
    const plausibleDomain = (body.dataset.plausibleDomain || '').trim();

    if (gaId && !document.getElementById('tp-ga-script')) {
        const s = document.createElement('script');
        s.id = 'tp-ga-script';
        s.async = true;
        s.src = `https://www.googletagmanager.com/gtag/js?id=${encodeURIComponent(gaId)}`;
        document.head.appendChild(s);
        window.dataLayer = window.dataLayer || [];
        window.gtag = function gtag() {
            window.dataLayer.push(arguments);
        };
        window.gtag('js', new Date());
        window.gtag('config', gaId, { anonymize_ip: true });
    }

    if (plausibleDomain && !document.getElementById('tp-plausible-script')) {
        const p = document.createElement('script');
        p.id = 'tp-plausible-script';
        p.defer = true;
        p.dataset.domain = plausibleDomain;
        p.src = 'https://plausible.io/js/script.js';
        document.head.appendChild(p);
    }
}

/* ==========================================
   DYNAMIC WEATHER SKY & CLOUD ENGINE
   (HTML5 canvas: clear, partly_cloudy, cloudy,
    rain, thunderstorm, snow, fog)
   ========================================== */
function initWeatherSky() {
    const heroSection = document.getElementById('hero-section');
    const canvas = document.getElementById('weather-sky-canvas');
    if (!heroSection || !canvas) return null;

    const ctx = canvas.getContext('2d');
    if (!ctx) return null;

    const prefersReduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    let width = 1280;
    let height = 900;
    let condition = 'partly_cloudy';
    let windSpeed = 2.5;
    let rafId = null;
    let lastTs = performance.now();
    let lightningAlpha = 0;
    let nextLightningTs = performance.now() + 3800;
    let lightningBolt = null;

    function makeClouds(count) {
        const list = [];
        for (let i = 0; i < count; i++) {
            const scale = 0.65 + Math.random() * 0.85;
            const puffs = [];
            const puffCount = 4 + Math.floor(Math.random() * 3);
            for (let p = 0; p < puffCount; p++) {
                puffs.push({
                    ox: (p - (puffCount - 1) / 2) * 34 * scale + (Math.random() - 0.5) * 14,
                    oy: (Math.random() - 0.5) * 16 * scale - (p === Math.floor(puffCount / 2) ? 10 * scale : 0),
                    r: (28 + Math.random() * 24) * scale
                });
            }
            list.push({
                x: Math.random() * width,
                y: 40 + Math.random() * (height * 0.52),
                scale,
                speed: 8 + Math.random() * 14,
                puffs,
                layer: i % 2
            });
        }
        return list;
    }

    function makeParticles(count, type) {
        const arr = [];
        for (let i = 0; i < count; i++) {
            arr.push({
                x: Math.random() * width,
                y: Math.random() * height,
                len: type === 'rain' ? 12 + Math.random() * 14 : 2 + Math.random() * 3.2,
                speed: type === 'rain' ? 380 + Math.random() * 220 : 28 + Math.random() * 34,
                drift: (Math.random() - 0.5) * 28,
                phase: Math.random() * Math.PI * 2,
                alpha: type === 'rain' ? 0.35 + Math.random() * 0.35 : 0.45 + Math.random() * 0.45
            });
        }
        return arr;
    }

    let clouds = [];
    let raindrops = [];
    let snowflakes = [];
    let mistBands = [];

    function resize() {
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        width = Math.max(320, heroSection.clientWidth);
        height = Math.max(400, heroSection.clientHeight);
        canvas.width = Math.floor(width * dpr);
        canvas.height = Math.floor(height * dpr);
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        rebuildScene();
        if (prefersReduced) renderFrame(0, performance.now());
    }

    function rebuildScene() {
        const isMobile = width <= 600;
        if (condition === 'clear') {
            clouds = makeClouds(isMobile ? 2 : 3);
            raindrops = [];
            snowflakes = [];
            mistBands = [];
        } else if (condition === 'partly_cloudy') {
            clouds = makeClouds(isMobile ? 5 : 8);
            raindrops = [];
            snowflakes = [];
            mistBands = [];
        } else if (condition === 'cloudy') {
            clouds = makeClouds(isMobile ? 9 : 14);
            raindrops = [];
            snowflakes = [];
            mistBands = [];
        } else if (condition === 'rain') {
            clouds = makeClouds(isMobile ? 9 : 14);
            raindrops = makeParticles(isMobile ? 65 : 130, 'rain');
            snowflakes = [];
            mistBands = [];
        } else if (condition === 'thunderstorm') {
            clouds = makeClouds(isMobile ? 10 : 15);
            raindrops = makeParticles(isMobile ? 90 : 175, 'rain');
            snowflakes = [];
            mistBands = [];
        } else if (condition === 'snow') {
            clouds = makeClouds(isMobile ? 6 : 10);
            raindrops = [];
            snowflakes = makeParticles(isMobile ? 55 : 110, 'snow');
            mistBands = [];
        } else {
            // fog
            clouds = makeClouds(isMobile ? 4 : 6);
            raindrops = [];
            snowflakes = [];
            mistBands = [
                { y: height * 0.22, h: 120, speed: 9, offset: 0, alpha: 0.28 },
                { y: height * 0.42, h: 150, speed: 14, offset: 220, alpha: 0.34 },
                { y: height * 0.62, h: 180, speed: 11, offset: 480, alpha: 0.38 }
            ];
        }
    }

    function drawSunGlow(now) {
        const sx = width * 0.82;
        const sy = height * 0.16;
        const pulse = 1 + Math.sin(now * 0.0006) * 0.04;
        const grad = ctx.createRadialGradient(sx, sy, 14, sx, sy, 195 * pulse);
        grad.addColorStop(0, 'rgba(255, 244, 200, 0.78)');
        grad.addColorStop(0.28, 'rgba(255, 232, 166, 0.34)');
        grad.addColorStop(0.65, 'rgba(255, 224, 150, 0.08)');
        grad.addColorStop(1, 'rgba(255, 224, 150, 0)');
        ctx.fillStyle = grad;
        ctx.fillRect(0, 0, width, height);
    }

    function drawCloud(cloud, fillTop, fillBottom, alpha) {
        ctx.save();
        ctx.translate(cloud.x, cloud.y);
        ctx.globalAlpha = alpha;
        // Soft underside shadow
        ctx.fillStyle = fillBottom;
        cloud.puffs.forEach((p) => {
            ctx.beginPath();
            ctx.arc(p.ox, p.oy + 7 * cloud.scale, p.r * 0.98, 0, Math.PI * 2);
            ctx.fill();
        });
        // Lit cloud canopy
        ctx.fillStyle = fillTop;
        cloud.puffs.forEach((p) => {
            ctx.beginPath();
            ctx.arc(p.ox, p.oy, p.r, 0, Math.PI * 2);
            ctx.fill();
        });
        ctx.restore();
    }

    function buildBolt() {
        const pts = [];
        let bx = width * (0.15 + Math.random() * 0.7);
        let by = 0;
        pts.push([bx, by]);
        const segs = 6 + Math.floor(Math.random() * 3);
        for (let i = 0; i < segs; i++) {
            bx += (Math.random() - 0.5) * 70;
            by += (height * 0.55) / segs;
            pts.push([bx, by]);
        }
        return pts;
    }

    function renderFrame(dt, now) {
        ctx.clearRect(0, 0, width, height);

        const windFactor = Math.max(0.55, Math.min(2.6, windSpeed / 3.2));

        if (condition === 'clear') {
            drawSunGlow(now);
        }

        const paletteMap = {
            clear: { top: 'rgba(255,255,255,0.88)', bot: 'rgba(218,233,245,0.52)', alpha: 0.78 },
            partly_cloudy: { top: 'rgba(255,255,255,0.86)', bot: 'rgba(182,202,222,0.58)', alpha: 0.85 },
            cloudy: { top: 'rgba(210,218,226,0.88)', bot: 'rgba(116,130,145,0.72)', alpha: 0.9 },
            rain: { top: 'rgba(104,119,135,0.9)', bot: 'rgba(46,60,76,0.82)', alpha: 0.92 },
            thunderstorm: { top: 'rgba(78,90,106,0.94)', bot: 'rgba(28,36,48,0.88)', alpha: 0.94 },
            snow: { top: 'rgba(232,239,245,0.9)', bot: 'rgba(148,168,186,0.68)', alpha: 0.85 },
            fog: { top: 'rgba(226,234,235,0.55)', bot: 'rgba(164,180,184,0.42)', alpha: 0.65 }
        };
        const pal = paletteMap[condition] || paletteMap.partly_cloudy;

        clouds.forEach((c) => {
            c.x += c.speed * windFactor * dt;
            if (c.x - 180 * c.scale > width) {
                c.x = -180 * c.scale;
                c.y = 32 + Math.random() * (height * 0.48);
            }
            const layerAlpha = c.layer === 0 ? pal.alpha * 0.68 : pal.alpha;
            drawCloud(c, pal.top, pal.bot, layerAlpha);
        });

        // Mist / fog horizontal bands
        if (mistBands.length) {
            mistBands.forEach((b, idx) => {
                const shift = Math.sin(now * 0.00025 + idx) * 60;
                const g = ctx.createLinearGradient(0, b.y - b.h / 2, 0, b.y + b.h / 2);
                g.addColorStop(0, 'rgba(235, 241, 240, 0)');
                g.addColorStop(0.5, `rgba(235, 241, 240, ${b.alpha})`);
                g.addColorStop(1, 'rgba(235, 241, 240, 0)');
                ctx.fillStyle = g;
                ctx.fillRect(shift - 80, b.y - b.h / 2, width + 160, b.h);
            });
        }

        // Rain streaks
        if (raindrops.length) {
            const slant = 22 + windFactor * 26;
            ctx.lineWidth = condition === 'thunderstorm' ? 1.5 : 1.2;
            ctx.lineCap = 'round';
            raindrops.forEach((r) => {
                r.y += r.speed * dt;
                r.x -= slant * dt;
                if (r.y > height) {
                    r.y = -20;
                    r.x = Math.random() * (width + 120);
                }
                if (r.x < -30) r.x = width + 20;
                ctx.strokeStyle = `rgba(218, 234, 248, ${r.alpha})`;
                ctx.beginPath();
                ctx.moveTo(r.x, r.y);
                ctx.lineTo(r.x - slant * 0.04, r.y + r.len);
                ctx.stroke();
            });
        }

        // Falling snow
        if (snowflakes.length) {
            snowflakes.forEach((s) => {
                s.y += s.speed * dt;
                s.x += (Math.sin(now * 0.001 + s.phase) * 20 + windFactor * 10) * dt;
                if (s.y > height + 10) {
                    s.y = -10;
                    s.x = Math.random() * width;
                }
                if (s.x > width + 10) s.x = -10;
                ctx.fillStyle = `rgba(255, 255, 255, ${s.alpha})`;
                ctx.beginPath();
                ctx.arc(s.x, s.y, s.len, 0, Math.PI * 2);
                ctx.fill();
            });
        }

        // Thunderstorm lightning flash + bolt
        if (condition === 'thunderstorm') {
            if (now >= nextLightningTs) {
                lightningAlpha = 0.72;
                lightningBolt = buildBolt();
                nextLightningTs = now + 3200 + Math.random() * 4800;
            }
            if (lightningAlpha > 0.01) {
                ctx.fillStyle = `rgba(235, 242, 255, ${lightningAlpha * 0.28})`;
                ctx.fillRect(0, 0, width, height);
                if (lightningBolt) {
                    ctx.save();
                    ctx.strokeStyle = `rgba(255, 255, 255, ${lightningAlpha})`;
                    ctx.lineWidth = 2.4;
                    ctx.beginPath();
                    lightningBolt.forEach(([bx, by], i) => {
                        if (i === 0) ctx.moveTo(bx, by);
                        else ctx.lineTo(bx, by);
                    });
                    ctx.stroke();
                    ctx.restore();
                }
                lightningAlpha *= Math.pow(0.08, dt);
            }
        }
    }

    function loop(now) {
        const dt = Math.min(0.05, (now - lastTs) / 1000);
        lastTs = now;
        renderFrame(dt, now);
        rafId = requestAnimationFrame(loop);
    }

    resize();
    window.addEventListener('resize', resize);
    if (!prefersReduced) {
        rafId = requestAnimationFrame(loop);
    }

    return {
        setWeather(nextKey, nextWind) {
            const valid = ['clear', 'partly_cloudy', 'cloudy', 'rain', 'thunderstorm', 'snow', 'fog'];
            const resolved = valid.includes(nextKey) ? nextKey : 'partly_cloudy';
            if (typeof nextWind === 'number' && !Number.isNaN(nextWind)) {
                windSpeed = Math.max(0, nextWind);
            }
            heroSection.setAttribute('data-weather', resolved);
            if (resolved !== condition) {
                condition = resolved;
                rebuildScene();
            }
            if (prefersReduced) {
                renderFrame(0, performance.now());
            }
        }
    };
}

/* ==========================================
   WEBGL CHROMA-KEY GRASS HILLS SHADER
   (calm auto-wind sway; no cursor animation)
   ========================================== */
function initGrassHillsShader() {
    const container = document.querySelector('.hero-hills');
    const canvas = document.getElementById('hero-hills-canvas');
    const stillImg = document.getElementById('hero-hills-still');
    const video = document.getElementById('hero-hills-video');
    if (!container || !canvas || !stillImg) return;

    const prefersReduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    let gl = null;
    try {
        gl = canvas.getContext('webgl', { premultipliedAlpha: true, alpha: true }) ||
             canvas.getContext('experimental-webgl', { premultipliedAlpha: true, alpha: true });
    } catch (_err) {
        gl = null;
    }

    if (!gl) {
        container.classList.add('css-only');
        return;
    }

    const vertSrc = `
        attribute vec2 aPos;
        varying vec2 vUv;
        void main() {
            vUv = vec2((aPos.x + 1.0) * 0.5, 1.0 - (aPos.y + 1.0) * 0.5);
            gl_Position = vec4(aPos, 0.0, 1.0);
        }
    `;

    const fragSrc = `
        precision mediump float;
        varying vec2 vUv;
        uniform sampler2D uTexA;
        uniform sampler2D uTexB;
        uniform float uBlend;

        vec4 chromaKey(vec4 c) {
            float d = c.b - max(c.r, c.g);
            float alpha = 1.0 - smoothstep(0.05, 0.26, d);
            float blueClamped = min(c.b, max(c.r, c.g) + 0.02);
            return vec4(c.r * alpha, c.g * alpha, blueClamped * alpha, alpha);
        }

        void main() {
            vec4 ca = texture2D(uTexA, vUv);
            vec4 cb = texture2D(uTexB, vUv);
            vec4 mixed = mix(ca, cb, uBlend);
            gl_FragColor = chromaKey(mixed);
        }
    `;

    function compile(type, src) {
        const shader = gl.createShader(type);
        gl.shaderSource(shader, src);
        gl.compileShader(shader);
        if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
            gl.deleteShader(shader);
            return null;
        }
        return shader;
    }

    const vs = compile(gl.VERTEX_SHADER, vertSrc);
    const fs = compile(gl.FRAGMENT_SHADER, fragSrc);
    if (!vs || !fs) {
        container.classList.add('css-only');
        return;
    }

    const prog = gl.createProgram();
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
        container.classList.add('css-only');
        return;
    }
    gl.useProgram(prog);

    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    const posLoc = gl.getAttribLocation(prog, 'aPos');
    gl.enableVertexAttribArray(posLoc);
    gl.vertexAttribPointer(posLoc, 2, gl.FLOAT, false, 0, 0);

    const uTexA = gl.getUniformLocation(prog, 'uTexA');
    const uTexB = gl.getUniformLocation(prog, 'uTexB');
    const uBlend = gl.getUniformLocation(prog, 'uBlend');

    function resize() {
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        const w = Math.max(1, Math.floor(container.clientWidth * dpr));
        const h = Math.max(1, Math.floor(container.clientHeight * dpr));
        if (canvas.width !== w || canvas.height !== h) {
            canvas.width = w;
            canvas.height = h;
            gl.viewport(0, 0, w, h);
        }
    }
    resize();
    window.addEventListener('resize', resize);

    function createTextureFromSource(source) {
        try {
            const tex = gl.createTexture();
            gl.bindTexture(gl.TEXTURE_2D, tex);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
            gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
            return tex;
        } catch (_err) {
            return null;
        }
    }

    function drawFrame(texA, texB, blend) {
        gl.clearColor(0, 0, 0, 0);
        gl.clear(gl.COLOR_BUFFER_BIT);
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, texA);
        gl.uniform1i(uTexA, 0);
        gl.activeTexture(gl.TEXTURE1);
        gl.bindTexture(gl.TEXTURE_2D, texB || texA);
        gl.uniform1i(uTexB, 1);
        gl.uniform1f(uBlend, blend);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    }

    let stillTex = null;
    const cachedFrames = [];

    function onStillReady() {
        stillTex = createTextureFromSource(stillImg);
        if (!stillTex) {
            container.classList.add('fallback-mode');
            return;
        }
        drawFrame(stillTex, stillTex, 0);
    }

    stillImg.addEventListener('error', () => {
        container.classList.add('css-only');
    });

    if (stillImg.complete && stillImg.naturalWidth > 0) {
        onStillReady();
    } else {
        stillImg.addEventListener('load', onStillReady);
    }

    // Calm automatic wind loop using cached video frames (no cursor tracking)
    if (video && !prefersReduced) {
        let capturing = false;
        let lastCaptureTime = -1;

        function startRenderLoop() {
            const startTs = performance.now();
            function tick(now) {
                if (cachedFrames.length >= 2) {
                    const t = (now - startTs) / 1000;
                    const wave = 0.5 + 0.38 * Math.sin(t * 0.42) + 0.12 * Math.sin(t * 0.91);
                    const f = Math.max(0, Math.min(1, wave)) * (cachedFrames.length - 1);
                    const i0 = Math.floor(f);
                    const i1 = Math.min(cachedFrames.length - 1, i0 + 1);
                    drawFrame(cachedFrames[i0], cachedFrames[i1], f - i0);
                }
                requestAnimationFrame(tick);
            }
            requestAnimationFrame(tick);
        }

        function captureLoop() {
            if (!capturing) return;
            if (!video.paused && !video.ended && video.readyState >= 2) {
                if (video.currentTime - lastCaptureTime >= 0.14 && cachedFrames.length < 36) {
                    const tex = createTextureFromSource(video);
                    if (!tex) {
                        capturing = false;
                        return;
                    }
                    cachedFrames.push(tex);
                    lastCaptureTime = video.currentTime;
                }
            }
            if (video.ended || cachedFrames.length >= 36) {
                capturing = false;
                if (cachedFrames.length >= 2) {
                    startRenderLoop();
                }
                return;
            }
            requestAnimationFrame(captureLoop);
        }

        video.addEventListener('canplay', () => {
            if (capturing || cachedFrames.length > 0) return;
            capturing = true;
            video.play().then(() => {
                requestAnimationFrame(captureLoop);
            }).catch(() => {
                capturing = false;
            });
        }, { once: true });
    }
}

/* ==========================================
   HERO DASHBOARD WORKFLOW (draggable steps + zoom)
   ========================================== */
function initHeroWorkflow() {
    const canvas = document.getElementById('hd-canvas');
    const conn1 = document.getElementById('hd-conn-1');
    const conn2 = document.getElementById('hd-conn-2');
    const zoomIn = document.getElementById('hd-zoom-in');
    const zoomOut = document.getElementById('hd-zoom-out');
    const zoomLabel = document.getElementById('hd-zoom-label');
    const resetBtn = document.getElementById('hd-reset-nodes');
    const dragHint = document.getElementById('hd-drag-hint');
    const breadcrumbEl = document.getElementById('hd-breadcrumb-current');
    const statusTagEl = document.getElementById('hd-status-tag');
    const inspTitle = document.getElementById('hd-inspector-title');
    const inspText = document.getElementById('hd-inspector-text');
    const inspAction = document.getElementById('hd-inspector-action');

    const tabBtns = Array.from(document.querySelectorAll('[data-hd-tab]'));
    const tabPanels = Array.from(document.querySelectorAll('[data-hd-panel]'));

    const tabLabels = {
        workflow: 'Plan Blueprint',
        weather: 'Weather Check',
        soil: 'Seed & N-P-K',
        matcher: 'Crop Matcher'
    };

    const nodeDetails = {
        trigger: {
            title: 'Planting Window',
            text: 'Checks your crop against live local temperature, humidity, and rainfall.',
            actionLabel: 'Edit location',
            target: '#input-location'
        },
        soil: {
            title: 'Seed & N-P-K',
            text: 'Calculates target plant population (with 10% buffer) and exact N-P-K deficits.',
            actionLabel: 'Enter soil card',
            target: '#input-soil-n'
        },
        zones: {
            title: 'Zones & Budget',
            text: 'Splits acreage into crop and irrigation zones with estimated ₹ returns.',
            actionLabel: 'Open planner',
            target: '#planner'
        }
    };

    let selectedNodeKey = 'trigger';

    function jumpTo(selector) {
        const el = document.querySelector(selector);
        if (!el) return;
        el.scrollIntoView({ behavior: 'smooth', block: 'center' });
        if (el.matches('input, select, textarea, button')) {
            setTimeout(() => {
                try {
                    el.focus({ preventScroll: true });
                } catch (_err) {}
            }, 350);
        }
    }

    function updateInspector(key) {
        const info = nodeDetails[key] || nodeDetails.trigger;
        selectedNodeKey = key;
        if (inspTitle) inspTitle.textContent = info.title;
        if (inspText) inspText.textContent = info.text;
        if (inspAction) inspAction.textContent = info.actionLabel;
        if (canvas) {
            canvas.querySelectorAll('.hd-node').forEach((n) => {
                n.classList.toggle('hd-node-selected', n.dataset.node === key);
            });
        }
    }

    if (inspAction) {
        inspAction.addEventListener('click', () => {
            const info = nodeDetails[selectedNodeKey] || nodeDetails.trigger;
            jumpTo(info.target);
        });
    }

    // Sidebar tab switching
    tabBtns.forEach((btn) => {
        btn.addEventListener('click', () => {
            const tab = btn.dataset.hdTab;
            tabBtns.forEach((b) => {
                const isActive = b === btn;
                b.classList.toggle('hd-nav-active', isActive);
                b.setAttribute('aria-selected', isActive ? 'true' : 'false');
            });
            tabPanels.forEach((p) => {
                p.classList.toggle('hd-panel-active', p.dataset.hdPanel === tab);
            });
            if (breadcrumbEl && tabLabels[tab]) {
                breadcrumbEl.textContent = tabLabels[tab];
            }
            if (tab === 'workflow') {
                updateConnectors();
            }
            syncWorkspacePreview();
        });
    });

    // Quick-jump buttons inside subviews
    document.querySelectorAll('[data-hd-jump]').forEach((btn) => {
        btn.addEventListener('click', () => jumpTo(btn.dataset.hdJump));
    });

    // Sync workspace quick Crop Matcher selects with main #rec-soil / #rec-water
    const mainRecSoil = document.getElementById('rec-soil');
    const mainRecWater = document.getElementById('rec-water');
    const hdRecSoil = document.getElementById('hd-rec-soil');
    const hdRecWater = document.getElementById('hd-rec-water');
    const hdRunMatcher = document.getElementById('hd-run-matcher');
    const hdGpsBtn = document.getElementById('hd-gps-btn');

    if (mainRecSoil && hdRecSoil) {
        hdRecSoil.innerHTML = mainRecSoil.innerHTML;
        hdRecSoil.value = mainRecSoil.value;
        hdRecSoil.addEventListener('change', () => {
            mainRecSoil.value = hdRecSoil.value;
        });
        mainRecSoil.addEventListener('change', () => {
            hdRecSoil.value = mainRecSoil.value;
        });
    }

    if (mainRecWater && hdRecWater) {
        hdRecWater.innerHTML = mainRecWater.innerHTML;
        hdRecWater.value = mainRecWater.value;
        hdRecWater.addEventListener('change', () => {
            mainRecWater.value = hdRecWater.value;
        });
        mainRecWater.addEventListener('change', () => {
            hdRecWater.value = mainRecWater.value;
        });
    }

    if (hdRunMatcher) {
        hdRunMatcher.addEventListener('click', () => {
            document.getElementById('recommendations')?.scrollIntoView({ behavior: 'smooth' });
            document.getElementById('btn-run-matcher')?.click();
        });
    }

    if (hdGpsBtn) {
        hdGpsBtn.addEventListener('click', () => {
            document.getElementById('btn-detect-gps')?.click();
        });
    }

    window.syncWorkspacePreview = (weatherData = null, planLoaded = false) => {
        const loc = document.getElementById('input-location')?.value.trim();
        const crop = document.getElementById('input-crop')?.value.trim();
        const size = document.getElementById('input-land-size')?.value.trim();
        const unit = document.getElementById('input-land-unit')?.value || 'Acres';
        const soil = document.getElementById('input-soil-type')?.value || 'Auto-detect from location';
        const n = document.getElementById('input-soil-n')?.value.trim();
        const p = document.getElementById('input-soil-p')?.value.trim();
        const k = document.getElementById('input-soil-k')?.value.trim();
        const noSoil = document.getElementById('check-unknown-soil')?.checked;

        const wLoc = document.getElementById('hd-weather-loc');
        const wTemp = document.getElementById('hd-weather-temp');
        const wDesc = document.getElementById('hd-weather-desc');
        const sCrop = document.getElementById('hd-soil-crop');
        const sType = document.getElementById('hd-soil-type');
        const sNpk = document.getElementById('hd-soil-npk');

        if (wLoc) wLoc.textContent = loc || 'Not set yet';
        if (weatherData) {
            if (wTemp) wTemp.textContent = `${weatherData.temp}°C`;
            if (wDesc) wDesc.textContent = weatherData.description;
        }
        if (sCrop) {
            sCrop.textContent = crop ? `${crop}${size ? ` (${size} ${unit})` : ''}` : 'Not set yet';
        }
        if (sType) {
            sType.textContent = soil.split('(')[0].trim();
        }
        if (sNpk) {
            sNpk.textContent = noSoil || (!n && !p && !k)
                ? 'Regional baseline'
                : `${n || 0} / ${p || 0} / ${k || 0} kg/ac`;
        }

        const nTrigBody = document.getElementById('hd-node-trigger-body');
        const nSoilBody = document.getElementById('hd-node-soil-body');
        const nZonesBody = document.getElementById('hd-node-zones-body');
        if (nTrigBody) nTrigBody.textContent = loc ? `Location: ${loc}` : 'Checked against live local weather';
        if (nSoilBody) nSoilBody.textContent = crop ? `${crop} | ${soil.split('(')[0].trim()}` : 'Spacing math & soil card baseline';
        if (nZonesBody) nZonesBody.textContent = size ? `${size} ${unit} split & ₹ estimate` : 'Irrigation split & estimated ₹ plan';

        if (statusTagEl && planLoaded) {
            statusTagEl.textContent = 'Plan Loaded';
        }
    };

    // Keep preview synced while typing in the planner form
    ['input-crop', 'input-location', 'input-land-size', 'input-land-unit', 'input-soil-type', 'input-soil-n', 'input-soil-p', 'input-soil-k', 'check-unknown-soil'].forEach((id) => {
        const el = document.getElementById(id);
        if (el) {
            el.addEventListener('input', () => window.syncWorkspacePreview());
            el.addEventListener('change', () => window.syncWorkspacePreview());
        }
    });

    if (!canvas || !conn1 || !conn2) return;

    const nodes = Array.from(canvas.querySelectorAll('.hd-node'));
    const defaults = {
        trigger: { left: 24, top: 76 },
        soil: { left: 290, top: 18 },
        zones: { left: 290, top: 138 }
    };

    let zoom = 100;

    function applyZoom() {
        const mobileScale = window.innerWidth <= 560 ? 0.62 : 1;
        canvas.style.transform = `scale(${(zoom / 100) * mobileScale})`;
        if (zoomLabel) zoomLabel.textContent = `${zoom}%`;
    }

    function getNode(name) {
        return canvas.querySelector(`.hd-node[data-node="${name}"]`);
    }

    function updateConnectors() {
        const nTrig = getNode('trigger');
        const nSoil = getNode('soil');
        const nZones = getNode('zones');
        if (!nTrig || !nSoil || !nZones) return;

        function curve(from, to) {
            const x1 = from.offsetLeft + from.offsetWidth;
            const y1 = from.offsetTop + from.offsetHeight / 2;
            const x2 = to.offsetLeft;
            const y2 = to.offsetTop + to.offsetHeight / 2;
            const dx = Math.max(40, Math.abs(x2 - x1) * 0.55);
            return `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`;
        }

        conn1.setAttribute('d', curve(nTrig, nSoil));
        conn2.setAttribute('d', curve(nTrig, nZones));
    }

    nodes.forEach((node) => {
        let startX = 0;
        let startY = 0;
        let origLeft = 0;
        let origTop = 0;
        let active = false;
        let moved = false;

        node.addEventListener('click', () => {
            if (!moved) updateInspector(node.dataset.node);
        });

        node.addEventListener('keydown', (e) => {
            if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                updateInspector(node.dataset.node);
            }
        });

        node.addEventListener('pointerdown', (e) => {
            active = true;
            moved = false;
            updateInspector(node.dataset.node);
            node.classList.add('dragging');
            node.setPointerCapture(e.pointerId);
            startX = e.clientX;
            startY = e.clientY;
            origLeft = node.offsetLeft;
            origTop = node.offsetTop;
        });

        node.addEventListener('pointermove', (e) => {
            if (!active) return;
            const factor = (zoom / 100) * (window.innerWidth <= 560 ? 0.62 : 1);
            const dx = (e.clientX - startX) / factor;
            const dy = (e.clientY - startY) / factor;
            if (Math.abs(dx) > 3 || Math.abs(dy) > 3) {
                moved = true;
                if (dragHint) dragHint.classList.add('hidden');
            }
            const maxX = Math.max(0, canvas.clientWidth - node.offsetWidth);
            const maxY = Math.max(0, canvas.clientHeight - node.offsetHeight);
            node.style.left = `${Math.max(0, Math.min(maxX, origLeft + dx))}px`;
            node.style.top = `${Math.max(0, Math.min(maxY, origTop + dy))}px`;
            updateConnectors();
        });

        function endDrag(e) {
            if (!active) return;
            active = false;
            node.classList.remove('dragging');
            try {
                node.releasePointerCapture(e.pointerId);
            } catch (_err) {}
        }

        node.addEventListener('pointerup', endDrag);
        node.addEventListener('pointercancel', endDrag);
    });

    if (zoomIn) {
        zoomIn.addEventListener('click', () => {
            zoom = Math.min(110, zoom + 10);
            applyZoom();
        });
    }
    if (zoomOut) {
        zoomOut.addEventListener('click', () => {
            zoom = Math.max(70, zoom - 10);
            applyZoom();
        });
    }
    if (resetBtn) {
        resetBtn.addEventListener('click', () => {
            nodes.forEach((node) => {
                const pos = defaults[node.dataset.node];
                if (pos) {
                    node.style.left = `${pos.left}px`;
                    node.style.top = `${pos.top}px`;
                }
            });
            zoom = 100;
            if (dragHint) dragHint.classList.remove('hidden');
            applyZoom();
            updateConnectors();
        });
    }

    window.addEventListener('resize', () => {
        applyZoom();
        updateConnectors();
    });

    updateInspector('trigger');
    applyZoom();
    updateConnectors();
    window.syncWorkspacePreview();
}

document.addEventListener('DOMContentLoaded', () => {
    refreshIcons();
    const weatherSky = initWeatherSky();
    initGrassHillsShader();
    initHeroWorkflow();

    // ==========================================
    // 0A. LIVE LOCATION WEATHER SEARCH & SYNC
    // ==========================================
    const hwForm = document.getElementById('hero-weather-form');
    const hwInput = document.getElementById('hero-weather-input');
    const hwBtn = document.getElementById('hero-weather-btn');
    const hwGps = document.getElementById('hero-weather-gps');
    const hwStatus = document.getElementById('hero-weather-status');
    const hwMetrics = document.getElementById('hero-weather-metrics');
    const hwCity = document.getElementById('hw-city');
    const hwTemp = document.getElementById('hw-temp');
    const hwCond = document.getElementById('hw-cond');
    const hwExtra = document.getElementById('hw-extra');

    function applyLiveWeatherUI(weather) {
        if (!weather) return;
        if (weatherSky) {
            weatherSky.setWeather(weather.condition_key, weather.wind_speed);
        }
        if (hwCity) {
            hwCity.textContent = weather.country ? `${weather.city}, ${weather.country}` : weather.city;
        }
        if (hwTemp) hwTemp.textContent = `${weather.temp}°C`;
        if (hwCond) hwCond.textContent = weather.description || 'Current conditions';
        if (hwExtra) {
            const parts = [];
            if (weather.humidity !== null && weather.humidity !== undefined) parts.push(`Humidity ${weather.humidity}%`);
            if (weather.wind_speed !== null && weather.wind_speed !== undefined) parts.push(`Wind ${weather.wind_speed} m/s`);
            hwExtra.textContent = parts.join(' | ');
        }
        if (hwStatus) hwStatus.style.display = 'none';
        if (hwMetrics) hwMetrics.style.display = 'flex';
        if (typeof window.syncWorkspacePreview === 'function') {
            window.syncWorkspacePreview(weather, false);
        }
    }

    function showWeatherMessage(msg, isError = false) {
        if (hwMetrics) hwMetrics.style.display = 'none';
        if (hwStatus) {
            hwStatus.textContent = msg;
            hwStatus.classList.toggle('hw-error', isError);
            hwStatus.style.display = 'inline';
        }
    }

    let lastWeatherReqId = 0;
    window.fetchLiveWeather = async ({ location = '', lat = null, lon = null } = {}) => {
        const cleanLoc = (location || '').trim();
        if (!cleanLoc && (lat === null || lon === null)) return null;

        const reqId = ++lastWeatherReqId;
        showWeatherMessage(`Fetching live weather${cleanLoc ? ` for ${cleanLoc}` : ''}...`);
        if (hwBtn) {
            hwBtn.disabled = true;
            hwBtn.textContent = 'Loading...';
        }

        const qs = new URLSearchParams();
        if (lat !== null && lon !== null) {
            qs.set('lat', String(lat));
            qs.set('lon', String(lon));
            if (cleanLoc) qs.set('location', cleanLoc);
        } else {
            qs.set('location', cleanLoc);
        }

        try {
            const res = await fetch(`/api/weather?${qs.toString()}`);
            const data = await res.json().catch(() => ({}));
            if (reqId !== lastWeatherReqId) return null;

            if (res.ok && data.success && data.weather) {
                applyLiveWeatherUI(data.weather);
                return data.weather;
            }
            showWeatherMessage(data.error || 'Live weather unavailable for that location. Showing ambient sky.', true);
            return null;
        } catch (_err) {
            if (reqId !== lastWeatherReqId) return null;
            showWeatherMessage('Could not reach the weather service. Showing ambient sky.', true);
            return null;
        } finally {
            if (reqId === lastWeatherReqId && hwBtn) {
                hwBtn.disabled = false;
                hwBtn.textContent = 'Check Weather';
            }
        }
    };

    if (hwForm && hwInput) {
        hwForm.addEventListener('submit', async (e) => {
            e.preventDefault();
            const query = hwInput.value.trim();
            if (!query) {
                showWeatherMessage('Enter a city, district, or village name.', true);
                hwInput.focus();
                return;
            }
            const plannerLoc = document.getElementById('input-location');
            if (plannerLoc) {
                plannerLoc.value = query;
                activeFarmContext.lat = null;
                activeFarmContext.lon = null;
                if (typeof window.syncWorkspacePreview === 'function') window.syncWorkspacePreview();
            }
            await window.fetchLiveWeather({ location: query });
        });
    }

    if (hwGps) {
        hwGps.addEventListener('click', () => {
            document.getElementById('btn-detect-gps')?.click();
        });
    }

    // Sync hero sky weather when the planner location changes
    const plannerLocEl = document.getElementById('input-location');
    if (plannerLocEl) {
        plannerLocEl.addEventListener('change', () => {
            const val = plannerLocEl.value.trim();
            if (val && !val.startsWith('Detecting') && !val.startsWith('GPS:')) {
                if (hwInput) hwInput.value = val;
                window.fetchLiveWeather({ location: val });
            }
        });
    }

    // ==========================================
    // 0. COOKIE CONSENT & OPTIONAL ANALYTICS
    // ==========================================
    const cookieBanner = document.getElementById('cookie-banner');
    const cookieAccept = document.getElementById('cookie-accept-btn');
    const cookieDecline = document.getElementById('cookie-decline-btn');
    const savedConsent = localStorage.getItem('terraplan_consent');

    if (savedConsent === 'accepted') {
        loadAnalyticsIfConfigured();
    } else if (!savedConsent && cookieBanner) {
        cookieBanner.style.display = 'flex';
    }

    if (cookieAccept && cookieBanner) {
        cookieAccept.addEventListener('click', () => {
            localStorage.setItem('terraplan_consent', 'accepted');
            cookieBanner.style.display = 'none';
            loadAnalyticsIfConfigured();
        });
    }

    if (cookieDecline && cookieBanner) {
        cookieDecline.addEventListener('click', () => {
            localStorage.setItem('terraplan_consent', 'essential');
            cookieBanner.style.display = 'none';
        });
    }

    // ==========================================
    // 1. CHIP SELECTION & FORM CONTROLS
    // ==========================================
    const cropInput = document.getElementById('input-crop');

    window.selectCrop = (name) => {
        if (cropInput) cropInput.value = name;
    };

    document.querySelectorAll('.chip[data-crop]').forEach((chip) => {
        chip.addEventListener('click', () => {
            window.selectCrop(chip.getAttribute('data-crop'));
            if (typeof window.syncWorkspacePreview === 'function') window.syncWorkspacePreview();
        });
    });

    const unknownPriceCheck = document.getElementById('check-unknown-price');
    const priceInput = document.getElementById('input-market-price');
    if (unknownPriceCheck && priceInput) {
        unknownPriceCheck.addEventListener('change', (e) => {
            if (e.target.checked) {
                priceInput.value = 'Auto-Market Lookup';
                priceInput.disabled = true;
            } else {
                priceInput.value = '';
                priceInput.disabled = false;
            }
        });
    }

    const unknownSoilCheck = document.getElementById('check-unknown-soil');
    const soilN = document.getElementById('input-soil-n');
    const soilP = document.getElementById('input-soil-p');
    const soilK = document.getElementById('input-soil-k');

    if (unknownSoilCheck && soilN && soilP && soilK) {
        unknownSoilCheck.addEventListener('change', (e) => {
            const disabled = e.target.checked;
            soilN.disabled = disabled;
            soilP.disabled = disabled;
            soilK.disabled = disabled;
            if (disabled) {
                soilN.value = '';
                soilP.value = '';
                soilK.value = '';
            }
        });
    }

    // ==========================================
    // 2. GEOLOCATION AUTO-DETECT
    // ==========================================
    const detectBtn = document.getElementById('btn-detect-gps');
    const geoStatus = document.getElementById('location-geo-status');
    const locationInput = document.getElementById('input-location');

    if (detectBtn && locationInput && geoStatus) {
        detectBtn.addEventListener('click', () => {
            if (!navigator.geolocation) {
                geoStatus.innerText = 'Geolocation is not supported by this browser. Enter manually.';
                return;
            }

            geoStatus.innerText = 'Requesting device coordinates...';
            navigator.geolocation.getCurrentPosition(
                async (pos) => {
                    activeFarmContext.lat = pos.coords.latitude.toFixed(4);
                    activeFarmContext.lon = pos.coords.longitude.toFixed(4);

                    locationInput.value = 'Detecting area...';
                    geoStatus.innerText = 'Resolving coordinates to location...';

                    try {
                        const response = await fetch(
                            `https://nominatim.openstreetmap.org/reverse?format=json&lat=${activeFarmContext.lat}&lon=${activeFarmContext.lon}`
                        );
                        const data = await response.json();

                        const addr = data.address || {};
                        const area = addr.city || addr.town || addr.village || addr.county || 'Unknown Area';
                        const state = addr.state || '';

                        locationInput.value = state ? `${area}, ${state}` : area;
                        geoStatus.innerText = `Location set: ${area}`;
                        if (hwInput) hwInput.value = locationInput.value;
                        if (typeof window.fetchLiveWeather === 'function') {
                            window.fetchLiveWeather({
                                location: locationInput.value,
                                lat: activeFarmContext.lat,
                                lon: activeFarmContext.lon
                            });
                        }
                    } catch (error) {
                        console.error('Reverse geocoding failed:', error);
                        locationInput.value = `GPS: ${activeFarmContext.lat}, ${activeFarmContext.lon}`;
                        geoStatus.innerText = `Coordinates set (${activeFarmContext.lat}, ${activeFarmContext.lon})`;
                        if (typeof window.fetchLiveWeather === 'function') {
                            window.fetchLiveWeather({
                                lat: activeFarmContext.lat,
                                lon: activeFarmContext.lon
                            });
                        }
                    }
                },
                () => {
                    geoStatus.innerText = 'Location permission denied. Enter manually.';
                },
                { enableHighAccuracy: true, timeout: 8000 }
            );
        });
    }

    if (locationInput) {
        locationInput.addEventListener('input', () => {
            activeFarmContext.lat = null;
            activeFarmContext.lon = null;
            if (geoStatus) geoStatus.innerText = 'Provides local weather & climate context';
        });
    }

    // ==========================================
    // 3. GENERATE FARM PLAN EXECUTION
    // ==========================================
    const plannerForm = document.getElementById('farm-planner-form');
    const genButton = document.getElementById('btn-generate-plan');
    const resultsContainer = document.getElementById('results-display');
    const plannerError = document.getElementById('planner-error');
    const plannerWebsite = document.getElementById('planner-website');

    if (plannerForm) {
        plannerForm.addEventListener('submit', async (e) => {
            e.preventDefault();
            clearInlineError(plannerError);

            const cropVal = cropInput.value.trim();
            const locVal = locationInput.value.trim();
            const sizeRaw = document.getElementById('input-land-size').value.trim();
            const sizeNum = parseFloat(sizeRaw);

            if (!cropVal || cropVal.length > 80) {
                showInlineError(plannerError, 'Please enter a valid crop name (1 to 80 characters).');
                cropInput.focus();
                return;
            }
            if (!locVal || locVal.length > 120) {
                showInlineError(plannerError, 'Please enter a valid farm location (1 to 120 characters).');
                locationInput.focus();
                return;
            }
            if (isNaN(sizeNum) || sizeNum <= 0 || sizeNum > 100000) {
                showInlineError(plannerError, 'Please enter a valid land area between 0.01 and 100,000.');
                document.getElementById('input-land-size').focus();
                return;
            }

            activeFarmContext.crop = cropVal;
            activeFarmContext.location = locVal;
            activeFarmContext.soil_type = document.getElementById('input-soil-type').value;
            activeFarmContext.land_size = sizeRaw;
            activeFarmContext.land_unit = document.getElementById('input-land-unit').value;
            activeFarmContext.market_price = priceInput.value.trim() || 'Market Average';

            const inputN = parseFloat(soilN?.value);
            const inputP = parseFloat(soilP?.value);
            const inputK = parseFloat(soilK?.value);
            const unknownSoil = unknownSoilCheck?.checked || false;

            if (!unknownSoil) {
                const invalidNpk = [
                    ['Nitrogen (N)', inputN],
                    ['Phosphorus (P)', inputP],
                    ['Potassium (K)', inputK]
                ].find(([, v]) => !isNaN(v) && (v < 0 || v > 500));
                if (invalidNpk) {
                    showInlineError(plannerError, `${invalidNpk[0]} must be between 0 and 500 kg/acre.`);
                    return;
                }
            }

            activeFarmContext.used_soil_fallback =
                unknownSoil || (isNaN(inputN) && isNaN(inputP) && isNaN(inputK));

            if (activeFarmContext.used_soil_fallback) {
                const sType = activeFarmContext.soil_type.toLowerCase();
                if (sType.includes('black')) {
                    activeFarmContext.soil_n = 10;
                    activeFarmContext.soil_p = 8;
                    activeFarmContext.soil_k = 40;
                } else if (sType.includes('red') || sType.includes('yellow')) {
                    activeFarmContext.soil_n = 8;
                    activeFarmContext.soil_p = 5;
                    activeFarmContext.soil_k = 15;
                } else if (sType.includes('alluvial')) {
                    activeFarmContext.soil_n = 15;
                    activeFarmContext.soil_p = 10;
                    activeFarmContext.soil_k = 30;
                } else if (sType.includes('laterite')) {
                    activeFarmContext.soil_n = 10;
                    activeFarmContext.soil_p = 5;
                    activeFarmContext.soil_k = 10;
                } else {
                    activeFarmContext.soil_n = 10;
                    activeFarmContext.soil_p = 10;
                    activeFarmContext.soil_k = 20;
                }
            } else {
                activeFarmContext.soil_n = inputN || 0;
                activeFarmContext.soil_p = inputP || 0;
                activeFarmContext.soil_k = inputK || 0;
            }

            setButtonLabel(genButton, 'Calculating plan...');
            genButton.disabled = true;

            try {
                const response = await fetch('/api/analyze_farm', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        ...activeFarmContext,
                        website: plannerWebsite?.value || ''
                    })
                });

                const resData = await response.json().catch(() => ({}));
                setButtonLabel(genButton, 'Generate Farm Plan', 'arrow-right');
                genButton.disabled = false;

                if (response.ok && resData.success && resData.data) {
                    renderFarmDashboard(resData.data, resData.weather);
                    resultsContainer.style.display = 'block';
                    resultsContainer.scrollIntoView({ behavior: 'smooth' });
                } else {
                    showInlineError(
                        plannerError,
                        resData.error || 'Strategy calculation failed. Please check your inputs and try again.'
                    );
                }
            } catch (error) {
                console.error(error);
                setButtonLabel(genButton, 'Generate Farm Plan', 'arrow-right');
                genButton.disabled = false;
                showInlineError(plannerError, 'Failed to connect to TerraPlan servers. Please try again.');
            }
        });
    }

    // ==========================================
    // 4. DASHBOARD RENDERER & CHART.JS BINDING
    // ==========================================
    function renderFarmDashboard(data, weather) {
        document.getElementById('out-crop-title').innerText = `Plan: ${data.crop_overview.crop}`;
        document.getElementById('out-crop-subtitle').innerText = [
            `${activeFarmContext.land_size} ${activeFarmContext.land_unit}`,
            activeFarmContext.location,
            data.crop_overview.inferred_soil_type,
            `${data.crop_overview.season_category} (${data.crop_overview.total_duration_days})`
        ].join(' | ');

        document.getElementById('out-planting-status').innerText =
            data.recommended_start.suitability_status || 'Recommended window';

        if (weather) {
            document.getElementById('out-temp').innerText = `${weather.temp}°C`;
            document.getElementById('out-cond').innerText = weather.description;
            if (typeof applyLiveWeatherUI === 'function') {
                applyLiveWeatherUI(weather);
            }
        } else {
            document.getElementById('out-temp').innerText = '-';
            document.getElementById('out-cond').innerText = 'Seasonal averages applied';
        }

        document.getElementById('out-weather-impact').innerHTML =
            `<strong>Planting guide:</strong> ${escapeHtml(data.recommended_start.weather_based_rationale)}<br><br>` +
            `<strong>Current impact:</strong> ${escapeHtml(data.weather_impact.actionable_advice)}`;
        document.getElementById('out-irrigation-directive').innerHTML =
            `<strong>Irrigation adjustment:</strong> ${escapeHtml(data.weather_impact.irrigation_adjustment)}`;

        const trendEl = document.getElementById('out-market-trend');
        const trendValue = data.market_intelligence.current_trend || 'Stable';
        trendEl.innerText = trendValue;
        if (trendValue === 'Rising') {
            trendEl.className = 'trend-tag trend-up';
        } else if (trendValue === 'Falling') {
            trendEl.className = 'trend-tag trend-down';
        } else {
            trendEl.className = 'trend-tag trend-stable';
        }
        document.getElementById('out-market-price').innerText = data.market_intelligence.estimated_price_range;
        document.getElementById('out-market-reason').innerText = data.market_intelligence.trend_reason;

        document.getElementById('out-inv').innerText = data.economics.estimated_investment;
        document.getElementById('out-yield').innerText = data.economics.expected_yield;
        document.getElementById('out-rev').innerText = data.economics.estimated_revenue;
        document.getElementById('out-profit').innerText = data.economics.estimated_net_profit;

        document.getElementById('out-landprep').innerText = data.how_to_grow.land_preparation;

        // Seed population calculator
        let seedAreaSqM = parseFloat(activeFarmContext.land_size);
        const landUnit = activeFarmContext.land_unit.toLowerCase();
        if (landUnit.includes('acre')) seedAreaSqM *= 4046.86;
        else if (landUnit.includes('hectare')) seedAreaSqM *= 10000;
        else if (landUnit.includes('cent')) seedAreaSqM *= 40.47;
        else if (landUnit.includes('gunta')) seedAreaSqM *= 101.17;

        const spacingRaw = data.how_to_grow.spacing || '';
        const spacingText = spacingRaw.toLowerCase();
        const spacingEl = document.getElementById('out-spacing');

        try {
            const numbers = spacingText.match(/\d+(\.\d+)?/g);
            if (numbers && numbers.length >= 2) {
                let rowSpace = parseFloat(numbers[0]);
                let plantSpace = parseFloat(numbers[1]);

                if (spacingText.includes('cm')) {
                    rowSpace /= 100;
                    plantSpace /= 100;
                }

                const areaPerPlant = rowSpace * plantSpace;
                const exactPlants = Math.floor(seedAreaSqM / areaPerPlant);
                const totalSeeds = Math.floor(exactPlants * 1.1);

                const plantsRequired = exactPlants.toLocaleString('en-IN');
                const seedsToBuy = totalSeeds.toLocaleString('en-IN');

                spacingEl.innerHTML =
                    `${escapeHtml(spacingRaw)}` +
                    `<span class="seed-pop-highlight">Target plant population: ${plantsRequired} plants</span>` +
                    `<span class="seed-buffer-note">Buy ${seedsToBuy} seeds (includes 10% buffer)</span>`;
            } else {
                spacingEl.innerText = spacingRaw;
            }
        } catch (err) {
            spacingEl.innerText = spacingRaw;
            console.error('Could not parse spacing for seed calculation:', err);
        }

        // Fertilizer deficit calculator
        const fertList = document.getElementById('out-fertilizers');
        let areaAcres = parseFloat(activeFarmContext.land_size);
        const fertUnit = activeFarmContext.land_unit.toLowerCase();
        if (fertUnit.includes('hectare')) areaAcres *= 2.471;
        else if (fertUnit.includes('cent')) areaAcres *= 0.01;
        else if (fertUnit.includes('gunta')) areaAcres *= 0.025;
        else if (fertUnit.includes('meter')) areaAcres *= 0.000247;

        const cropReqs = {
            tomato: { n: 60, p: 32, k: 40 },
            cotton: { n: 48, p: 24, k: 24 },
            rice: { n: 40, p: 20, k: 20 },
            chilli: { n: 60, p: 24, k: 32 },
            maize: { n: 48, p: 24, k: 16 },
            default: { n: 50, p: 25, k: 25 }
        };

        const cropKey = activeFarmContext.crop.toLowerCase();
        const req = cropReqs[cropKey] || cropReqs.default;

        const deficitN = Math.max(0, (req.n - activeFarmContext.soil_n) * areaAcres).toFixed(1);
        const deficitP = Math.max(0, (req.p - activeFarmContext.soil_p) * areaAcres).toFixed(1);
        const deficitK = Math.max(0, (req.k - activeFarmContext.soil_k) * areaAcres).toFixed(1);

        let fertHTML = `<li class="notice-bar notice-risk"><strong>Application limit for ${areaAcres.toFixed(1)} acres</strong></li>`;

        if (activeFarmContext.used_soil_fallback) {
            const soilLabel = escapeHtml(activeFarmContext.soil_type.split('(')[0].trim());
            fertHTML += `<li class="notice-bar notice-warn"><strong>Note:</strong> No soil test supplied. Values use the regional baseline for <em>${soilLabel}</em>.</li>`;
        }

        fertHTML += `<li><strong>Nitrogen (N) deficit:</strong> ${deficitN} kg</li>`;
        fertHTML += `<li><strong>Phosphorus (P) deficit:</strong> ${deficitP} kg</li>`;
        fertHTML += `<li><strong>Potassium (K) deficit:</strong> ${deficitK} kg</li>`;

        if (parseFloat(deficitN) === 0 && parseFloat(deficitP) === 0 && parseFloat(deficitK) === 0) {
            fertHTML += '<li class="notice-bar notice-ok"><strong>Soil levels meet target:</strong> skip basal fertilizer application.</li>';
        }

        fertList.innerHTML = fertHTML;

        // Weather-driven pest & disease trigger
        const pestList = document.getElementById('out-pests');
        const tempVal = parseFloat(weather ? weather.temp : 25);
        const condString = (weather ? weather.description : 'clear').toLowerCase();

        let dynamicPestAlert = '';
        if (
            (condString.includes('rain') || condString.includes('cloud') || condString.includes('storm')) &&
            tempVal >= 20 &&
            tempVal <= 30
        ) {
            dynamicPestAlert =
                '<li class="notice-bar notice-warn"><strong>Weather alert:</strong> Humid, warm conditions raise fungal blight and mildew risk. Consider preventative fungicide protection.</li>';
        } else if (tempVal > 30 && (condString.includes('clear') || condString.includes('sun'))) {
            dynamicPestAlert =
                '<li class="notice-bar notice-warn"><strong>Weather alert:</strong> Dry heat raises risk of sucking pests (aphids, thrips, whiteflies). Check leaf undersides regularly.</li>';
        } else {
            dynamicPestAlert =
                '<li class="notice-bar notice-ok"><strong>Weather status:</strong> Conditions are moderate. Continue routine scouting.</li>';
        }

        pestList.innerHTML =
            dynamicPestAlert +
            (data.how_to_grow.pest_disease_management || []).map((p) => `<li>${escapeHtml(p)}</li>`).join('');

        const actionList = document.getElementById('out-actions');
        actionList.innerHTML = (data.action_checklist_today || [])
            .map((a) => `<li><i data-lucide="check" aria-hidden="true"></i><span>${escapeHtml(a)}</span></li>`)
            .join('');

        const timelineEl = document.getElementById('out-timeline-stages');
        timelineEl.innerHTML = (data.timeline_stages || [])
            .map(
                (stage) => `
            <div class="timeline-step">
                <div class="timeline-header-row">
                    <span class="timeline-week-pill">${escapeHtml(stage.stage)}</span>
                    ${stage.date_range ? `<span class="timeline-date-pill">${escapeHtml(stage.date_range)}</span>` : ''}
                </div>
                <h4>${escapeHtml(stage.title)}</h4>
                <p>${escapeHtml(stage.tasks)}</p>
            </div>`
            )
            .join('');

        const landDetailsEl = document.getElementById('out-land-details');
        landDetailsEl.innerHTML = (data.cultivation_zones || [])
            .map(
                (z) => `
            <div class="zone-row">
                <div class="zone-header">
                    <span class="zone-title">${escapeHtml(z.zone_name)} (${escapeHtml(z.area_allocated)})</span>
                    <span class="zone-pct">${escapeHtml(z.percentage)}%</span>
                </div>
                <div class="zone-meta">
                    <span><strong>Crop:</strong> ${escapeHtml(z.recommended_crop)}</span>
                    <span><strong>Irrigation:</strong> ${escapeHtml(z.irrigation_method)} (${escapeHtml(z.water_requirement)})</span>
                    <span><strong>Rationale:</strong> ${escapeHtml(z.rationale)}</span>
                </div>
            </div>`
            )
            .join('');

        renderLandChart(data.cultivation_zones || []);
        if (typeof window.syncWorkspacePreview === 'function') {
            window.syncWorkspacePreview(weather, true);
        }
        refreshIcons();
    }

    function renderLandChart(zoneData) {
        const ctx = document.getElementById('landDivisionChart').getContext('2d');
        if (landChartInstance) landChartInstance.destroy();

        const labels = zoneData.map((d) => `${d.zone_name}: ${d.recommended_crop}`);
        const percentages = zoneData.map((d) => d.percentage);

        landChartInstance = new Chart(ctx, {
            type: 'doughnut',
            data: {
                labels,
                datasets: [
                    {
                        data: percentages,
                        backgroundColor: ['#183049', '#254A73', '#1E6B47', '#557EA3', '#BBD0DF'],
                        borderWidth: 2,
                        borderColor: '#FFFFFF'
                    }
                ]
            },
            options: {
                responsive: true,
                maintainAspectRatio: false,
                plugins: { legend: { display: false } },
                cutout: '68%'
            }
        });
    }

    // ==========================================
    // 5. CROP MATCHER
    // ==========================================
    const matcherBtn = document.getElementById('btn-run-matcher');
    const matcherResults = document.getElementById('matcher-results');
    const matcherError = document.getElementById('matcher-error');
    const heroMatcherBtn = document.getElementById('hero-quick-match-btn');

    if (heroMatcherBtn) {
        heroMatcherBtn.addEventListener('click', () => {
            document.getElementById('recommendations').scrollIntoView({ behavior: 'smooth' });
        });
    }

    if (matcherBtn && matcherResults) {
        matcherBtn.addEventListener('click', async () => {
            clearInlineError(matcherError);
            setButtonLabel(matcherBtn, 'Evaluating...');
            matcherBtn.disabled = true;

            const sizeVal = document.getElementById('input-land-size').value.trim() || '5';
            const unitVal = document.getElementById('input-land-unit').value || 'Acres';

            const payload = {
                location: locationInput.value.trim() || 'Regional Agro-Zone',
                land_size: `${sizeVal} ${unitVal}`,
                soil_type: document.getElementById('rec-soil').value,
                water_source: document.getElementById('rec-water').value,
                website: plannerWebsite?.value || ''
            };

            try {
                const res = await fetch('/api/recommend_crops', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify(payload)
                });
                const data = await res.json().catch(() => ({}));
                matcherBtn.innerHTML = '<i data-lucide="search" aria-hidden="true"></i><span>Match Crops</span>';
                matcherBtn.disabled = false;
                refreshIcons();

                if (res.ok && data.recommendations) {
                    matcherResults.innerHTML = data.recommendations
                        .map(
                            (r) => `
                        <div class="match-row">
                            <div class="match-rank">0${escapeHtml(r.rank)}</div>
                            <div class="match-body">
                                <h3>${escapeHtml(r.crop)}</h3>
                                <p class="match-meta"><strong>Suitability:</strong> ${escapeHtml(r.suitability)} | <strong>Duration:</strong> ${escapeHtml(r.duration)} | <strong>Est. return:</strong> ${escapeHtml(r.estimated_margin)}</p>
                                <p class="match-rationale">${escapeHtml(r.rationale)}</p>
                            </div>
                            <button type="button" class="btn btn-outline match-plan-btn" data-crop="${escapeHtml(r.crop)}">Plan ${escapeHtml(r.crop)}</button>
                        </div>`
                        )
                        .join('');

                    matcherResults.querySelectorAll('.match-plan-btn').forEach((btn) => {
                        btn.addEventListener('click', () => {
                            window.selectCrop(btn.getAttribute('data-crop'));
                            document.getElementById('planner').scrollIntoView({ behavior: 'smooth' });
                        });
                    });

                    matcherResults.style.display = 'flex';
                } else {
                    showInlineError(matcherError, data.error || 'Failed to evaluate crop matches. Please try again.');
                }
            } catch (err) {
                console.error(err);
                matcherBtn.innerHTML = '<i data-lucide="search" aria-hidden="true"></i><span>Match Crops</span>';
                matcherBtn.disabled = false;
                refreshIcons();
                showInlineError(matcherError, 'Unable to reach TerraPlan servers. Please try again.');
            }
        });
    }

    // ==========================================
    // 6. CHAT DRAWER & ADVISOR LOGIC
    // ==========================================
    const advisorBtn = document.getElementById('open-advisor-btn');
    const closeDrawerBtn = document.getElementById('close-drawer-btn');
    const drawer = document.getElementById('advisor-drawer');
    const chatForm = document.getElementById('chat-drawer-form');
    const chatInput = document.getElementById('chat-user-input');
    const chatBox = document.getElementById('chat-history-box');

    if (advisorBtn && closeDrawerBtn && drawer) {
        advisorBtn.addEventListener('click', () => drawer.classList.add('open'));
        closeDrawerBtn.addEventListener('click', () => drawer.classList.remove('open'));
    }

    if (chatForm && chatInput && chatBox) {
        chatForm.addEventListener('submit', async (e) => {
            e.preventDefault();
            const text = chatInput.value.trim();
            if (!text || text.length > 1000) return;

            chatBox.innerHTML += `<div class="chat-msg user-msg">${escapeHtml(text)}</div>`;
            chatInput.value = '';
            chatBox.scrollTop = chatBox.scrollHeight;

            const loadId = `chat-load-${Date.now()}`;
            chatBox.innerHTML += `<div id="${loadId}" class="chat-msg ai-msg">Thinking...</div>`;
            chatBox.scrollTop = chatBox.scrollHeight;

            try {
                const response = await fetch('/api/chat', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        message: text,
                        farm_context: activeFarmContext,
                        history: chatHistory,
                        website: document.getElementById('chat-website')?.value || ''
                    })
                });
                const resData = await response.json().catch(() => ({}));
                document.getElementById(loadId)?.remove();

                if (resData.reply) {
                    chatHistory.push({ role: 'user', content: text });
                    chatHistory.push({ role: 'assistant', content: resData.reply });
                    chatBox.innerHTML += `<div class="chat-msg ai-msg">${cleanMarkdown(resData.reply)}</div>`;
                } else {
                    chatBox.innerHTML += `<div class="chat-msg ai-msg chat-error">${escapeHtml(resData.error || 'Unable to process message.')}</div>`;
                }
                chatBox.scrollTop = chatBox.scrollHeight;
            } catch (error) {
                console.error(error);
                document.getElementById(loadId)?.remove();
                chatBox.innerHTML += '<div class="chat-msg ai-msg chat-error">Unable to reach the advisor server.</div>';
            }
        });
    }

    // ==========================================
    // 7. KNOWLEDGE ACCORDION
    // ==========================================
    document.querySelectorAll('.accordion-header').forEach((header) => {
        header.addEventListener('click', () => {
            const item = header.closest('.accordion-item');
            const isOpen = item.classList.contains('open');

            document.querySelectorAll('.accordion-item').forEach((other) => {
                other.classList.remove('open');
                other.querySelector('.accordion-header')?.setAttribute('aria-expanded', 'false');
            });

            if (!isOpen) {
                item.classList.add('open');
                header.setAttribute('aria-expanded', 'true');
            }
        });
    });
});
