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
        return items.length ? `• ${items.join(' — ')}` : '';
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

document.addEventListener('DOMContentLoaded', () => {
    refreshIcons();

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
                    } catch (error) {
                        console.error('Reverse geocoding failed:', error);
                        locationInput.value = `GPS: ${activeFarmContext.lat}, ${activeFarmContext.lon}`;
                        geoStatus.innerText = `Coordinates set (${activeFarmContext.lat}, ${activeFarmContext.lon})`;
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

    if (plannerForm) {
        plannerForm.addEventListener('submit', async (e) => {
            e.preventDefault();

            activeFarmContext.crop = cropInput.value.trim();
            activeFarmContext.location = locationInput.value.trim();
            activeFarmContext.soil_type = document.getElementById('input-soil-type').value;
            activeFarmContext.land_size = document.getElementById('input-land-size').value.trim();
            activeFarmContext.land_unit = document.getElementById('input-land-unit').value;
            activeFarmContext.market_price = priceInput.value.trim() || 'Market Average';

            const inputN = parseFloat(soilN?.value);
            const inputP = parseFloat(soilP?.value);
            const inputK = parseFloat(soilK?.value);
            const unknownSoil = unknownSoilCheck?.checked || false;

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
                    body: JSON.stringify(activeFarmContext)
                });

                const resData = await response.json();
                setButtonLabel(genButton, 'Generate Farm Plan', 'arrow-right');
                genButton.disabled = false;

                if (resData.success && resData.data) {
                    renderFarmDashboard(resData.data, resData.weather);
                    resultsContainer.style.display = 'block';
                    resultsContainer.scrollIntoView({ behavior: 'smooth' });
                } else {
                    alert('Strategy calculation failed. Please check your inputs.');
                }
            } catch (error) {
                console.error(error);
                setButtonLabel(genButton, 'Generate Farm Plan', 'arrow-right');
                genButton.disabled = false;
                alert('Failed to connect to TerraPlan servers.');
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
        ].join(' · ');

        document.getElementById('out-planting-status').innerText =
            data.recommended_start.suitability_status || 'Recommended window';

        if (weather) {
            document.getElementById('out-temp').innerText = `${weather.temp}°C`;
            document.getElementById('out-cond').innerText = weather.description;
        } else {
            document.getElementById('out-temp').innerText = '—';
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
        refreshIcons();
    }

    function renderLandChart(zoneData) {
        const ctx = document.getElementById('landDivisionChart').getContext('2d');
        if (landChartInstance) landChartInstance.destroy();

        const labels = zoneData.map((d) => `${d.zone_name} — ${d.recommended_crop}`);
        const percentages = zoneData.map((d) => d.percentage);

        landChartInstance = new Chart(ctx, {
            type: 'doughnut',
            data: {
                labels,
                datasets: [
                    {
                        data: percentages,
                        backgroundColor: ['#1d5c3e', '#2f7352', '#528a6c', '#80ad95', '#b8d1c2'],
                        borderWidth: 2,
                        borderColor: '#fcfbf8'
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
    const heroMatcherBtn = document.getElementById('hero-quick-match-btn');

    if (heroMatcherBtn) {
        heroMatcherBtn.addEventListener('click', () => {
            document.getElementById('recommendations').scrollIntoView({ behavior: 'smooth' });
        });
    }

    if (matcherBtn && matcherResults) {
        matcherBtn.addEventListener('click', async () => {
            setButtonLabel(matcherBtn, 'Evaluating...');
            matcherBtn.disabled = true;

            const sizeVal = document.getElementById('input-land-size').value.trim() || '5';
            const unitVal = document.getElementById('input-land-unit').value || 'Acres';

            const payload = {
                location: locationInput.value.trim() || 'Regional Agro-Zone',
                land_size: `${sizeVal} ${unitVal}`,
                soil_type: document.getElementById('rec-soil').value,
                water_source: document.getElementById('rec-water').value
            };

            try {
                const res = await fetch('/api/recommend_crops', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify(payload)
                });
                const data = await res.json();
                matcherBtn.innerHTML = '<i data-lucide="search" aria-hidden="true"></i><span>Match Crops</span>';
                matcherBtn.disabled = false;
                refreshIcons();

                if (data.recommendations) {
                    matcherResults.innerHTML = data.recommendations
                        .map(
                            (r) => `
                        <div class="match-row">
                            <div class="match-rank">0${escapeHtml(r.rank)}</div>
                            <div class="match-body">
                                <h3>${escapeHtml(r.crop)}</h3>
                                <p class="match-meta"><strong>Suitability:</strong> ${escapeHtml(r.suitability)} · <strong>Duration:</strong> ${escapeHtml(r.duration)} · <strong>Est. return:</strong> ${escapeHtml(r.estimated_margin)}</p>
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
                }
            } catch (err) {
                console.error(err);
                matcherBtn.innerHTML = '<i data-lucide="search" aria-hidden="true"></i><span>Match Crops</span>';
                matcherBtn.disabled = false;
                refreshIcons();
                alert('Failed to evaluate crop matches.');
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
            if (!text) return;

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
                        history: chatHistory
                    })
                });
                const resData = await response.json();
                document.getElementById(loadId)?.remove();

                chatHistory.push({ role: 'user', content: text });
                chatHistory.push({ role: 'assistant', content: resData.reply });

                chatBox.innerHTML += `<div class="chat-msg ai-msg">${cleanMarkdown(resData.reply)}</div>`;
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
