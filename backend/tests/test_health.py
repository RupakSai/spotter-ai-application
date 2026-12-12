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
