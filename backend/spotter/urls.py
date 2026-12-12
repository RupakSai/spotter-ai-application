from django.urls import path

from spotter.views import analyze, health, suggestions

urlpatterns = [
    path("api/health/", health, name="health"),
    path("api/geocoding/suggestions/", suggestions, name="location-suggestions"),
    path("api/routes/analyze/", analyze, name="route-analysis"),
]
