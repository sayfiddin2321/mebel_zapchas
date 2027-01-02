"""
Universal ko'p kalitli va ko'p provayderli AI yuklama taqsimlagichi (Load Balancer & Failover).

Qoidalar:
1. Istalgancha pullik yoki bepul AI kaliti ulanadi: Gemini, Groq, OpenAI, Anthropic Claude,
   DeepSeek, xAI Grok, Mistral, Cerebras, Together, OpenRouter hamda istalgan OpenAI-mos Custom AI.
2. Teng ustuvorlikdagi (priority) BARCHA faol kalitlar o'rtasida so'rovlar qat'iy teng
   (thread-safe + cache atomic Round-Robin) taqsimlanadi — bir vaqtda 100 ta do'kon ishlasa ham
   so'rovlar 1-kalit -> 2-kalit -> 3-kalit -> ... -> N-kalit bo'ylab teng aylanadi!
3. Bitta kalit 429/503/kvota/tarmoq xatosi bersa, avtomatik tanaffusga (cooldown) qo'yiladi va
   darhol keyingi kalit / provayderga o'tiladi — savdo hech qachon to'xtamaydi!
"""
from __future__ import annotations

import base64
import io
import json
import logging
import queue
import re
import threading
import time
import wave
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from datetime import timedelta

import requests
from django.conf import settings
from django.core.cache import cache
from django.db.models import F, Q
from django.utils import timezone

logger = logging.getLogger(__name__)

# Ulanish ochiq turadi: har gapda qaytadan ulanish (TLS) 0.3-0.5 soniya olardi
HTTP = requests.Session()
HTTP.mount("https://", requests.adapters.HTTPAdapter(pool_connections=20, pool_maxsize=32))

_LISTENERS = ThreadPoolExecutor(max_workers=32, thread_name_prefix="ovoz")

_RR_LOCK = threading.Lock()
_RR_LOCAL: dict[str, int] = {}

PROVIDER_CATALOG: dict[str, dict] = {
    "OVOZAI": {
        "label": "OvozAI (O'zbekcha ovoz)",
        "base_url": "https://api.ovozai.uz/v1",
        "default_model": "ovozai-transcribe",
        "fallbacks": ("ovozai-transcribe",),
        "whisper_model": "ovozai-transcribe",
        "capabilities": ["audio"],
    },
    "GEMINI": {
        "label": "Google Gemini",
        "base_url": "",
        "default_model": "gemini-3.5-flash-lite",
        "fallbacks": ("gemini-3.5-flash-lite", "gemini-3.1-flash-lite", "gemini-helium"),
        "vision_model": "gemini-3.5-flash-lite",
        "capabilities": ["json", "audio", "vision", "web_search"],
    },
    "GROQ": {
        "label": "Groq",
        "base_url": "https://api.groq.com/openai/v1",
        "default_model": "openai/gpt-oss-120b",
        "fallbacks": ("openai/gpt-oss-120b", "openai/gpt-oss-20b"),
        "whisper_model": "whisper-large-v3",
        "capabilities": ["json", "audio"],
    },
    "OPENAI": {
        "label": "OpenAI (ChatGPT)",
        "base_url": "https://api.openai.com/v1",
        "default_model": "gpt-4o-mini",
        "fallbacks": ("gpt-4o-mini", "gpt-4.1-mini"),
        "vision_model": "gpt-4o-mini",
        "whisper_model": "whisper-1",
        "capabilities": ["json", "audio", "vision"],
    },
    "ANTHROPIC": {
        "label": "Anthropic Claude",
        "base_url": "https://api.anthropic.com/v1",
        "default_model": "claude-haiku-5-5",
        "fallbacks": ("claude-haiku-5-5", "claude-haiku-4-5"),
        "vision_model": "claude-haiku-5-5",
        "capabilities": ["json", "vision"],
    },
    "DEEPSEEK": {
        "label": "DeepSeek",
        "base_url": "https://api.deepseek.com/v1",
        "default_model": "deepseek-chat",
        "fallbacks": ("deepseek-chat",),
        "capabilities": ["json"],
    },
    "XAI": {
        "label": "xAI Grok",
        "base_url": "https://api.x.ai/v1",
        "default_model": "grok-3-mini",
        "fallbacks": ("grok-3-mini", "grok-2-latest"),
        "vision_model": "grok-2-vision-1212",
        "capabilities": ["json", "vision"],
    },
    "MISTRAL": {
        "label": "Mistral AI",
        "base_url": "https://api.mistral.ai/v1",
        "default_model": "mistral-small-latest",
        "fallbacks": ("mistral-small-latest", "open-mistral-nemo"),
        "vision_model": "pixtral-12b-2409",
        "capabilities": ["json", "vision"],
    },
    "CEREBRAS": {
        "label": "Cerebras",
        "base_url": "https://api.cerebras.ai/v1",
        "default_model": "llama-3.3-70b",
        "fallbacks": ("llama-3.3-70b", "llama3.1-8b"),
        "capabilities": ["json"],
    },
    "TOGETHER": {
        "label": "Together AI",
        "base_url": "https://api.together.xyz/v1",
        "default_model": "meta-llama/Llama-3.3-70B-Instruct-Turbo",
        "fallbacks": ("meta-llama/Llama-3.3-70B-Instruct-Turbo",),
        "capabilities": ["json"],
    },
    "OPENROUTER": {
        "label": "OpenRouter",
        "base_url": "https://openrouter.ai/api/v1",
        "default_model": "openai/gpt-4o-mini",
        "fallbacks": ("openai/gpt-4o-mini", "google/gemini-helium"),
        "vision_model": "openai/gpt-4o-mini",
        "capabilities": ["json", "vision"],
    },
    "CUSTOM": {
        "label": "Boshqa AI (OpenAI-mos)",
        "base_url": "",
        "default_model": "gpt-4o-mini",
        "fallbacks": (),
        "capabilities": ["json", "vision"],
    },
}

FAST_PROVIDERS = ("GROQ", "CEREBRAS")

_INVALID_MODEL_PLACEHOLDERS = {
    "ovozai",
    "ovoz",
    "groq",
    "gemini",
    "openai",
    "openrouter",
    "anthropic",
    "claude",
    "deepseek",
    "xai",
    "grok",
    "mistral",
    "cerebras",
    "together",
    "custom",
    "auto",
    "avto",
    "default",
}


def detect_provider_from_key(raw_key: str, fallback: str = "GEMINI") -> str:
    """API kalit prefiksi bo'yicha provayderni avtomatik aniqlash."""
    k = (raw_key or "").strip()
    if k.startswith("ovz_"):
        return "OVOZAI"
    if k.startswith(("AIza", "AQ.")):
        return "GEMINI"
    if k.startswith("gsk_"):
        return "GROQ"
    if k.startswith("sk-ant-"):
        return "ANTHROPIC"
    if k.startswith("sk-or-"):
        return "OPENROUTER"
    if k.startswith("xai-"):
        return "XAI"
    if k.startswith("csk-"):
        return "CEREBRAS"
    if k.startswith(("sk-proj-", "sk-svcacct-")):
        return "OPENAI"
    return fallback


def _providers_for_capability(capability: str) -> tuple[str, ...]:
    return tuple(p for p, meta in PROVIDER_CATALOG.items() if capability in meta["capabilities"])


def _clean_model_name(raw: str, provider: str, capability: str = "json") -> str:
    m = (raw or "").strip()
    meta = PROVIDER_CATALOG.get(provider, PROVIDER_CATALOG["CUSTOM"])
    if not m or m.lower() in _INVALID_MODEL_PLACEHOLDERS:
        if capability == "vision" and meta.get("vision_model"):
            return meta["vision_model"]
        return meta.get("default_model", "gpt-4o-mini")
    return m


def _cached_dead(provider: str, model: str) -> str:
    return f"ai-dead:{provider}:{re.sub(r'[^A-Za-z0-9._-]', '_', model)}"


_NOT_CHAT = ("embed", "whisper", "tts", "audio", "image", "guard", "moderation", "safeguard", "rerank", "speech", "orpheus", "realtime", "video", "ocr")
_FAST_FIRST = ("haiku", "flash", "mini", "small", "lite", "gpt-oss-120b", "fast")


def _discover_models(provider: str, base: str, headers: dict) -> list[str]:
    """Provayder eski modellarini o'chirib yuborsa, hozir bor modellarni o'zidan so'raymiz (tezkor/arzoni birinchi)."""
    try:
        res = HTTP.get(f"{base}/models", headers=headers, timeout=6)
        rows = (res.json() or {}).get("data") or [] if res.status_code < 400 else []
        ids = [str(r.get("id") or "") for r in rows if isinstance(r, dict)]
    except Exception:
        return []
    ids = [i for i in ids if i and not any(w in i.lower() for w in _NOT_CHAT)]
    return sorted(ids, key=lambda i: next((n for n, w in enumerate(_FAST_FIRST) if w in i.lower()), 99))[:2]


def _models_to_try(provider: str, base: str, headers: dict, models: list[str]):
    """Ma'lum modellar, ular yo'q bo'lib chiqsa provayderning hozirgi modellari. O'chirilgan model 6 soat qayta so'ralmaydi."""
    models = list(dict.fromkeys(m for m in models if m))
    for m in models:
        if not cache.get(_cached_dead(provider, m)):
            yield m
    if models and all(cache.get(_cached_dead(provider, m)) for m in models):
        yield from (m for m in _discover_models(provider, base, headers) if m not in models)


def _note_model_error(provider: str, model: str, res) -> None:
    low = res.text.lower()
    if "model" in low and (res.status_code == 404 or (res.status_code == 400 and any(
        w in low for w in ("decommission", "not found", "does not exist", "not_found", "deprecated", "invalid model")
    ))):
        cache.set(_cached_dead(provider, model), 1, 6 * 3600)


def _key_is_unusable(res) -> bool:
    """Kalitning o'zi yaroqsiz yoki puli tugagan: boshqa modelni sinash vaqtni behuda ketkazadi."""
    return res.status_code in (401, 402, 403) or "insufficient_quota" in res.text


def _next_rr_index(bucket_key: str, size: int) -> int:
    """Thread-safe + cache atomic Round-Robin indeksi (bir vaqtda kelgan so'rovlar ham teng bo'linadi)."""
    if size <= 1:
        return 0
    cache_key = f"ai-rr:{bucket_key}"
    try:
        cache.add(cache_key, 0, 86400)
        val = cache.incr(cache_key)
        return (int(val) - 1) % size
    except Exception:
        with _RR_LOCK:
            val = _RR_LOCAL.get(bucket_key, 0)
            _RR_LOCAL[bucket_key] = val + 1
            return val % size


@dataclass
class KeyEntry:
    id: int | None
    name: str
    provider: str
    api_key: str
    model_name: str = ""
    base_url: str = ""
    priority: int = 1


def _env_gemini_entries() -> list[KeyEntry]:
    keys = list(getattr(settings, "GEMINI_API_KEYS", []) or [])
    single = getattr(settings, "GEMINI_API_KEY", "").strip()
    if single and single not in keys:
        keys.insert(0, single)
    return [
        KeyEntry(id=None, name=f"Server .env Gemini #{idx}", provider="GEMINI", api_key=k, priority=99)
        for idx, k in enumerate(keys, start=1)
        if k
    ]


def get_candidate_keys(capability: str = "json", *, advance_rr: bool = True) -> list[KeyEntry]:
    """Tayyor kalitlar. Hammasi tanaffusda bo'lsa ham AI o'chib qolmaydi: tanaffusi eng tez tugaydiganidan sinab ko'riladi."""
    ready = _candidate_keys(capability, advance_rr=advance_rr)
    return ready or _candidate_keys(capability, advance_rr=False, include_cooling=True)


def _candidate_keys(capability: str, *, advance_rr: bool, include_cooling: bool = False) -> list[KeyEntry]:
    """
    Hozir ishlashga tayyor (faol, cooldown'da emas, kunlik limiti tugamagan) kalitlar ro'yxati.
    Priority bo'yicha guruhlanadi; bir xil priority'dagi BARCHA kalitlar (Gemini, Groq, OpenAI,
    Claude, DeepSeek, Custom va h.k.) atomic Round-Robin orqali QAT'IY TENG navbat bilan aylanadi!
    """
    allowed = _providers_for_capability(capability)
    now = timezone.now()
    today = timezone.localdate()

    by_priority: dict[int, list[KeyEntry]] = {}
    seen_keys: set[str] = set()

    try:
        from apps.ai_assistant.models import AIProviderKey

        qs = (
            AIProviderKey.objects.filter(is_active=True, provider__in=allowed)
            .filter(Q() if include_cooling else Q(cooldown_until__isnull=True) | Q(cooldown_until__lte=now))
            .order_by("cooldown_until" if include_cooling else "priority", "id")
        )
        for obj in qs:
            used_today = obj.today_requests if obj.today_date == today else 0
            if obj.daily_limit > 0 and used_today >= obj.daily_limit:
                continue
            k = (obj.api_key or "").strip()
            if not k or k in seen_keys:
                continue
            if not include_cooling and cache.get(_busy_key(obj.id, capability)):
                continue
            # Custom provayder uchun base_url majburiy
            if obj.provider == "CUSTOM" and not (obj.base_url or "").strip():
                continue
            seen_keys.add(k)
            by_priority.setdefault(obj.priority, []).append(
                KeyEntry(
                    id=obj.id,
                    name=obj.name,
                    provider=obj.provider,
                    api_key=k,
                    model_name=(obj.model_name or "").strip(),
                    base_url=(obj.base_url or "").strip(),
                    priority=obj.priority,
                )
            )
    except Exception:
        logger.debug("AIProviderKey table unavailable, falling back to env", exc_info=True)

    entries: list[KeyEntry] = []
    for prio in sorted(by_priority.keys()):
        group = by_priority[prio]
        if capability == "audio":
            # O'zbekcha ovoz uchun maxsus OvozAI kalitlari birinchi navbatda (va bir nechta bo'lsa o'zaro teng),
            # qolgan Groq/Gemini/OpenAI kalitlari esa tezkor zaxira sifatida darhol ulardan keyin turadi!
            ovoz_group = [e for e in group if e.provider == "OVOZAI"]
            other_group = [e for e in group if e.provider != "OVOZAI"]
            if advance_rr and len(ovoz_group) > 1:
                s = _next_rr_index(f"audio-ovoz:p{prio}", len(ovoz_group))
                ovoz_group = ovoz_group[s:] + ovoz_group[:s]
            if advance_rr and len(other_group) > 1:
                s = _next_rr_index(f"audio-other:p{prio}", len(other_group))
                other_group = other_group[s:] + other_group[:s]
            entries.extend(ovoz_group)
            entries.extend(other_group)
            continue
        if advance_rr and len(group) > 1:
            start = _next_rr_index(f"{capability}:p{prio}", len(group))
            group = group[start:] + group[:start]
        entries.extend(group)

    if "GEMINI" in allowed:
        for env_e in _env_gemini_entries():
            if env_e.api_key not in seen_keys:
                seen_keys.add(env_e.api_key)
                entries.append(env_e)
    return entries


def has_any_ai_key(capability: str = "json") -> bool:
    return bool(get_candidate_keys(capability, advance_rr=False))


def _busy_key(key_id, capability: str) -> str:
    return f"ai-busy:{key_id}:{capability}"


def record_success(entry: KeyEntry) -> None:
    if not entry.id:
        return
    try:
        from apps.ai_assistant.models import AIProviderKey

        now = timezone.now()
        today = timezone.localdate()
        obj = AIProviderKey.objects.filter(pk=entry.id).first()
        if not obj:
            return
        if obj.today_date != today:
            AIProviderKey.objects.filter(pk=entry.id).update(
                total_requests=F("total_requests") + 1,
                today_requests=1,
                today_date=today,
                last_used_at=now,
                last_error="",
                cooldown_until=None,
            )
        else:
            AIProviderKey.objects.filter(pk=entry.id).update(
                total_requests=F("total_requests") + 1,
                today_requests=F("today_requests") + 1,
                last_used_at=now,
                last_error="",
                cooldown_until=None,
            )
    except Exception:
        logger.debug("record_success skipped", exc_info=True)


def record_failure(entry: KeyEntry, exc: Exception, capability: str = "") -> None:
    """capability berilsa va limit tugagan bo'lsa, kalit faqat shu ishdan dam oladi: matn limiti tugagani ovozni to'xtatmaydi."""
    if not entry.id:
        return
    try:
        from apps.ai_assistant.models import AIProviderKey

        msg = f"{type(exc).__name__}: {str(exc)}"[:290]
        low = msg.lower()
        if any(w in low for w in ("401", "402", "403", "invalid_api_key", "api_key_invalid", "authentication", "billing", "insufficient")):
            cooldown_sec = 600  # 10 daqiqa
        elif any(w in low for w in ("429", "rate", "quota", "resource_exhausted", "503", "overloaded", "unavailable")):
            cooldown_sec = 60  # 1 daqiqa
        else:
            cooldown_sec = 20  # Qisqa tarmoq xatosi

        now = timezone.now()
        changes = {"error_count": F("error_count") + 1, "last_used_at": now, "last_error": msg}
        if capability and cooldown_sec == 60:
            # "Please try again in 3.2s" / "in 7m12s": provayder aytgan vaqtcha kutamiz
            wait = re.search(r"try again in (?:(\d+)m)?([\d.]+)s", str(exc))
            if wait:
                cooldown_sec = min(600, max(2, int(wait[1] or 0) * 60 + int(float(wait[2])) + 1))
            cache.set(_busy_key(entry.id, capability), 1, cooldown_sec)
        else:
            changes["cooldown_until"] = now + timedelta(seconds=cooldown_sec)
        AIProviderKey.objects.filter(pk=entry.id).update(**changes)
    except Exception:
        logger.debug("record_failure skipped", exc_info=True)


def _extract_json(raw: str) -> dict:
    s = (raw or "").strip()
    if s.startswith("```"):
        s = re.sub(r"^```(?:json)?\s*|\s*```$", "", s, flags=re.S).strip()
    try:
        parsed = json.loads(s)
        if isinstance(parsed, dict):
            return parsed
    except Exception:
        pass
    # Ba'zi modellar JSON oldidan/ortidan matn qo'shishi mumkin — birinchi {...} blokni ajratamiz
    start = s.find("{")
    end = s.rfind("}")
    if start != -1 and end > start:
        parsed = json.loads(s[start : end + 1])
        if isinstance(parsed, dict):
            return parsed
    raise ValueError("AI javobidan JSON ajratib bo'lmadi")


def _call_anthropic_json(
    entry: KeyEntry,
    input_payload,
    schema: dict,
    system_instruction: str,
    timeout_ms: int,
    capability: str = "json",
) -> dict:
    """Anthropic Claude Messages API (Matn + Rasm vision)."""
    meta = PROVIDER_CATALOG["ANTHROPIC"]
    base = (entry.base_url or meta["base_url"]).rstrip("/")
    primary = _clean_model_name(entry.model_name, "ANTHROPIC", capability)
    headers = {
        "x-api-key": entry.api_key,
        "anthropic-version": "2023-06-01",
        "Content-Type": "application/json",
    }
    sys_text = (
        (system_instruction + "\n\n" if system_instruction else "")
        + "Faqat quyidagi JSON sxemaga 100% mos toza JSON obyekt qaytar (izohsiz, markdownsiz):\n"
        + json.dumps(schema, ensure_ascii=False)
    )

    if isinstance(input_payload, list):
        content_parts = []
        for part in input_payload:
            ptype = part.get("type")
            if ptype == "text":
                content_parts.append({"type": "text", "text": part.get("text", "")})
            elif ptype == "image":
                content_parts.append({
                    "type": "image",
                    "source": {
                        "type": "base64",
                        "media_type": part.get("mime_type", "image/jpeg"),
                        "data": part.get("data", ""),
                    },
                })
        user_content = content_parts
    else:
        user_content = str(input_payload)

    last_err: Exception | None = None
    for model_name in _models_to_try("ANTHROPIC", base, headers, [primary, *meta["fallbacks"]]):
        body = {
            "model": model_name,
            "max_tokens": 4096,
            "system": sys_text,
            "messages": [{"role": "user", "content": user_content}],
        }
        res = HTTP.post(f"{base}/messages", headers=headers, json=body, timeout=max(3.0, timeout_ms / 1000.0))
        if _key_is_unusable(res):
            raise RuntimeError(f"HTTP {res.status_code}: {res.text[:220]}")
        if res.status_code >= 400:
            _note_model_error("ANTHROPIC", model_name, res)
            last_err = RuntimeError(f"HTTP {res.status_code}: {res.text[:220]}")
            logger.warning("Anthropic model %s failed (%s), trying fallback", model_name, res.status_code)
            continue
        data = res.json()
        blocks = data.get("content") or []
        raw = "".join(b.get("text", "") for b in blocks if b.get("type") == "text")
        return _extract_json(raw)
    raise last_err or RuntimeError("Anthropic javob bermadi")


def _call_openai_compat_json(
    entry: KeyEntry,
    input_payload,
    schema: dict,
    system_instruction: str,
    timeout_ms: int,
    capability: str = "json",
) -> dict:
    """OpenAI, Groq, DeepSeek, xAI Grok, Mistral, Cerebras, Together, OpenRouter va Custom AI."""
    meta = PROVIDER_CATALOG.get(entry.provider, PROVIDER_CATALOG["CUSTOM"])
    base = (entry.base_url or meta.get("base_url") or "https://api.openai.com/v1").rstrip("/")
    primary = _clean_model_name(entry.model_name, entry.provider, capability)
    fallback_models = [primary]
    if capability == "vision" and meta.get("vision_model"):
        fallback_models.append(meta["vision_model"])
    fallback_models.extend(meta.get("fallbacks") or ())

    headers = {
        "Authorization": f"Bearer {entry.api_key}",
        "Content-Type": "application/json",
    }
    if entry.provider == "OPENROUTER":
        headers["HTTP-Referer"] = "https://exam-eclexem.uz"
        headers["X-Title"] = "SavdoPOS"

    sys_text = (
        (system_instruction + "\n\n" if system_instruction else "")
        + "Faqat quyidagi JSON sxemaga 100% mos toza JSON obyekt qaytar (izohsiz, markdownsiz):\n"
        + json.dumps(schema, ensure_ascii=False)
    )

    if isinstance(input_payload, list):
        content_parts = []
        for part in input_payload:
            ptype = part.get("type")
            if ptype == "text":
                content_parts.append({"type": "text", "text": part.get("text", "")})
            elif ptype == "image":
                mime = part.get("mime_type", "image/jpeg")
                content_parts.append({
                    "type": "image_url",
                    "image_url": {"url": f"data:{mime};base64,{part.get('data', '')}"},
                })
            elif ptype == "audio":
                raise RuntimeError("OpenAI-compat chat audio uchun transcribe endpoint kerak")
        user_content = content_parts
    else:
        user_content = str(input_payload)

    last_err: Exception | None = None
    for model_name in _models_to_try(entry.provider, base, headers, fallback_models):
        for use_json_mode in (True, False):
            body = {
                "model": model_name,
                "messages": [
                    {"role": "system", "content": sys_text},
                    {"role": "user", "content": user_content},
                ],
                "temperature": 0.1,
            }
            if "gpt-oss" in model_name:
                body["reasoning_effort"] = "low"
            if use_json_mode:
                body["response_format"] = {"type": "json_object"}
            res = HTTP.post(
                f"{base}/chat/completions",
                headers=headers,
                json=body,
                timeout=max(3.0, timeout_ms / 1000.0),
            )
            if _key_is_unusable(res):
                raise RuntimeError(f"HTTP {res.status_code}: {res.text[:220]}")
            if res.status_code == 400 and use_json_mode and "response_format" in res.text.lower():
                # Ba'zi custom/openrouter modellarda response_format yo'q — oddiy rejimda qayta urinamiz
                continue
            if res.status_code >= 400:
                _note_model_error(entry.provider, model_name, res)
                last_err = RuntimeError(f"HTTP {res.status_code}: {res.text[:500]}")
                logger.warning("%s model %s failed (%s), trying fallback model", entry.provider, model_name, res.status_code)
                break
            data = res.json()
            raw = data["choices"][0]["message"]["content"]
            return _extract_json(raw)
    raise last_err or RuntimeError(f"{entry.provider} model javob bermadi")


def _call_gemini_entry_json(
    entry: KeyEntry,
    input_payload,
    schema: dict,
    system_instruction: str,
    thinking_level: str,
    model_override: str | None,
    timeout_ms: int,
    deadline: float,
) -> dict:
    from google import genai

    raw_entry_model = (entry.model_name or "").strip()
    if raw_entry_model.lower() in _INVALID_MODEL_PLACEHOLDERS:
        raw_entry_model = ""
    primary = raw_entry_model or model_override or getattr(settings, "GEMINI_FAST_MODEL", "gemini-3.5-flash-lite") or "gemini-3.5-flash-lite"
    fallback_pool = [primary, "gemini-3.5-flash-lite", "gemini-3.1-flash-lite", "gemini-helium"]
    models_to_try = list(dict.fromkeys(m for m in fallback_pool if m))

    last_err: Exception | None = None
    for model_name in models_to_try:
        left_ms = int((deadline - time.monotonic()) * 1000)
        if left_ms < 1500:
            raise last_err or RuntimeError("AI javobi kechikdi")
        try:
            client = genai.Client(
                api_key=entry.api_key,
                http_options={"timeout": min(timeout_ms, left_ms), "retry_options": {"attempts": 1}},
            )
            kwargs = {
                "model": model_name,
                "input": input_payload,
                "response_format": {
                    "type": "text",
                    "mime_type": "application/json",
                    "schema": schema,
                },
                "generation_config": {"thinking_level": thinking_level},
                "store": False,
            }
            if system_instruction:
                kwargs["system_instruction"] = system_instruction
            interaction = client.interactions.create(**kwargs)
            raw = (interaction.output_text or "").strip()
            if not raw:
                raise RuntimeError("AI bo'sh javob qaytardi")
            return _extract_json(raw)
        except Exception as exc:
            last_err = exc
            low = str(exc).lower()
            if any(w in low for w in ("401", "403", "api_key_invalid", "invalid_api_key")):
                raise
            logger.warning("Gemini model %s failed (%s), switching model", model_name, type(exc).__name__)
            continue
    raise last_err or RuntimeError("Gemini model javob bermadi")


def execute_json_with_pool(
    input_payload,
    schema: dict,
    *,
    capability: str = "json",
    system_instruction: str = "",
    thinking_level: str = "minimal",
    model: str | None = None,
    timeout_ms: int = 14_000,
    total_ms: int = 30_000,
    fast_first: bool = False,
) -> dict:
    """
    Barcha faol AI kalitlari bo'ylab qat'iy teng va xatosiz JSON chaqiruv.
    fast_first: kassir kutib turgan ish (ovozli savdo) uchun tezkor provayderlar navbatsiz birinchi so'raladi.
    """
    candidates = get_candidate_keys(capability)
    if fast_first:
        candidates.sort(key=lambda e: e.provider not in FAST_PROVIDERS)
    if not candidates:
        raise RuntimeError("Faol AI API kaliti topilmadi")

    deadline = time.monotonic() + total_ms / 1000.0
    last_err: Exception | None = None

    for entry in candidates:
        left_ms = int((deadline - time.monotonic()) * 1000)
        if left_ms < 1500:
            break
        try:
            if entry.provider == "GEMINI":
                out = _call_gemini_entry_json(
                    entry, input_payload, schema, system_instruction, thinking_level, model, min(timeout_ms, left_ms), deadline
                )
            elif entry.provider == "ANTHROPIC":
                out = _call_anthropic_json(
                    entry, input_payload, schema, system_instruction, min(timeout_ms, left_ms), capability
                )
            else:
                out = _call_openai_compat_json(
                    entry, input_payload, schema, system_instruction, min(timeout_ms, left_ms), capability
                )
            record_success(entry)
            return out
        except Exception as exc:
            last_err = exc
            record_failure(entry, exc, capability)
            logger.warning("AI key '%s' (%s) failed (%s), failing over to next key", entry.name, entry.provider, type(exc).__name__)
            continue

    raise last_err or RuntimeError("AI provayderlari javob bermadi")


def _call_ovozai_transcribe(entry: KeyEntry, audio_bytes: bytes, clean_mime: str, timeout_s: float) -> str:
    """OvozAI (api.ovozai.uz/v1/audio/transcriptions) — ona tilidagi o'zbekcha STT."""
    meta = PROVIDER_CATALOG["OVOZAI"]
    base = (entry.base_url or meta["base_url"]).rstrip("/")
    model_name = _clean_model_name(entry.model_name, "OVOZAI", "audio")
    ext = "wav" if "wav" in clean_mime else "m4a" if "mp4" in clean_mime else "ogg" if "ogg" in clean_mime else "mp3" if "mpeg" in clean_mime else "webm"
    res = HTTP.post(
        f"{base}/audio/transcriptions",
        headers={"Authorization": f"Bearer {entry.api_key}"},
        files={"file": (f"voice.{ext}", audio_bytes, clean_mime)},
        data={"model": model_name, "language": "uz", "response_format": "json"},
        timeout=max(4.0, timeout_s),
    )
    if res.status_code >= 400:
        raise RuntimeError(f"HTTP {res.status_code}: {res.text[:220]}")
    data = res.json() if res.content else {}
    return str((data or {}).get("text") or "").strip()


def _transcribe_with(entry: KeyEntry, audio_bytes: bytes, clean_mime: str, instruction: str, timeout_ms: int) -> str:
    """Bitta kalit orqali ovozni matnga aylantirish."""
    ext = "wav" if "wav" in clean_mime else "m4a" if "mp4" in clean_mime else "ogg" if "ogg" in clean_mime else "webm"
    if entry.provider == "OVOZAI":
        # OvozAI javobi 9 soniyadan kechiksa darhol zaxira Groq Whisper / Gemini ga o'tamiz (kassir kutmaydi!)
        text = _call_ovozai_transcribe(entry, audio_bytes, clean_mime, min(9.0, timeout_ms / 1000.0))
    elif entry.provider == "GEMINI":
        schema = {"type": "object", "properties": {"transcript": {"type": "string"}}, "required": ["transcript"]}
        payload = [
            {"type": "text", "text": "Shu ovozni matnga aylantir."},
            {"type": "audio", "data": base64.b64encode(audio_bytes).decode("utf-8"), "mime_type": clean_mime},
        ]
        model_pref = (
            (entry.model_name if (entry.model_name or "").lower() not in _INVALID_MODEL_PLACEHOLDERS else "")
            or settings.GEMINI_AUDIO_MODEL
            or settings.GEMINI_VOICE_MODEL
        )
        ans = _call_gemini_entry_json(entry, payload, schema, instruction, "minimal", model_pref, timeout_ms, time.monotonic() + timeout_ms / 1000.0)
        text = str(ans.get("transcript") or "").strip()
    else:
        meta = PROVIDER_CATALOG.get(entry.provider, PROVIDER_CATALOG["OPENAI"])
        base = (entry.base_url or meta.get("base_url") or "https://api.openai.com/v1").rstrip("/")
        whisper_model = meta.get("whisper_model", "whisper-1")
        res = HTTP.post(
            f"{base}/audio/transcriptions",
            headers={"Authorization": f"Bearer {entry.api_key}"},
            files={"file": (f"voice.{ext}", audio_bytes, clean_mime)},
            data={
                "model": whisper_model,
                # Sonlar yozilishini o'rgatadi. To'liq gap yozilmagan: shovqinda AI uni "eshitib" qo'yishi mumkin
                "prompt": (
                    "O'zbekcha savdo. Sonlar: bitta, ikkita, uchta, to'rtta, beshta, o'nta, yarim, bir yarim, yuz, ming, "
                    "yigirma minglik. Birliklar: kilo, gramm, dona, litr. Gaplar: jami qancha bo'ldi, yo'q, olib tashla, nasiya."
                ),
                "temperature": "0",
                **({"language": "uz"} if entry.provider == "GROQ" else {}),
            },
            timeout=max(3.0, timeout_ms / 1000.0),
        )
        if res.status_code >= 400:
            raise RuntimeError(f"HTTP {res.status_code}: {res.text[:500]}")
        text = str((res.json() or {}).get("text") or "").strip()
    return text


def race_transcripts(audio_bytes: bytes, clean_mime: str, instruction: str, *, max_wait_s: float = 9.0, extra_wait_s: float = 3.0):
    """
    Ovozni ikkita AI BIR VAQTDA eshitadi: eng tezkori (Groq, u bo'lmasa keyingi provayder) va asosiy ovoz AI'si.
    (asosiymi, matn) juftliklari tayyor bo'lishi bilan beriladi: birinchisi yetarli bo'lsa ikkinchisi kutilmaydi.
    """
    from django.db import connection

    cands = get_candidate_keys("audio")
    fast = next((e for e in cands if e.provider == "GROQ"), None)
    main = next((e for e in cands if e.provider != "GROQ"), None)
    if main and not fast:
        fast = next((e for e in cands if e.provider != main.provider), None)
    entries = [e for e in (fast, main) if e]
    done: queue.Queue = queue.Queue()

    def listen(entry: KeyEntry) -> None:
        text = ""
        try:
            text = _transcribe_with(entry, audio_bytes, clean_mime, instruction, int(max_wait_s * 1000))
            record_success(entry)
        except Exception as exc:
            record_failure(entry, exc, "audio")
            logger.warning("Audio transcribe failed on '%s' (%s)", entry.name, entry.provider)
        finally:
            done.put((entry is main, text))
            connection.close()

    for entry in entries:
        _LISTENERS.submit(listen, entry)
    deadline = time.monotonic() + max_wait_s
    for _ in entries:
        try:
            is_main, text = done.get(timeout=max(0.01, deadline - time.monotonic()))
        except queue.Empty:
            return
        if text:
            yield is_main, text
            # Bitta matn qo'lda bor: ikkinchisi cho'zilib ketsa kassir kutib qolmaydi
            deadline = min(deadline, time.monotonic() + extra_wait_s)


def execute_transcribe_with_pool(
    audio_bytes: bytes,
    clean_mime: str,
    instruction: str,
    *,
    timeout_ms: int = 14_000,
    total_ms: int = 24_000,
) -> str:
    """Ovozni matnga aylantirish: OvozAI (O'zbekcha STT) -> Groq Whisper / Gemini Audio / OpenAI Whisper zaxira."""
    candidates = get_candidate_keys("audio")
    if not candidates:
        raise RuntimeError("Ovoz uchun faol AI kaliti topilmadi")

    deadline = time.monotonic() + total_ms / 1000.0
    last_err: Exception | None = None

    for entry in candidates:
        left_ms = int((deadline - time.monotonic()) * 1000)
        if left_ms < 1500:
            break
        try:
            text = _transcribe_with(entry, audio_bytes, clean_mime, instruction, min(timeout_ms, left_ms))
            record_success(entry)
            return text
        except Exception as exc:
            last_err = exc
            record_failure(entry, exc, "audio")
            logger.warning("Audio transcribe failed on '%s' (%s), trying next", entry.name, entry.provider)
            continue

    raise last_err or RuntimeError("Ovozni matnga aylantirib bo'lmadi")


def test_provider_key(obj) -> dict:
    """Super Admin 'Tekshirish' tugmasi: bitta kalitning jonli ishlashini va tezligini tekshiradi."""
    entry = KeyEntry(
        id=obj.id,
        name=obj.name,
        provider=obj.provider,
        api_key=(obj.api_key or "").strip(),
        model_name=(obj.model_name or "").strip(),
        base_url=(obj.base_url or "").strip(),
        priority=obj.priority,
    )
    t0 = time.monotonic()
    schema = {"type": "object", "properties": {"ok": {"type": "boolean"}}, "required": ["ok"]}
    try:
        extra_info = ""
        if entry.provider == "OVOZAI":
            # OvozAI rasmiy /v1/balance orqali (0 kredit sarflab, 200ms da!) kalit va balansni tekshiramiz
            base = (entry.base_url or PROVIDER_CATALOG["OVOZAI"]["base_url"]).rstrip("/")
            res = HTTP.get(f"{base}/balance", headers={"Authorization": f"Bearer {entry.api_key}"}, timeout=10)
            if res.status_code >= 400:
                raise RuntimeError(f"HTTP {res.status_code}: {res.text[:220]}")
            bal = res.json() if res.content else {}
            avail = bal.get("available_credits", bal.get("credits"))
            unlimited = bool(bal.get("unlimited"))
            if not unlimited and avail is not None and float(avail) <= 0:
                raise RuntimeError("OvozAI balansi tugagan (0 kredit). app.ovozai.uz dan to'ldiring.")
            extra_info = " · Cheksiz" if unlimited else (f" · Balans: {int(avail)} kredit" if avail is not None else "")
        elif entry.provider == "GEMINI":
            _call_gemini_entry_json(entry, "Return ok=true.", schema, "", "minimal", None, 15_000, time.monotonic() + 18)
        elif entry.provider == "ANTHROPIC":
            _call_anthropic_json(entry, 'Return JSON {"ok": true}.', schema, "", 15_000)
        else:
            _call_openai_compat_json(entry, 'Return JSON {"ok": true}.', schema, "", 15_000)
        ms = round((time.monotonic() - t0) * 1000)
        record_success(entry)
        return {"ok": True, "latency_ms": ms, "message": f"Kalit ishlayapti!{extra_info} ({ms} ms)"}
    except Exception as exc:
        ms = round((time.monotonic() - t0) * 1000)
        record_failure(entry, exc)
        return {"ok": False, "latency_ms": ms, "message": f"Xatolik: {str(exc)[:220]}"}
