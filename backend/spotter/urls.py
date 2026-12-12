from django.urls import path

from spotter.views import analyze, health, location_detail, suggestions

urlpatterns = [
    path("api/health/", health, name="health"),
    path("api/geocoding/suggestions/", suggestions, name="location-suggestions"),
    path("api/geocoding/location/", location_detail, name="location-detail"),
    path("api/routes/analyze/", analyze, name="route-analysis"),
]
