import os
import json
import time
import hashlib
import threading
import requests
from collections import defaultdict, deque
from datetime import datetime
from flask import Flask, render_template, request, jsonify, redirect, Response, url_for
from groq import Groq, AuthenticationError, RateLimitError, APIConnectionError
from dotenv import load_dotenv

load_dotenv()

app = Flask(__name__)
app.config["MAX_CONTENT_LENGTH"] = 64 * 1024  # 64 KB payload limit

# ----------------------------------------------------
# 1. CONFIGURATION & LAZY CLIENT INITIALIZATION
# ----------------------------------------------------
GROQ_MODEL = os.environ.get("GROQ_MODEL", "openai/gpt-oss-120b")
ALLOWED_LAND_UNITS = {"Acres", "Hectares", "Cents", "Guntas", "Square Meters"}
RATE_LIMIT_WINDOW_SEC = 60
RATE_LIMITS = {
    "analyze_farm": 15,
    "recommend_crops": 15,
    "chat": 30,
    "weather": 45,
}

_rate_lock = threading.Lock()
_rate_buckets = defaultdict(deque)


def get_groq_client():
    """Creates a Groq client using the runtime environment key."""
    api_key = (os.environ.get("GROQ_API_KEY") or "").strip()
    if not api_key:
        raise ValueError("Missing server API credential.")
    return Groq(api_key=api_key)


def get_weather_api_key():
    return (os.environ.get("WEATHER_API_KEY") or "").strip()


def _compute_asset_version():
    """Returns a short content hash of CSS/JS so deploys always bust browser caches."""
    h = hashlib.sha256()
    base_dir = os.path.dirname(os.path.abspath(__file__))
    for rel in ("static/css/style.css", "static/js/script.js"):
        full = os.path.join(base_dir, rel)
        try:
            with open(full, "rb") as f:
                h.update(f.read())
        except OSError:
            pass
    return h.hexdigest()[:10]


ASSET_VERSION = _compute_asset_version()


@app.context_processor
def inject_site_globals():
    ga_id = (os.environ.get("GA_MEASUREMENT_ID") or "").strip()
    plausible_domain = (os.environ.get("PLAUSIBLE_DOMAIN") or "").strip()
    base_url = request.url_root.rstrip("/")
    return {
        "site_url": base_url,
        "ga_measurement_id": ga_id,
        "plausible_domain": plausible_domain,
        "current_year": datetime.now().year,
        "asset_v": ASSET_VERSION,
    }


# ----------------------------------------------------
# 2. SECURITY HEADERS, HTTPS ENFORCEMENT & CACHING
# ----------------------------------------------------
def _is_local_host(host):
    bare = (host or "").split(":")[0].lower()
    return bare in {"localhost", "127.0.0.1", "::1"}


@app.before_request
def force_https():
    """Redirect plain HTTP traffic to HTTPS in production environments."""
    if app.debug or _is_local_host(request.host):
        return None
    forwarded_proto = request.headers.get("X-Forwarded-Proto", "")
    if forwarded_proto == "http" or (not forwarded_proto and not request.is_secure):
        secure_url = request.url.replace("http://", "https://", 1)
        return redirect(secure_url, code=301)
    return None


@app.after_request
def add_security_and_cache_headers(response):
    response.headers.setdefault("X-Content-Type-Options", "nosniff")
    response.headers.setdefault("X-Frame-Options", "DENY")
    response.headers.setdefault("Referrer-Policy", "strict-origin-when-cross-origin")
    response.headers.setdefault("Permissions-Policy", "geolocation=(self), camera=(), microphone=()")
    if not app.debug and not _is_local_host(request.host):
        response.headers.setdefault(
            "Strict-Transport-Security", "max-age=31536000; includeSubDomains"
        )
    if request.path.startswith("/static/"):
        if request.args.get("v"):
            response.headers["Cache-Control"] = "public, max-age=31536000, immutable"
        elif request.path.endswith((".css", ".js")):
            response.headers["Cache-Control"] = "no-cache, must-revalidate"
        else:
            response.headers["Cache-Control"] = "public, max-age=604800"
    return response


# ----------------------------------------------------
# 3. BOT PROTECTION (RATE LIMITING & HONEYPOT)
# ----------------------------------------------------
def _get_client_ip():
    forwarded = request.headers.get("X-Forwarded-For", "")
    if forwarded:
        return forwarded.split(",")[0].strip()
    return request.remote_addr or "unknown"


def is_rate_limited(bucket_name):
    limit = RATE_LIMITS.get(bucket_name, 20)
    key = f"{bucket_name}:{_get_client_ip()}"
    now = time.monotonic()
    with _rate_lock:
        dq = _rate_buckets[key]
        while dq and now - dq[0] > RATE_LIMIT_WINDOW_SEC:
            dq.popleft()
        if len(dq) >= limit:
            return True
        dq.append(now)
    return False


def is_honeypot_triggered(payload):
    trap = payload.get("website", "")
    return isinstance(trap, str) and trap.strip() != ""


# ----------------------------------------------------
# 4. INPUT VALIDATION HELPERS
# ----------------------------------------------------
def _parse_optional_float(value, field_name, min_val=None, max_val=None):
    if value is None or value == "":
        return None
    try:
        num = float(value)
    except (TypeError, ValueError):
        raise ValueError(f"{field_name} must be a valid number.")
    if min_val is not None and num < min_val:
        raise ValueError(f"{field_name} must be at least {min_val}.")
    if max_val is not None and num > max_val:
        raise ValueError(f"{field_name} must be at most {max_val}.")
    return num


def _handle_groq_exception(exc, context_label):
    print(f"{context_label}: {type(exc).__name__}: {exc}")
    if isinstance(exc, RateLimitError):
        return jsonify({
            "success": False,
            "error": "Service is busy right now. Please wait a minute and try again."
        }), 429
    if isinstance(exc, (APIConnectionError, AuthenticationError, ValueError)):
        return jsonify({
            "success": False,
            "error": "Plan generation is temporarily unavailable. Please try again shortly."
        }), 503
    if isinstance(exc, json.JSONDecodeError):
        return jsonify({
            "success": False,
            "error": "Received an incomplete response. Please try again."
        }), 502
    return jsonify({
        "success": False,
        "error": "Unable to generate your farm plan right now. Please try again."
    }), 500


# ----------------------------------------------------
# 5. LIVE WEATHER HELPER
# ----------------------------------------------------
def _map_owm_condition(weather_id, description=""):
    """Maps OpenWeatherMap condition IDs to TerraPlan sky visualization keys."""
    if isinstance(weather_id, int):
        if 200 <= weather_id < 300:
            return "thunderstorm"
        if 300 <= weather_id < 600:
            return "rain"
        if 600 <= weather_id < 700:
            return "snow"
        if 700 <= weather_id < 800:
            return "fog"
        if weather_id == 800:
            return "clear"
        if weather_id in (801, 802):
            return "partly_cloudy"
        if weather_id in (803, 804):
            return "cloudy"
    d = (description or "").lower()
    if any(k in d for k in ("thunder", "storm", "lightning")):
        return "thunderstorm"
    if any(k in d for k in ("snow", "sleet", "blizzard", "flurr")):
        return "snow"
    if any(k in d for k in ("rain", "drizzle", "shower")):
        return "rain"
    if any(k in d for k in ("fog", "mist", "haze", "smoke", "dust")):
        return "fog"
    if any(k in d for k in ("overcast", "broken cloud")):
        return "cloudy"
    if "cloud" in d:
        return "partly_cloudy"
    return "clear"


def _map_wmo_condition(code):
    """Maps Open-Meteo WMO weather codes to (condition_key, human_description)."""
    if code == 0:
        return "clear", "Clear Sky"
    if code == 1:
        return "clear", "Mainly Clear"
    if code == 2:
        return "partly_cloudy", "Partly Cloudy"
    if code == 3:
        return "cloudy", "Overcast"
    if code in (45, 48):
        return "fog", "Foggy"
    if code in (51, 53, 55, 56, 57):
        return "rain", "Light Drizzle"
    if code in (61, 63, 66):
        return "rain", "Rain"
    if code in (65, 67, 80, 81, 82):
        return "rain", "Rain Showers"
    if code in (71, 73, 75, 77, 85, 86):
        return "snow", "Snow"
    if code in (95, 96, 99):
        return "thunderstorm", "Thunderstorm"
    return "partly_cloudy", "Partly Cloudy"


def _fetch_open_meteo(location_name=None, lat=None, lon=None):
    """Free real-time fallback weather lookup via Open-Meteo (no API key required)."""
    city_label = (location_name or "").strip()
    country_code = ""

    try:
        if lat is None or lon is None:
            if not city_label:
                return None
            # Try full query first, then primary city segment before comma
            candidates = [city_label]
            if "," in city_label:
                candidates.append(city_label.split(",")[0].strip())
            resolved = None
            for query in candidates:
                if not query:
                    continue
                g_res = requests.get(
                    "https://geocoding-api.open-meteo.com/v1/search",
                    params={"name": query, "count": 1, "language": "en"},
                    timeout=5,
                )
                if g_res.status_code == 200:
                    results = (g_res.json() or {}).get("results") or []
                    if results:
                        resolved = results[0]
                        break
            if not resolved:
                return None
            lat = resolved.get("latitude")
            lon = resolved.get("longitude")
            city_label = resolved.get("name", city_label)
            country_code = resolved.get("country_code", "")

        w_res = requests.get(
            "https://api.open-meteo.com/v1/forecast",
            params={
                "latitude": lat,
                "longitude": lon,
                "current": "temperature_2m,relative_humidity_2m,weather_code,wind_speed_10m,rain",
                "wind_speed_unit": "ms",
            },
            timeout=5,
        )
        if w_res.status_code == 200:
            cur = (w_res.json() or {}).get("current") or {}
            wmo_code = cur.get("weather_code", 2)
            condition_key, desc = _map_wmo_condition(wmo_code)
            return {
                "city": city_label or "Selected Location",
                "country": country_code,
                "temp": cur.get("temperature_2m"),
                "humidity": cur.get("relative_humidity_2m"),
                "description": desc,
                "wind_speed": cur.get("wind_speed_10m"),
                "rain_1h": cur.get("rain", 0),
                "condition_key": condition_key,
            }
    except Exception as e:
        print(f"Open-Meteo Weather Error: {type(e).__name__}: {e}")
    return None


def fetch_weather_context(location_name=None, lat=None, lon=None):
    """Fetches real-time weather metrics via OpenWeatherMap, falling back to Open-Meteo."""
    weather_api_key = get_weather_api_key()
    if weather_api_key:
        try:
            params = {"appid": weather_api_key, "units": "metric"}
            if lat is not None and lon is not None:
                params["lat"] = lat
                params["lon"] = lon
            elif location_name:
                params["q"] = location_name
            else:
                return None

            res = requests.get(
                "https://api.openweathermap.org/data/2.5/weather",
                params=params,
                timeout=5,
            )
            if res.status_code == 200:
                data = res.json()
                w0 = (data.get("weather") or [{}])[0]
                desc = w0.get("description", "").title()
                return {
                    "city": data.get("name", location_name or "Unknown"),
                    "country": data.get("sys", {}).get("country", ""),
                    "temp": data.get("main", {}).get("temp"),
                    "humidity": data.get("main", {}).get("humidity"),
                    "description": desc,
                    "wind_speed": data.get("wind", {}).get("speed"),
                    "rain_1h": data.get("rain", {}).get("1h", 0),
                    "condition_key": _map_owm_condition(w0.get("id"), desc),
                }
        except Exception as e:
            print(f"Weather Fetch Error: {type(e).__name__}: {e}")

    return _fetch_open_meteo(location_name, lat, lon)


# ----------------------------------------------------
# 6. PAGE & SEO ROUTES
# ----------------------------------------------------
@app.route("/")
def index():
    return render_template("index.html")


@app.route("/privacy")
def privacy():
    return render_template("privacy.html")


@app.route("/terms")
def terms():
    return render_template("terms.html")


@app.route("/robots.txt")
def robots_txt():
    sitemap_url = f"{request.url_root.rstrip('/')}{url_for('sitemap_xml')}"
    body = f"""User-agent: *
Allow: /
Disallow: /api/

Sitemap: {sitemap_url}
"""
    return Response(body, mimetype="text/plain")


@app.route("/sitemap.xml")
def sitemap_xml():
    base = request.url_root.rstrip("/")
    today = datetime.now().strftime("%Y-%m-%d")
    pages = [
        (url_for("index"), "weekly", "1.0"),
        (url_for("privacy"), "monthly", "0.3"),
        (url_for("terms"), "monthly", "0.3"),
    ]
    urls = "".join(
        f"  <url>\n"
        f"    <loc>{base}{path}</loc>\n"
        f"    <lastmod>{today}</lastmod>\n"
        f"    <changefreq>{freq}</changefreq>\n"
        f"    <priority>{priority}</priority>\n"
        f"  </url>\n"
        for path, freq, priority in pages
    )
    xml = (
        '<?xml version="1.0" encoding="UTF-8"?>\n'
        '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n'
        f"{urls}"
        "</urlset>\n"
    )
    return Response(xml, mimetype="application/xml")


# ----------------------------------------------------
# 7. ERROR HANDLERS
# ----------------------------------------------------
@app.errorhandler(404)
def page_not_found(_error):
    if request.path.startswith("/api/"):
        return jsonify({"success": False, "error": "Endpoint not found."}), 404
    return render_template("404.html"), 404


@app.errorhandler(413)
def payload_too_large(_error):
    return jsonify({"success": False, "error": "Request payload is too large."}), 413


@app.errorhandler(500)
def internal_server_error(_error):
    if request.path.startswith("/api/"):
        return jsonify({"success": False, "error": "Internal server error."}), 500
    return render_template("404.html", is_server_error=True), 500


# ----------------------------------------------------
# 8. API ROUTES
# ----------------------------------------------------
@app.route("/api/weather", methods=["GET"])
def weather_lookup():
    """Returns live weather and normalized sky condition for a searched location."""
    if is_rate_limited("weather"):
        return jsonify({"success": False, "error": "Too many weather requests. Please wait a moment."}), 429

    location = (request.args.get("location") or "").strip()
    if len(location) > 120:
        return jsonify({"success": False, "error": "Location name is too long."}), 400

    try:
        lat = _parse_optional_float(request.args.get("lat"), "Latitude", min_val=-90, max_val=90)
        lon = _parse_optional_float(request.args.get("lon"), "Longitude", min_val=-180, max_val=180)
    except ValueError as val_err:
        return jsonify({"success": False, "error": str(val_err)}), 400

    if not location and (lat is None or lon is None):
        return jsonify({"success": False, "error": "Please enter a location name."}), 400

    weather_data = fetch_weather_context(location or None, lat, lon)
    if not weather_data:
        return jsonify({
            "success": False,
            "error": "Could not find live weather for that location. Check the spelling and try again."
        }), 404

    return jsonify({"success": True, "weather": weather_data})


@app.route("/api/analyze_farm", methods=["POST"])
def analyze_farm():
    """Generates a structured agricultural strategy with dynamic zoning and water planning."""
    if is_rate_limited("analyze_farm"):
        return jsonify({"success": False, "error": "Too many requests. Please wait a minute and try again."}), 429

    payload = request.get_json(silent=True) or {}
    if is_honeypot_triggered(payload):
        return jsonify({"success": False, "error": "Invalid submission."}), 400

    crop = str(payload.get("crop", "")).strip()
    location = str(payload.get("location", "")).strip()
    soil_type = str(payload.get("soil_type", "Auto-Detect")).strip()[:120]
    land_unit = str(payload.get("land_unit", "Acres")).strip()
    market_price = str(payload.get("market_price", "Market Average")).strip()[:80] or "Market Average"

    if not crop or len(crop) > 80:
        return jsonify({"success": False, "error": "Please enter a valid crop name (1–80 characters)."}), 400
    if not location or len(location) > 120:
        return jsonify({"success": False, "error": "Please enter a valid farm location (1–120 characters)."}), 400
    if land_unit not in ALLOWED_LAND_UNITS:
        return jsonify({"success": False, "error": "Please choose a supported land area unit."}), 400

    try:
        land_size = _parse_optional_float(payload.get("land_size"), "Land area", min_val=0.01, max_val=100000)
        if land_size is None:
            raise ValueError("Land area is required.")
        lat = _parse_optional_float(payload.get("lat"), "Latitude", min_val=-90, max_val=90)
        lon = _parse_optional_float(payload.get("lon"), "Longitude", min_val=-180, max_val=180)
        _parse_optional_float(payload.get("soil_n"), "Nitrogen (N)", min_val=0, max_val=500)
        _parse_optional_float(payload.get("soil_p"), "Phosphorus (P)", min_val=0, max_val=500)
        _parse_optional_float(payload.get("soil_k"), "Potassium (K)", min_val=0, max_val=500)
    except ValueError as val_err:
        return jsonify({"success": False, "error": str(val_err)}), 400

    current_date_str = datetime.now().strftime("%d %B %Y")

    weather_data = fetch_weather_context(location, lat, lon)
    weather_summary_str = (
        f"{weather_data['temp']}°C, {weather_data['humidity']}% humidity, {weather_data['description']}, Wind: {weather_data['wind_speed']} m/s"
        if weather_data else "Seasonal regional averages apply"
    )

    system_prompt = f"""You are TerraPlan's Senior Agricultural Intelligence Engine specialized in Indian agronomy.

MANDATES:
1. CURRENCY: All financial figures MUST strictly be in Indian Rupees (₹ / INR).
2. SOIL AUTO-DETECT: If the user passes 'Auto-Detect', scientifically infer the dominant soil type for the given location and state it in 'inferred_soil_type'.
3. WEATHER-GUIDED PLANTING: Explicitly use the provided weather data to justify the 'recommended_start' window.
4. TIMELINE: Anchor the timeline starting from the true agronomic recommended sowing date relative to today ({current_date_str}).
5. CULTIVATION ZONING & IRRIGATION: Scale the farmer's total land ({land_size} {land_unit}) and divide it into manageable cultivation zones. Recommend complementary crops for rotation/borders, and determine the exact irrigation method and daily/weekly water requirement for each zone based on soil and weather.

Analyze the parameters and output a STRICT JSON object matching this schema:
{{
  "crop_overview": {{
    "crop": string,
    "variety_suggestions": [string],
    "inferred_soil_type": string,
    "season_category": string,
    "total_duration_days": string
  }},
  "recommended_start": {{
    "window": string,
    "suitability_status": string,
    "weather_based_rationale": string
  }},
  "how_to_grow": {{
    "land_preparation": string,
    "seed_rate_per_unit": string,
    "spacing": string,
    "fertilizer_schedule": [string],
    "pest_disease_management": [string]
  }},
  "cultivation_zones": [
    {{
      "zone_name": "e.g., Zone A - Main Commercial",
      "recommended_crop": string,
      "percentage": number,
      "area_allocated": string,
      "irrigation_method": string,
      "water_requirement": "e.g., 40,000 Liters/week",
      "rationale": string
    }}
  ],
  "timeline_stages": [
    {{"stage": "Week 1–2", "date_range": string, "title": string, "tasks": string}},
    {{"stage": "Week 3–4", "date_range": string, "title": string, "tasks": string}},
    {{"stage": "Week 5–8", "date_range": string, "title": string, "tasks": string}},
    {{"stage": "Week 9–12", "date_range": string, "title": string, "tasks": string}},
    {{"stage": "Week 13+", "date_range": string, "title": string, "tasks": string}}
  ],
  "weather_impact": {{
    "current_conditions": string,
    "actionable_advice": string,
    "irrigation_adjustment": string
  }},
  "risk_alerts": [string],
  "market_intelligence": {{
    "current_trend": "Rising" | "Falling" | "Stable",
    "trend_reason": string,
    "estimated_price_range": string
  }},
  "economics": {{
    "estimated_investment": string,
    "expected_yield": string,
    "estimated_revenue": string,
    "estimated_net_profit": string,
    "profit_per_unit": string
  }},
  "action_checklist_today": [string]
}}"""

    user_query = f"""Farm Parameters:
- Target Crop: {crop}
- Farm Location: {location}
- User Selected Soil: {soil_type}
- Total Land: {land_size} {land_unit}
- User Provided Price: {market_price}
- Current Reference Date: {current_date_str}
- Current Local Weather Metrics: {weather_summary_str}
- Currency: Indian Rupees (₹)"""

    try:
        client = get_groq_client()
        response = client.chat.completions.create(
            model=GROQ_MODEL,
            messages=[
                {"role": "system", "content": system_prompt},
                {"role": "user", "content": user_query},
            ],
            response_format={"type": "json_object"},
        )
        plan_json = json.loads(response.choices[0].message.content)
        return jsonify({"success": True, "data": plan_json, "weather": weather_data})
    except Exception as e:
        return _handle_groq_exception(e, "Engine Generation Error")


@app.route("/api/chat", methods=["POST"])
def chat():
    """Stateful agronomic advisor chat supporting active farm context."""
    if is_rate_limited("chat"):
        return jsonify({"reply": "Too many messages sent. Please wait a minute and try again."}), 429

    payload = request.get_json(silent=True) or {}
    if is_honeypot_triggered(payload):
        return jsonify({"error": "Invalid submission."}), 400

    user_message = str(payload.get("message", "")).strip()
    farm_context = payload.get("farm_context") if isinstance(payload.get("farm_context"), dict) else {}
    raw_history = payload.get("history") if isinstance(payload.get("history"), list) else []

    if not user_message:
        return jsonify({"error": "Message is required."}), 400
    if len(user_message) > 1000:
        return jsonify({"error": "Message must be 1,000 characters or fewer."}), 400

    context_str = (
        f"Active Farm Context: Crop: {str(farm_context.get('crop') or 'Not selected')[:80]}, "
        f"Location: {str(farm_context.get('location') or 'General')[:120]}, "
        f"Soil: {str(farm_context.get('soil_type') or 'General')[:120]}, "
        f"Size: {str(farm_context.get('land_size') or '1')[:20]} {str(farm_context.get('land_unit') or 'Acres')[:20]}."
    )

    system_prompt = f"""You are TerraPlan's Interactive Agricultural Advisor.
{context_str}

STRICT RESPONSE GUIDELINES:
1. Provide ultra-concise, direct, and practical agricultural guidance (2 to 4 bullet points maximum).
2. NEVER output markdown tables (do NOT use '|---|' or table formatting).
3. Use simple bolding (**key point**) and bullet points (•).
4. All costs and prices must strictly be in Indian Rupees (₹).
5. Elaborate in depth ONLY if the user explicitly asks for detailed explanations."""

    messages = [{"role": "system", "content": system_prompt}]
    for msg in raw_history[-8:]:
        if isinstance(msg, dict) and msg.get("role") in {"user", "assistant"} and isinstance(msg.get("content"), str):
            messages.append({"role": msg["role"], "content": msg["content"][:2000]})
    messages.append({"role": "user", "content": user_message})

    try:
        client = get_groq_client()
        response = client.chat.completions.create(
            model=GROQ_MODEL,
            messages=messages,
        )
        return jsonify({"reply": response.choices[0].message.content})
    except ValueError as e:
        print(f"Chat Config Error: {e}")
        return jsonify({"reply": "The advisor is temporarily unavailable. Please try again shortly."}), 503
    except AuthenticationError as e:
        print(f"Chat Auth Error: {e}")
        return jsonify({"reply": "The advisor is temporarily unavailable. Please try again shortly."}), 503
    except RateLimitError as e:
        print(f"Chat Rate Limit Error: {e}")
        return jsonify({"reply": "Too many requests right now. Please wait a minute and try again."}), 429
    except Exception as e:
        print(f"Chat Error: {type(e).__name__}: {e}")
        return jsonify({"reply": "Unable to reach the advisor right now. Please try again."}), 500


@app.route("/api/recommend_crops", methods=["POST"])
def recommend_crops():
    """Returns top 3 suitable crops based on soil, location, and seasonal parameters in INR (₹)."""
    if is_rate_limited("recommend_crops"):
        return jsonify({"error": "Too many requests. Please wait a minute and try again."}), 429

    payload = request.get_json(silent=True) or {}
    if is_honeypot_triggered(payload):
        return jsonify({"error": "Invalid submission."}), 400

    location = str(payload.get("location", "General Region")).strip()[:120] or "General Region"
    land_size = str(payload.get("land_size", "1 Acre")).strip()[:40] or "1 Acre"
    water_source = str(payload.get("water_source", "Borewell / Canal")).strip()[:120]
    soil_type = str(payload.get("soil_type", "Loamy / Black Soil")).strip()[:120]

    system_prompt = """You are an Agricultural Crop Selection Consultant for Indian farmers.
Evaluate location, soil, and water availability.
All margins and return figures MUST strictly be in Indian Rupees (₹ per acre / quintal).
Return a STRICT JSON object formatted as:
{
  "recommendations": [
    {
      "rank": 1,
      "crop": string,
      "suitability": "High" | "Medium-High",
      "duration": string,
      "estimated_margin": string,
      "rationale": string
    }
  ]
}"""

    query = f"Location: {location}, Size: {land_size}, Water Source: {water_source}, Soil: {soil_type}."

    try:
        client = get_groq_client()
        response = client.chat.completions.create(
            model=GROQ_MODEL,
            messages=[
                {"role": "system", "content": system_prompt},
                {"role": "user", "content": query},
            ],
            response_format={"type": "json_object"},
        )
        return jsonify(json.loads(response.choices[0].message.content))
    except Exception as e:
        return _handle_groq_exception(e, "Crop Matcher Error")


if __name__ == "__main__":
    app.run(debug=True, port=5000)
