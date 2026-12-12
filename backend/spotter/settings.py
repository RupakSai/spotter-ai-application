import os
from urllib.parse import urlsplit

from django.core.exceptions import ImproperlyConfigured
from django.core.management.utils import get_random_secret_key
from redis.backoff import NoBackoff
from redis.retry import Retry

DEBUG = os.environ.get("DJANGO_DEBUG") == "1"
SECRET_KEY = os.environ.get("DJANGO_SECRET_KEY") or (get_random_secret_key() if DEBUG else "")
if not SECRET_KEY or (not DEBUG and len(SECRET_KEY) < 50):
    raise ImproperlyConfigured("Set a strong DJANGO_SECRET_KEY before running in production.")

default_hosts = "localhost,127.0.0.1,[::1]" if DEBUG else ""
ALLOWED_HOSTS = [
    host.strip()
    for host in os.environ.get("DJANGO_ALLOWED_HOSTS", default_hosts).split(",")
    if host.strip()
]
if not DEBUG and (not ALLOWED_HOSTS or any("*" in host for host in ALLOWED_HOSTS)):
    raise ImproperlyConfigured("Set explicit DJANGO_ALLOWED_HOSTS before running in production.")

ROOT_URLCONF = "spotter.urls"
WSGI_APPLICATION = "spotter.wsgi.application"
INSTALLED_APPS = ["rest_framework"]
MIDDLEWARE = [
    "django.middleware.security.SecurityMiddleware",
    "django.middleware.common.CommonMiddleware",
    "spotter.views.routing_request_limits",
    "django.middleware.csrf.CsrfViewMiddleware",
    "django.middleware.clickjacking.XFrameOptionsMiddleware",
]
DATABASES = {}
USE_TZ = True
TIME_ZONE = "UTC"
APPEND_SLASH = False
DATA_UPLOAD_MAX_MEMORY_SIZE = 16 * 1024

REST_FRAMEWORK = {
    "DEFAULT_RENDERER_CLASSES": ["rest_framework.renderers.JSONRenderer"],
    "DEFAULT_AUTHENTICATION_CLASSES": [],
    "UNAUTHENTICATED_USER": None,
}

SECURE_SSL_REDIRECT = not DEBUG
SECURE_HSTS_SECONDS = 31_536_000 if not DEBUG else 0
SECURE_CONTENT_TYPE_NOSNIFF = True
CSRF_COOKIE_SECURE = not DEBUG
SESSION_COOKIE_SECURE = not DEBUG
if os.environ.get("DJANGO_TRUST_PROXY_SSL_HEADER") == "1":
    SECURE_PROXY_SSL_HEADER = ("HTTP_X_FORWARDED_PROTO", "https")

DATA_UPLOAD_MAX_NUMBER_FIELDS = 16
CSRF_FAILURE_VIEW = "spotter.views.csrf_failure"
CSRF_TRUSTED_ORIGINS = [
    origin.strip()
    for origin in os.environ.get("DJANGO_CSRF_TRUSTED_ORIGINS", "").split(",")
    if origin.strip()
]
for origin in CSRF_TRUSTED_ORIGINS:
    try:
        parsed = urlsplit(origin)
        if (
            parsed.scheme != "https"
            or not parsed.hostname
            or "*" in parsed.hostname
            or parsed.username is not None
            or parsed.port == 0
            or parsed.path
            or parsed.query
            or parsed.fragment
        ):
            raise ValueError
    except ValueError:
        raise ImproperlyConfigured("Set exact HTTPS origins for Django CSRF trust.") from None

HERE_LIVE_ENABLED = os.environ.get("HERE_LIVE_ENABLED") == "1"
HERE_API_KEY = os.environ.get("HERE_API_KEY", "")
HERE_RATE_LIMIT_REDIS_URL = os.environ.get("HERE_RATE_LIMIT_REDIS_URL", "")
HERE_QUOTAS = {
    1: os.environ.get("HERE_CALLS_PER_SECOND", "3" if DEBUG else ""),
    60: os.environ.get("HERE_CALLS_PER_MINUTE", "30" if DEBUG else ""),
    86_400: os.environ.get("HERE_CALLS_PER_DAY", "120" if DEBUG else ""),
}
CACHES = {
    "default": {"BACKEND": "django.core.cache.backends.dummy.DummyCache"},
    "weather_forecasts": {
        "BACKEND": "django.core.cache.backends.locmem.LocMemCache",
        "LOCATION": "spotter-weather",
        "OPTIONS": {"MAX_ENTRIES": 512},
    },
    "here_limits": {
        "BACKEND": "django.core.cache.backends.locmem.LocMemCache",
        "LOCATION": "spotter-here-dev",
        "OPTIONS": {"MAX_ENTRIES": 10_000},
    },
}
if HERE_RATE_LIMIT_REDIS_URL:
    try:
        quota_store = urlsplit(HERE_RATE_LIMIT_REDIS_URL)
        if (
            quota_store.scheme != "rediss"
            or not quota_store.hostname
            or (quota_store.query or quota_store.fragment or quota_store.port == 0)
        ):
            raise ValueError
    except ValueError:
        raise ImproperlyConfigured("The HERE quota store needs a direct rediss URL.") from None
    CACHES["here_limits"] = {
        "BACKEND": "django.core.cache.backends.redis.RedisCache",
        "LOCATION": HERE_RATE_LIMIT_REDIS_URL,
        "KEY_PREFIX": "spotter-here",
        "OPTIONS": {
            "socket_connect_timeout": 0.25,
            "socket_timeout": 0.25,
            "ssl_cert_reqs": "required",
            "ssl_check_hostname": True,
            "retry": Retry(NoBackoff(), 0),
        },
    }

OPEN_METEO_BASE_URL = os.environ.get("OPEN_METEO_BASE_URL", "https://api.open-meteo.com/v1")
OPEN_METEO_LIVE_ENABLED = os.environ.get("OPEN_METEO_LIVE_ENABLED", "1" if DEBUG else "0") == "1"
OPEN_METEO_BATCH_SIZE = os.environ.get("OPEN_METEO_BATCH_SIZE", "20")
OPEN_METEO_CONCURRENCY = os.environ.get("OPEN_METEO_CONCURRENCY", "2")
OPEN_METEO_SITE_QUOTAS = {
    60: os.environ.get("OPEN_METEO_SITES_PER_MINUTE", "300" if DEBUG else ""),
    3600: os.environ.get("OPEN_METEO_SITES_PER_HOUR", "1200" if DEBUG else ""),
    86_400: os.environ.get("OPEN_METEO_SITES_PER_DAY", "4000" if DEBUG else ""),
}

# Provider and development access logs can contain credentials or customer addresses.
LOGGING = {
    "version": 1,
    "disable_existing_loggers": False,
    "handlers": {"discard_provider_urls": {"class": "logging.NullHandler"}},
    "filters": {"application_records": {"()": "logging.Filter", "name": "spotter"}},
    "loggers": {
        name: {
            "handlers": ["discard_provider_urls"],
            "filters": ["application_records"],
            "propagate": False,
        }
        for name in ("httpx", "httpcore", "django.server", "django.security.csrf")
    },
}
