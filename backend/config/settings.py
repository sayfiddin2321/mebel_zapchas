import os
import sys
from datetime import timedelta
from pathlib import Path

from django.core.exceptions import ImproperlyConfigured
from dotenv import load_dotenv

BASE_DIR = Path(__file__).resolve().parent.parent
load_dotenv(BASE_DIR / ".env")


def env_bool(name, default):
    return os.getenv(name, str(default)).lower() in ("true", "1", "yes")


def env_list(name, default=""):
    return [v.strip() for v in os.getenv(name, default).split(",") if v.strip()]


# Xavfsiz standart: DEBUG faqat .env faylida aniq yoqilsa ishlaydi
DEBUG = env_bool("DEBUG", False)
SECRET_KEY = os.getenv("SECRET_KEY", "")
if not SECRET_KEY or SECRET_KEY.startswith("change-me"):
    if not DEBUG:
        raise ImproperlyConfigured("SECRET_KEY .env faylida uzun tasodifiy qiymat bilan berilishi shart.")
    SECRET_KEY = "dev-only-insecure-key-never-use-in-production-000000"
ALLOWED_HOSTS = env_list("ALLOWED_HOSTS", "*" if DEBUG else "localhost,127.0.0.1")
CSRF_TRUSTED_ORIGINS = env_list("CSRF_TRUSTED_ORIGINS")

if not DEBUG:
    # HTTPS nginx'da tugaydi
    SECURE_PROXY_SSL_HEADER = ("HTTP_X_FORWARDED_PROTO", "https")
    SESSION_COOKIE_SECURE = True
    CSRF_COOKIE_SECURE = True
    SECURE_HSTS_SECONDS = int(os.getenv("SECURE_HSTS_SECONDS", "0"))

INSTALLED_APPS = [
    "django.contrib.admin",
    "django.contrib.auth",
    "django.contrib.contenttypes",
    "django.contrib.sessions",
    "django.contrib.messages",
    "django.contrib.staticfiles",
    # Third-party
    "rest_framework",
    "rest_framework_simplejwt",
    "corsheaders",
    "django_filters",
    "drf_spectacular",
    # Project apps
    "apps.common",
    "apps.shops",
    "apps.accounts",
    "apps.inventory",
    "apps.sales",
    "apps.nasiya",
    "apps.hr",
    "apps.sync",
    "apps.reports",
    "apps.audit",
    "apps.ai_assistant",
    "apps.telegram_bot",
]

MIDDLEWARE = [
    "corsheaders.middleware.CorsMiddleware",
    "django.middleware.security.SecurityMiddleware",
    "whitenoise.middleware.WhiteNoiseMiddleware",
    "django.contrib.sessions.middleware.SessionMiddleware",
    "django.middleware.common.CommonMiddleware",
    "django.middleware.csrf.CsrfViewMiddleware",
    "django.contrib.auth.middleware.AuthenticationMiddleware",
    "django.contrib.messages.middleware.MessageMiddleware",
    "django.middleware.clickjacking.XFrameOptionsMiddleware",
]

ROOT_URLCONF = "config.urls"

TEMPLATES = [
    {
        "BACKEND": "django.template.backends.django.DjangoTemplates",
        "DIRS": [],
        "APP_DIRS": True,
        "OPTIONS": {
            "context_processors": [
                "django.template.context_processors.debug",
                "django.template.context_processors.request",
                "django.contrib.auth.context_processors.auth",
                "django.contrib.messages.context_processors.messages",
            ],
        },
    },
]

WSGI_APPLICATION = "config.wsgi.application"

DB_ENGINE = os.getenv("DB_ENGINE", "sqlite").lower()
if DB_ENGINE == "postgres":
    DATABASES = {
        "default": {
            "ENGINE": "django.db.backends.postgresql",
            "NAME": os.getenv("DB_NAME", "mebelpos"),
            "USER": os.getenv("DB_USER", "mebelpos"),
            "PASSWORD": os.getenv("DB_PASSWORD", "mebelpos"),
            "HOST": os.getenv("DB_HOST", "postgres"),
            "PORT": os.getenv("DB_PORT", "5432"),
        }
    }
else:
    DATABASES = {
        "default": {
            "ENGINE": "django.db.backends.sqlite3",
            "NAME": os.getenv("SQLITE_PATH") or BASE_DIR / "db.sqlite3",
        }
    }

AUTH_USER_MODEL = "accounts.User"

AUTH_PASSWORD_VALIDATORS = [
    {"NAME": "django.contrib.auth.password_validation.MinimumLengthValidator", "OPTIONS": {"min_length": 6}},
]

if "test" in sys.argv:
    # Testlarda sekin parol xeshi shart emas
    PASSWORD_HASHERS = ["django.contrib.auth.hashers.MD5PasswordHasher"]

LANGUAGE_CODE = "uz"
TIME_ZONE = "Asia/Tashkent"
USE_I18N = True
USE_TZ = True

STATIC_URL = "/static/"
STATIC_ROOT = BASE_DIR / "staticfiles"
MEDIA_URL = "/media/"
MEDIA_ROOT = BASE_DIR / "media"

DEFAULT_AUTO_FIELD = "django.db.models.BigAutoField"

CORS_ALLOW_ALL_ORIGINS = DEBUG
# https://localhost va capacitor://localhost - Android/iOS Capacitor ilovalari manzili
# http://127.0.0.1:<port> - Windows Desktop (Electron) ilovasi ichki serveri manzili
CORS_ALLOWED_ORIGINS = sorted(
    {*env_list("CORS_ALLOWED_ORIGINS", "http://localhost:3000"), "https://localhost", "capacitor://localhost", "http://localhost"}
)
CORS_ALLOWED_ORIGIN_REGEXES = [
    r"^http://127\.0\.0\.1(:\d+)?$",
    r"^http://localhost(:\d+)?$",
]

REST_FRAMEWORK = {
    "DEFAULT_AUTHENTICATION_CLASSES": (
        "rest_framework_simplejwt.authentication.JWTAuthentication",
    ),
    "DEFAULT_PERMISSION_CLASSES": (
        "rest_framework.permissions.IsAuthenticated",
    ),
    "DEFAULT_FILTER_BACKENDS": (
        "django_filters.rest_framework.DjangoFilterBackend",
        "rest_framework.filters.SearchFilter",
        "rest_framework.filters.OrderingFilter",
    ),
    "DEFAULT_PAGINATION_CLASS": "rest_framework.pagination.PageNumberPagination",
    "PAGE_SIZE": 50,
    "EXCEPTION_HANDLER": "apps.common.exceptions.api_exception_handler",
    "DEFAULT_THROTTLE_RATES": {"login_phone": "10/min", "login_ip": "60/min"},
    # Nginx orqasida haqiqiy IP X-Forwarded-For'ning oxirgi qiymati
    "NUM_PROXIES": int(os.getenv("NUM_PROXIES", "0")),
    "DEFAULT_SCHEMA_CLASS": "drf_spectacular.openapi.AutoSchema",
}

SIMPLE_JWT = {
    "ACCESS_TOKEN_LIFETIME": timedelta(hours=12),
    "REFRESH_TOKEN_LIFETIME": timedelta(days=90),
    "ROTATE_REFRESH_TOKENS": True,
    "AUTH_HEADER_TYPES": ("Bearer",),
}

SPECTACULAR_SETTINGS = {
    "TITLE": "SavdoPOS Multi-Tenant ERP/POS API",
    "DESCRIPTION": "Savdo do'konlari uchun offline-first savdo, ombor, nasiya-SMS va xodimlar boshqaruvi API",
    "VERSION": "1.0.0",
}

# SMS Gateway settings (testlarda haqiqiy SMS balansi sarflanmaydi)
SMS_PROVIDER = "mock" if "test" in sys.argv else os.getenv("SMS_PROVIDER", "mock")
ESKIZ_EMAIL = os.getenv("ESKIZ_EMAIL", "")
ESKIZ_PASSWORD = os.getenv("ESKIZ_PASSWORD", "")
ESKIZ_FROM = os.getenv("ESKIZ_FROM", "4546")
PLAYMOBILE_USERNAME = os.getenv("PLAYMOBILE_USERNAME", "")
PLAYMOBILE_PASSWORD = os.getenv("PLAYMOBILE_PASSWORD", "")
PLAYMOBILE_ORIGINATOR = os.getenv("PLAYMOBILE_ORIGINATOR", "3700")
PUBLIC_BASE_URL = os.getenv("PUBLIC_BASE_URL", "http://127.0.0.1:8000")
# True: nasiya SMSi darhol yuboriladi (dev). Productionda False - sms-worker yuboradi.
SMS_INLINE_DISPATCH = env_bool("SMS_INLINE_DISPATCH", True)

# AI Yordamchi (Google Gemini Interactions API - google-genai >= 3.8)
GEMINI_API_KEY = "" if "test" in sys.argv else os.getenv("GEMINI_API_KEY", "")
GEMINI_API_KEYS = [] if "test" in sys.argv else [
    k.strip() for k in (os.getenv("GEMINI_API_KEYS", "") or GEMINI_API_KEY).split(",") if k.strip()
]
GEMINI_MODEL = os.getenv("GEMINI_MODEL", "gemini-helium")
GEMINI_FAST_MODEL = os.getenv("GEMINI_FAST_MODEL", "gemini-3.5-flash-lite")
# Kassir kutib turadigan ish uchun eng tez javob beradigan model
GEMINI_VOICE_MODEL = os.getenv("GEMINI_VOICE_MODEL", "gemini-3.1-flash-lite")
# Bo'sh bo'lsa ovoz uchun ham tezkor model ishlatiladi
GEMINI_AUDIO_MODEL = os.getenv("GEMINI_AUDIO_MODEL", "")

# Bazalarda yo'q shtrix-kodni Google qidiruvi orqali topish. Google'da pullik tarif kerak, shuning uchun o'zi yoqiladi
AI_WEB_SEARCH = os.getenv("AI_WEB_SEARCH", "False").lower() in ("1", "true", "yes")

# Xarajat chegarasi: bitta do'konning bir kundagi AI so'rovlari
AI_DAILY_LIMIT_PER_SHOP = int(os.getenv("AI_DAILY_LIMIT_PER_SHOP", "300"))

# Obuna tugagandan keyin yozish bloklanguncha beriladigan qo'shimcha kunlar
SUBSCRIPTION_GRACE_DAYS = int(os.getenv("SUBSCRIPTION_GRACE_DAYS", "3"))

# Bir necha gunicorn worker login urinishlarini birga sanashi uchun umumiy kesh
CACHES = {
    "default": {"BACKEND": "django.core.cache.backends.db.DatabaseCache", "LOCATION": "django_cache"}
    if DB_ENGINE == "postgres"
    else {"BACKEND": "django.core.cache.backends.locmem.LocMemCache"}
}

LOGGING = {
    "version": 1,
    "disable_existing_loggers": False,
    "formatters": {"plain": {"format": "{asctime} {levelname} {name}: {message}", "style": "{"}},
    "handlers": {"console": {"class": "logging.StreamHandler", "formatter": "plain"}},
    "root": {"handlers": ["console"], "level": os.getenv("LOG_LEVEL", "INFO")},
}

# Xatolar monitoringi (ixtiyoriy): SENTRY_DSN berilsa yoqiladi
if os.getenv("SENTRY_DSN"):
    import sentry_sdk

    sentry_sdk.init(dsn=os.environ["SENTRY_DSN"], send_default_pii=False, traces_sample_rate=0)
