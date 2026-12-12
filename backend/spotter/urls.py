from django.urls import path

from spotter.views import health

urlpatterns = [path("api/health/", health, name="health")]
