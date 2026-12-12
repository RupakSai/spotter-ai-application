from django.test import Client


def test_health(client: Client) -> None:
    response = client.get("/api/health/")

    assert response.status_code == 200
    assert response.json() == {"status": "ok"}
    assert response.headers["Cache-Control"] == "no-store"


def test_health_method_and_missing_route(client: Client) -> None:
    assert client.head("/api/health/").status_code == 200
    assert client.post("/api/health/").status_code == 405
    assert client.get("/admin/").status_code == 404


def test_secure_api_rejects_a_host_outside_the_allowlist(client, settings):
    settings.DEBUG = False
    settings.ALLOWED_HOSTS = ["testserver"]
    response = client.get("/api/health/", secure=True, HTTP_HOST="unexpected.example")
    assert response.status_code == 400


def test_production_health_has_secure_transport_and_response_headers(client, settings):
    settings.SECURE_SSL_REDIRECT = True
    settings.SECURE_PROXY_SSL_HEADER = None
    settings.SECURE_HSTS_SECONDS = 31536000
    insecure = client.get("/api/health/", HTTP_X_FORWARDED_PROTO="https")
    assert insecure.status_code == 301
    assert insecure.headers["Location"] == "https://testserver/api/health/"
    response = client.get("/api/health/", secure=True)
    assert response.headers["Strict-Transport-Security"] == "max-age=31536000"
    assert response.headers["X-Content-Type-Options"] == "nosniff"
    assert response.headers["X-Frame-Options"] == "DENY"
